(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.createShellAssist = factory;
})(typeof window !== 'undefined' ? window : globalThis, (terminal, preferences, ready) => {
  // Only use recognizable prompts at the start of an edit. A trailing '$' or
  // '#' in arbitrary output is never enough to move the cursor.
  const classic = /^(?:\[[\w.-]+@[\w.-]+ [^\]\r\n]+\]|[\w.-]+@[\w.-]+[: ][^\r\n]*|-?(?:ba|z|k)?sh-[\d.]+)[#$%] $/u;
  const common = ['ls -la', 'cd ..', 'pwd', 'cat ', 'grep ', 'tail -f ', 'less ', 'find ', 'echo ', 'printf ',
    'curl ', 'ssh ', 'scp ', 'git status', 'git log', 'git diff', 'git branch', 'git checkout ', 'docker ps',
    'docker logs ', 'docker images', 'docker compose ', 'kubectl get pods', 'systemctl status ', 'journalctl -u ',
    'df -h', 'du -sh ', 'free -h', 'ps aux', 'ss -lntup', 'uname -a', 'uptime', 'whoami', 'history', 'clear'];
  const history = [];
  let edit, submitted, start, end, pasteStart;
  const position = () => {
    const { baseY, cursorY, cursorX } = terminal.buffer.active;
    return { row: baseY + cursorY, x: cursorX };
  };
  const ordinary = () => {
    const modes = terminal.modes;
    return ready() && terminal.buffer.active.type === 'normal' && modes.mouseTrackingMode === 'none' &&
      !modes.applicationCursorKeysMode && !modes.applicationKeypadMode && !modes.originMode &&
      !modes.insertMode && !modes.synchronizedOutputMode && modes.wraparoundMode;
  };
  function visible() {
    const { row, x } = position();
    const buffer = terminal.buffer.active;
    const line = buffer.getLine(row);
    if (!line || line.isWrapped || buffer.getLine(row + 1)?.isWrapped || x >= terminal.cols ||
        line.translateToString(true, x)) return;
    return { row, x, line, text: line.translateToString(false, 0, x) };
  }

  function cancel() {
    edit = submitted = start = end = pasteStart = undefined;
  }
  function reset() {
    cancel();
    for (const item of history.splice(0)) item.marker.dispose();
  }
  terminal.buffer.onBufferChange(cancel);
  terminal.onResize(cancel);
  terminal.onLineFeed(() => {
    if (submitted && !submitted.advanced) {
      // The Enter key may beat the last echo on a high-latency connection.
      remember(submitted);
      submitted.advanced = true;
    }
    start = end = pasteStart = edit = undefined;
  });
  for (const osc of [133, 633]) terminal.parser.registerOscHandler(osc, data => {
    const code = data.split(';', 1)[0];
    if (code === 'A') { start = position(); end = edit = undefined; }
    if (code === 'B') end = position();
    if (code === 'C' || code === 'D') start = end = edit = undefined;
    return false;
  });
  terminal.parser.registerCsiHandler({prefix:'?', final:'h'}, params => {
    if (params.includes(2004)) pasteStart = position();
    if (params.some(p => [1, 9, 47, 1000, 1002, 1003, 1047, 1049].includes(p))) cancel();
    return false;
  });

  // Keep positions in this terminal's scrollback, never a copy of raw keys.
  // Only suggest simple, visible, single-line commands. Skip likely secrets,
  // private (leading-space) commands, control sequences and shell operators.
  function reusable(text) {
    return /^[a-zA-Z][\w.-]*(?: [\p{L}\p{N}._/@:+,-]+)*$/u.test(text) &&
      !/(?:passw|passwd|token|secret|credential|api[-_]?key|authorization|bearer|private[-_]?key|:\/\/| -[pP]\S*|[a-zA-Z0-9_+-]{32})/i.test(text);
  }
  function echoed(row, prompt, length, prefix = '') {
    const line = terminal.buffer.active.getLine(row);
    if (!line || line.isWrapped) return;
    const text = line.translateToString(true);
    if (text.length !== prompt.length + length || !text.startsWith(prompt + prefix)) return;
    const command = text.slice(prompt.length);
    if (!reusable(command)) return;
    const cell = terminal.buffer.active.getNullCell();
    for (let x = 0; x < line.length; x++) if (line.getCell(x, cell).isInvisible()) return;
    return command;
  }
  function remember({ row, prompt, length }) {
    if (!preferences().commandSuggestions || !length || !ordinary() || row !== position().row - 1 ||
        !echoed(row, prompt, length)) return;
    const marker = terminal.registerMarker(-1);
    if (!marker) return;
    history.unshift({ marker, prompt, length });
    if (history.length > 64) history.pop().marker.dispose();
  }
  function input(data) {
    const options = preferences();
    if ((!options.commandSuggestions && !options.smartPromptNewline) || !ordinary()) return cancel();
    if (data === '\r' || data === '\n') {
      submitted = edit && { ...edit, advanced:false, bracketed:terminal.modes.bracketedPasteMode };
      edit = start = end = pasteStart = undefined;
      return;
    }
    submitted = undefined;
    if (data === '\x03' || data === '\x04' || /[\r\n]/.test(data)) return cancel();
    if (!edit) {
      const line = visible();
      if (!line?.x || line.x > 160) return;
      const marked = end?.row === line.row && end.x === line.x;
      if (!marked && !classic.test(line.text) && !/^[#$%❯➜] $/u.test(line.text)) return;
      edit = { prompt:line.text, width:line.x, row:line.row, length:0 };
    }
    // Count pending echo, without keeping the input. Cursor editing, IME
    // controls and completion by the host invalidate the count for this line.
    if (terminal.modes.bracketedPasteMode && data.startsWith('\x1b[200~') && data.endsWith('\x1b[201~')) {
      data = data.slice(6, -6);
    }
    edit.dismissed = false;
    if (data === '\x7f' && edit.length > 0) edit.length--;
    else if (/\p{C}/u.test(data)) edit.length = NaN;
    else edit.length += data.length;
  }

  function suggestion() {
    if (!edit || edit.dismissed || !(edit.length >= 2) || !preferences().commandSuggestions || !ordinary() ||
        terminal.buffer.active.viewportY !== terminal.buffer.active.baseY || terminal.hasSelection()) return;
    const line = visible();
    if (!line || edit.row !== line.row || !line.text.startsWith(edit.prompt)) return;
    const prefix = line.text.slice(edit.prompt.length);
    if (prefix.length !== edit.length || !prefix.trim()) return;
    for (const { marker, prompt, length } of history) {
      if (marker.isDisposed || marker.line >= line.row) continue;
      if (length <= prefix.length) continue;
      const command = echoed(marker.line, prompt, length, prefix);
      if (command) return command.slice(prefix.length);
    }
    const match = common.find(command => command.startsWith(prefix) && command !== prefix);
    return match?.slice(prefix.length);
  }

  // Redraw only printable prompt cells with locally generated SGR. Never
  // replay a remote byte sequence (titles, OSC 52, device queries, etc.).
  function movePrompt({ line, x }, column) {
    let output = '\x1b[' + (column + 1) + 'G\x1b[K\r\n';
    let style = '';
    for (let i = column; i < x; i++) {
      const cell = line.getCell(i);
      if (!cell.getWidth()) continue;
      const chars = cell.getChars();
      if (!chars || /\p{C}/u.test(chars) || cell.isInvisible()) return;
      const codes = [];
      if (cell.isBold()) codes.push(1);
      if (cell.isDim()) codes.push(2);
      if (cell.isItalic()) codes.push(3);
      if (cell.isUnderline()) codes.push(4);
      if (cell.isInverse()) codes.push(7);
      for (const [kind, code] of [['Fg',38], ['Bg',48]]) {
        const color = cell['get' + kind + 'Color']();
        if (cell['is' + kind + 'Palette']()) codes.push(code,5,color);
        if (cell['is' + kind + 'RGB']()) codes.push(code,2,color >> 16,(color >> 8) & 255,color & 255);
      }
      const next = codes.join(';');
      if (next !== style) output += '\x1b[0' + (next ? ';' + next : '') + 'm';
      style = next;
      output += chars;
    }
    return output + (style ? '\x1b[0m' : '');
  }

  function parsed(data) {
    if (!submitted?.advanced || !preferences().smartPromptNewline || !ordinary()) return;
    // Wait for a complete prompt ending, not a partial UTF-8 or SGR sequence.
    const tail = typeof data === 'string' ? data.slice(-64) : String.fromCharCode(...data.slice(-64));
    if (!/(?: |\x1b\[[\d;]*m|\x07|\x1b\\)$/.test(tail)) return;
    const line = visible();
    if (!line?.x) return;
    const marked = end?.row === line.row && end.x === line.x && start?.row === line.row;
    const bracketed = pasteStart?.row === line.row && terminal.modes.bracketedPasteMode;
    const column = marked ? start.x : line.x - submitted.width;
    if (!marked) {
      if (!line.text.endsWith(submitted.prompt)) return;
      if (bracketed ? pasteStart.x !== column : submitted.bracketed || !classic.test(submitted.prompt)) return;
    }
    submitted = undefined;
    if (column <= 0 || column >= line.x || !line.line.translateToString(true, 0, column).trim()) return;
    const correction = movePrompt(line, column);
    if (correction && marked) {
      start = undefined;
      end = { row:line.row + 1, x:line.x - column };
    }
    return correction;
  }
  // Keep Escape effective across cursor blinking, repaint and focus changes.
  function dismiss() {
    if (edit) edit.dismissed = true;
  }
  return { input, parsed, suggestion, dismiss, reset };
});
