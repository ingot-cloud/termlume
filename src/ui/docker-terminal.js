(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.dockerTerminal = factory();
})(typeof window !== 'undefined' ? window : globalThis, () => {
  const header = /^CONTAINER ID {2,}IMAGE {2,}COMMAND {2,}CREATED {2,}STATUS {2,}PORTS {2,}NAMES(?: {2,}SIZE)?$/;
  const rowPrefix = /^[a-f0-9]{12}/;
  const containerId = /^(?:[a-f0-9]{64}|[a-f0-9]{12})$/;
  const maxWrappedRows = 64;

  function columns(text) {
    if (!header.test(text)) return;
    return {
      image: text.indexOf('IMAGE'), command: text.indexOf('COMMAND'),
      status: text.indexOf('STATUS'), ports: text.indexOf('PORTS'),
      name: text.indexOf('NAMES'), end: text.endsWith('SIZE') ? text.indexOf('SIZE') : undefined
    };
  }

  function rowRanges(text, layout) {
    const id = text.slice(0, layout.image).trimEnd();
    const image = text.slice(layout.image, layout.command).trimEnd();
    const name = text.slice(layout.name, layout.end).trimEnd();
    const status = text.slice(layout.status, layout.ports).trimEnd();
    const state = /^(Up|Restarting|Exited|Created|Paused|Dead|Removing)\b/i.exec(status)?.[1]?.toLowerCase();
    if (!containerId.test(id) || !/^\S+$/.test(image) || !/^[a-z0-9][a-z0-9_.,/-]*$/i.test(name) || !state) return;
    let tone = 'brightBlack';
    if (state === 'dead' || /\(unhealthy\)/i.test(status)) tone = 'red';
    else if (['restarting', 'paused', 'removing'].includes(state) || /\(paused\)|\(health: starting\)/i.test(status)) tone = 'yellow';
    else if (state === 'up') tone = 'green';
    return [
      { start: layout.image, end: layout.image + image.length, color: 'cyan' },
      { start: layout.status, end: layout.status + status.length, color: tone },
      { start: layout.name, end: layout.name + name.length, color: 'magenta' }
    ];
  }

  function firstRow(buffer, row) {
    const lower = Math.max(0, row - maxWrappedRows + 1);
    while (row > lower && buffer.getLine(row)?.isWrapped) row--;
    return row;
  }

  function readLine(buffer, start, cols) {
    const lines = [];
    let text = '';
    let row = start;
    do {
      const data = buffer.getLine(row);
      if (!data) break;
      const next = buffer.getLine(row + 1);
      let width = Math.min(cols, data.length);
      // xterm leaves an empty cell when a double-width character wraps.
      if (next?.isWrapped && next.getCell(0)?.getWidth() === 2 && !data.getCell(width - 1)?.getChars()) width--;
      lines.push({ row, data, width });
      text += data.translateToString(!next?.isWrapped, 0, width);
      row++;
    } while (row - start < maxWrappedRows && buffer.getLine(row)?.isWrapped);
    // Docker aligns fields by Unicode code points. Keep the offsets stable
    // even when a command column includes a supplementary character.
    return { lines, next: row, text: text.replace(/[^\u0000-\uffff]/gu, '?').trimEnd() };
  }

  function visibleRanges(buffer, cols, rows) {
    const top = buffer.viewportY;
    const bottom = top + rows;
    const first = firstRow(buffer, top);
    const prefix = (row) => buffer.getLine(row)?.translateToString(false, 0, 12) || '';
    let row = first;
    let layout;
    if (rowPrefix.test(prefix(first))) {
      // A table header may already be above the viewport. Stop at the first
      // preceding line that isn't shaped like a Docker container row.
      while (row > 0 && rowPrefix.test(prefix(row))) row = firstRow(buffer, row - 1);
      if (prefix(row) === 'CONTAINER ID') layout = columns(readLine(buffer, row, cols).text);
    }
    const result = [];
    const cell = buffer.getNullCell();
    for (row = first; row < bottom;) {
      const line = buffer.getLine(row);
      if (!line || line.isWrapped) { row++; continue; }
      const head = prefix(row);
      if (head !== 'CONTAINER ID' && !(layout && rowPrefix.test(head))) {
        layout = undefined;
        row++;
        continue;
      }
      const logical = readLine(buffer, row, cols);
      row = logical.next;
      if (head === 'CONTAINER ID') layout = columns(logical.text);
      const ranges = layout && (head === 'CONTAINER ID'
        ? [{ start: 0, end: logical.text.length, color: 'blue' }]
        : rowRanges(logical.text, layout));
      if (!ranges) { layout = undefined; continue; }
      let offset = 0;
      for (const { row, data, width } of logical.lines) {
        let region;
        for (let x = 0; x < width; x++) {
          const entry = data.getCell(x, cell);
          const cellWidth = entry?.getWidth();
          if (!cellWidth) continue;
          const range = ranges.find(item => item.start <= offset && offset < item.end);
          const chars = entry.getChars();
          offset += chars ? [...chars].length : 1;
          const color = row >= top && row < bottom && range && entry.isFgDefault() &&
            !entry.isInverse() && !entry.isInvisible() ? range.color : undefined;
          if (color && region?.color === color && region.x + region.width === x) region.width += cellWidth;
          else {
            region = color ? { row, x, width: cellWidth, color } : undefined;
            if (region) result.push(region);
          }
        }
      }
    }
    return result;
  }

  function observe(terminal) {
    let frame;
    let signature = '';
    const markers = new Map();
    const clear = () => {
      for (const marker of markers.values()) marker.dispose();
      markers.clear();
      signature = '';
    };
    const refresh = () => {
      frame = undefined;
      const buffer = terminal.buffer.active;
      if (buffer.type !== 'normal' || terminal.modes.mouseTrackingMode !== 'none' || terminal.cols < 14) {
        clear();
        return;
      }
      const theme = terminal.options.theme;
      const ranges = visibleRanges(buffer, terminal.cols, terminal.rows)
        .map(range => ({ ...range, color: theme[range.color] }));
      const next = JSON.stringify(ranges);
      if (next === signature && [...markers].every(([row, marker]) => marker.line === row)) return;
      clear();
      signature = next;
      for (const { row, x, width, color } of ranges) {
        if (!markers.has(row)) markers.set(row, terminal.registerMarker(row - buffer.baseY - buffer.cursorY));
        const marker = markers.get(row);
        if (marker) terminal.registerDecoration({ marker, x, width, foregroundColor: color });
      }
    };
    const update = () => {
      if (frame === undefined) frame = requestAnimationFrame(refresh);
    };
    const listeners = [
      terminal.onWriteParsed(update), terminal.onScroll(update),
      terminal.onResize(() => { clear(); update(); }),
      terminal.buffer.onBufferChange(() => { clear(); update(); })
    ];
    return {
      update,
      dispose() {
        if (frame !== undefined) cancelAnimationFrame(frame);
        for (const listener of listeners) listener.dispose();
        clear();
      }
    };
  }

  return { columns, rowRanges, visibleRanges, observe };
});
