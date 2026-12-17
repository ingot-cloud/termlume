(function(root, create) {
  if (typeof module === 'object' && module.exports) module.exports = create;
  else root.createTerminalRendering = create;
})(typeof window !== 'undefined' ? window : globalThis, (terminal, fit, shell) => {
  const queue = [];
  let writing = false;
  let disposed = false;

  function clearInputHistory() {
    const buffer = terminal.buffer.active;
    const row = buffer.baseY + buffer.cursorY;
    if (!buffer.getLine(row)?.isWrapped && !buffer.getLine(row + 1)?.isWrapped) {
      // xterm moves the cursor row itself, preserving styled cells and the edit position.
      terminal.clear();
      return;
    }
    // clear() keeps only one physical row. Scroll the whole wrapped input to
    // the top instead, without replaying any of the remote text as control data.
    let first = buffer.cursorY;
    while (first > 0 && buffer.getLine(buffer.baseY + first)?.isWrapped) first--;
    if (buffer.getLine(buffer.baseY + first)?.isWrapped) return; // Input extends into scrollback.
    return (first ? `\x1b[${first}S\x1b[${first}A` : '') + '\x1b[3J';
  }

  // xterm 6 parses write() asynchronously. A fit between write() and its
  // callback would parse the previous Vim frame using the new row/column count.
  function drain() {
    while (!writing && !disposed && queue.length) {
      const operation = queue.shift();
      if (operation.type === 'fit') {
        fit();
        for (const resolve of operation.done) resolve();
      } else {
        if (operation.type === 'clear') {
          if (terminal.buffer.active.type !== 'normal' || terminal.modes.mouseTrackingMode !== 'none') continue;
          terminal.clearSelection();
          // Inspect the prompt only after all earlier SSH frames have been parsed.
          operation.data = operation.keepInput?.() ? clearInputHistory() : '\x1b[2J\x1b[3J\x1b[H';
          if (!operation.data) {
            operation.done?.();
            continue;
          }
        }
        writing = true;
        const finish = () => {
          writing = false;
          try { if (!disposed || operation.type === 'write') operation.done?.(); }
          finally { drain(); }
        };
        terminal.write(operation.data, () => {
          // A local prompt adjustment belongs to the parsed frame. Resize and
          // the next SSH acknowledgement must wait for both writes.
          const adjustment = !disposed && operation.type === 'write' && shell?.parsed(operation.data);
          if (adjustment) terminal.write(adjustment, finish);
          else finish();
        });
      }
    }
  }

  return {
    write(data, done) {
      if (disposed) { done?.(); return; }
      queue.push({ type: 'write', data, done });
      drain();
    },
    clear(done, keepInput) {
      if (disposed) return;
      queue.push({ type: 'clear', done, keepInput });
      drain();
    },
    fit() {
      if (disposed) return Promise.resolve();
      return new Promise(resolve => {
        const previous = queue.at(-1);
        if (previous?.type === 'fit') previous.done.push(resolve);
        else queue.push({ type: 'fit', done: [resolve] });
        drain();
      });
    },
    dispose() {
      disposed = true;
      for (const operation of queue.splice(0)) {
        if (operation.type === 'fit') for (const resolve of operation.done) resolve();
        else if (operation.type === 'write') operation.done?.();
      }
    }
  };
});
