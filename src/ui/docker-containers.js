(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.dockerContainers = factory();
})(typeof window !== 'undefined' ? window : globalThis, () => {
  const states = {
    running: ['运行中', 'success'],
    restarting: ['重启中', 'warning'],
    paused: ['已暂停', 'warning'],
    created: ['已创建', 'muted'],
    exited: ['已退出', 'muted'],
    removing: ['移除中', 'muted'],
    dead: ['异常退出', 'danger']
  };
  const health = { healthy: ['健康', 'success'], unhealthy: ['不健康', 'danger'], starting: ['健康检查中', 'warning'] };
  const containerName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;
  const containerId = /^[a-f0-9]{64}$/;
  const targetHeader = /^(context|host|sudo):([^\x00-\x1f\x7f]{0,1024})$/;
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

  function queryError(exitCode, diagnostic, sudo, authenticated) {
    if (!sudo && exitCode === 127) return ['missing', '远端 SSH 查询环境找不到 Docker 命令。'];
    if (sudo && exitCode === 126) return ['denied', '远端 SSH 查询环境找不到 sudo 命令。'];
    if (sudo && /must have a tty|no tty present|a terminal is required/i.test(diagnostic)) {
      return ['tty', '远端 sudo 策略要求在交互终端中执行。'];
    }
    if (sudo && /a password is required|incorrect password|sorry, try again|no password was provided|\[Termlume sudo\]/i.test(diagnostic)) {
      return ['password', authenticated ? 'sudo 密码验证失败，请重试。' : '远端 sudo 需要验证密码。'];
    }
    if (sudo && /not in the sudoers|not allowed to execute|may not run sudo|is not allowed to run sudo|sudo:.*command not found/i.test(diagnostic)) {
      return ['denied', 'sudo 无法执行 Docker。请确认该 SSH 用户获准通过 sudo 执行 Docker，且 sudo 能找到 Docker 命令。'];
    }
    if (/permission denied|access is denied/i.test(diagnostic)) return ['permission', '当前查询用户没有访问 Docker 的权限。'];
    if (/cannot connect|is the docker daemon running|connection refused|no such file or directory|context .* does not exist/i.test(diagnostic)) {
      return ['unavailable', '无法连接 Docker 服务，请检查远端服务和 Docker context。'];
    }
    return ['failed', 'Docker 查询失败，请在远端终端运行 docker ps 检查。'];
  }

  function parse(result, sudo = false, authenticated = false) {
    const { exitCode, output, diagnostic = '' } = result;
    if (exitCode !== 0) {
      const [code, error] = queryError(exitCode, diagnostic, sudo, authenticated);
      return { error, code };
    }
    const lines = output.split(/\r?\n/);
    const first = lines.findIndex(line => targetHeader.test(line));
    if (first < 0) throw new Error('Docker 返回的查询结果不完整。');
    const [, kind, value] = targetHeader.exec(lines[first]);
    if ((kind === 'sudo') !== sudo || (kind === 'host' && !value)) throw new Error('Docker 查询目标无效。');
    let rows;
    try {
      rows = lines.slice(first + 1).filter(line => line.trim()).map(line => {
        const row = JSON.parse(line);
        if (![row.id, row.name, row.image, row.state, row.status, row.ports].every(item => typeof item === 'string')
            || !containerId.test(row.id)) throw new Error();
        const name = row.name.split(',').find(value => containerName.test(value));
        if (!name) throw new Error();
        const healthState = /\((?:health: )?(starting|healthy|unhealthy)\)/i.exec(row.status)?.[1]?.toLowerCase();
        return { id: row.id, name, image: row.image, state: row.state, status: row.status, ports: row.ports,
          stateLabel: Object.hasOwn(states, row.state) ? states[row.state] : ['未知状态', 'muted'],
          healthLabel: health[healthState] };
      });
    } catch {
      throw new Error('Docker 返回了无法读取的容器列表。');
    }
    return { target: { kind, value }, rows };
  }

  function logCommand(target, id) {
    if (!containerId.test(id)) throw new Error('容器 ID 无效。');
    let command = target.kind === 'sudo' ? 'sudo docker' : 'docker';
    if (target.value) command += ` ${target.kind === 'host' ? '--host' : '--context'} ${quote(target.value)}`;
    return `${command} logs --tail 100 ${id}`;
  }

  return { parse, logCommand };
});
