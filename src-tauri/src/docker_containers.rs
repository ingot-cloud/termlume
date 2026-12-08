use crate::{error, ssh::Session};
use russh::ChannelMsg;
use serde::Serialize;
use std::time::Duration;
use zeroize::Zeroizing;

const LIMIT: usize = 2 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    output: String,
    diagnostic: String,
    exit_code: u32,
}

pub async fn collect(
    session: &Session,
    sudo: bool,
    password: Option<Zeroizing<String>>,
) -> Result<Response, String> {
    let mode = match (sudo, password.as_deref()) {
        (false, None) => "direct",
        (true, None) => "sudo",
        (true, Some(password))
            if !password.is_empty()
                && password.len() <= 4096
                && !password.contains(['\0', '\r', '\n']) =>
        {
            "password"
        }
        _ => return Err("sudo 密码格式无效。".into()),
    };
    let client = session.client.get().ok_or("SSH 会话已断开。")?;
    let mut channel = tokio::select! {
        _ = session.cancel.cancelled() => return Err("SSH 会话已断开。".into()),
        result = tokio::time::timeout(Duration::from_secs(5), client.channel_open_session()) =>
            result.map_err(|_| "打开 Docker 查询通道超时。")?.map_err(error)?,
    };
    let read = async {
        let script = include_str!("../../src/docker-containers.sh").replace('\'', "'\\''");
        channel
            .exec(true, format!("sh -c '{script}' termlume-docker {mode}").into_bytes())
            .await
            .map_err(error)?;
        if let Some(password) = password {
            let mut line = Zeroizing::new(password.as_bytes().to_vec());
            line.push(b'\n');
            channel.data(&line[..]).await.map_err(error)?;
        }
        channel.eof().await.map_err(error)?;
        let mut output = Vec::new();
        let mut diagnostic = Vec::new();
        let mut exit = None;
        while let Some(message) = channel.wait().await {
            match message {
                ChannelMsg::Data { data } => output.extend_from_slice(&data),
                ChannelMsg::ExtendedData { data, ext: 1 } => diagnostic.extend_from_slice(&data),
                ChannelMsg::Failure => return Err("服务器拒绝 Docker 查询。".into()),
                ChannelMsg::ExitStatus { exit_status } => exit = Some(exit_status),
                ChannelMsg::Close => break,
                _ => {}
            }
            if output.len() + diagnostic.len() > LIMIT {
                return Err("Docker 查询结果超过大小限制。".into());
            }
        }
        Ok(Response {
            output: String::from_utf8(output).map_err(|_| "Docker 返回了无效的文本编码。")?,
            diagnostic: String::from_utf8_lossy(&diagnostic).into_owned(),
            exit_code: exit.ok_or("Docker 查询中断，请重试。")?,
        })
    };
    let result = tokio::select! {
        _ = session.cancel.cancelled() => Err("SSH 会话已断开。".into()),
        result = tokio::time::timeout(Duration::from_secs(12), read) =>
            result.map_err(|_| "Docker 查询超时，请刷新重试。".to_string()).and_then(|r| r),
    };
    let _ = tokio::time::timeout(Duration::from_millis(500), channel.close()).await;
    result
}
