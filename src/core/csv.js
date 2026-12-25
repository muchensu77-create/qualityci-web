export function parseCsv(text, limit = Infinity) {
  const records = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let startLine = 1;

  const endRecord = (endLine) => {
    cells.push(cell);
    records.push({ line: startLine, end: endLine, cells: cells.map((value) => value.trim()) });
    cells = [];
    cell = '';
  };

  for (let i = 0; i < text.length && records.length < limit; i += 1) {
    const char = text[i];
    if (char === '\n') line += 1;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (char === ',') {
      cells.push(cell);
      cell = '';
    } else if (char === '\n') {
      endRecord(line - 1);
      startLine = line;
    } else if (char !== '\r') cell += char;
  }
  if (records.length < limit && (cell !== '' || cells.length > 0)) endRecord(line);
  return records;
}

export function toCsvLine(cells) {
  return cells
    .map((value) => {
      const text = String(value ?? '');
      return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
    })
    .join(',');
}

const MAX_RECORD_LINES = 50;

// 格子里有换行时，一条记录会占几行原文。
export function recordAt(lines, line) {
  const [record] = parseCsv(lines.slice(line - 1, line - 1 + MAX_RECORD_LINES).join('\n'), 1);
  return record ? { cells: record.cells, end: line + record.end - 1 } : { cells: [''], end: line };
}

export function replaceCell(lines, { line, column, meta = false }, value) {
  const { cells, end } = recordAt(lines, line);
  while (cells.length < column) cells.push('');
  const next = cells.map((cell, index) => {
    if (index === column - 1) return String(value ?? '');
    return meta && index > 0 ? '' : cell;
  });
  while (meta && next.length > 2 && next.at(-1) === '') next.pop();
  const written = toCsvLine(next).split('\n');
  // 补齐空行，后面各行的行号不变。
  while (written.length < end - line + 1) written.push('');
  lines.splice(line - 1, end - line + 1, ...written);
}
