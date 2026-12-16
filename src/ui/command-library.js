(function (root, factory) {
  const library = factory();
  if (typeof module === 'object' && module.exports) module.exports = library;
  else root.commandLibrary = library;
})(typeof window === 'object' ? window : globalThis, () => {
  const fields = {
    path: { label: '日志文件绝对路径', placeholder: '/var/log/app.log' },
    service: { label: '服务名', placeholder: 'sshd.service' },
    lines: { label: '行数', max: 10000 },
    port: { label: '端口号', max: 65535, placeholder: '8080' },
    pid: { label: '进程 ID', max: 2147483647, placeholder: '12345' },
    keyword: { label: '关键词', placeholder: 'nginx' },
    directory: { label: '目录', placeholder: '当前目录 . 或 /var/log' },
    container: { label: '容器名称或 ID', placeholder: 'redis' },
    limit: { label: '显示数量', max: 10000 }
  };
  const pattern = new RegExp('{{(' + Object.keys(fields).join('|') + ')}}', 'g');
  const parameters = command => [...new Set([...command.matchAll(pattern)].map(match => match[1]))];
  const sorted = snippets => snippets.map((snippet, index) => ({ snippet, index }))
    .sort((a, b) => (a.snippet.order || 0) - (b.snippet.order || 0) || a.index - b.index).map(entry => entry.snippet);
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  const bytes = value => new TextEncoder().encode(value).length;

  function render(command, values = {}) {
    const result = command.replace(pattern, (_, key) => {
      const value = values[key], { label, max } = fields[key];
      if (max) {
        if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`${label}须在 1 至 ${max} 之间。`);
        return String(value);
      }
      if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f-\x9f]/.test(value) || bytes(value) > 4096) {
        throw new Error(`请输入有效的${label}。`);
      }
      if (key === 'path' && !value.startsWith('/')) throw new Error('请输入有效的日志文件绝对路径。');
      if (key === 'directory' && !/^(?:\/|\.\.?(?:\/|$))/.test(value)) throw new Error('请输入绝对路径，或以 . 或 .. 开头的相对路径（如 ./logs）。');
      if (key === 'service' && !/^[\w][\w.@-]{0,255}$/.test(value)) throw new Error('请输入明确的 systemd 服务名。');
      if (key === 'container' && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/.test(value)) throw new Error('请输入有效的容器名称或 ID。');
      return quote(value);
    });
    if (bytes(result) > 16384) throw new Error('填入参数后命令不能超过 16384 字节。');
    return result;
  }
  return { fields, parameters, sorted, render };
});
