import { toCsvLine } from '../core/csv.js';

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const decode = (text) => text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) => {
  if (name) return ENTITIES[name] ?? all;
  return String.fromCodePoint(hex ? parseInt(hex, 16) : Number(code));
});
const PARTS = /<w:(tbl|tr|tc|p)(?: [^>]*)?>|<\/w:(tbl|tr|tc|p)>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:(?:tab|br|cr)(?: [^>]*)?\/>/g;

// Word 正文按先后取成一行一行：段落一行，表格一排一行，格子之间用逗号。表格里再套的表格，字并进外面那一格。
export function docxText(xml) {
  const lines = [];
  let depth = 0;
  let paragraph = '';
  let cell = [];
  let row = [];
  const body = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '').replace(/<w:p(?: [^>]*)?\/>/g, '');
  for (const [, open, close, text] of body.matchAll(PARTS)) {
    if (text !== undefined) paragraph += decode(text);
    else if (open === 'tbl') depth += 1;
    else if (close === 'tbl') depth -= 1;
    else if (open === 'tr' && depth === 1) row = [];
    else if (open === 'tc' && depth === 1) cell = [];
    else if (close === 'tc' && depth === 1) row.push(cell.join(' '));
    else if (close === 'tr' && depth === 1) lines.push(toCsvLine(row));
    else if (close === 'p') {
      const line = paragraph.trim();
      paragraph = '';
      if (line) (depth ? cell : lines).push(line);
    } else if (!open && !close) paragraph += ' ';
  }
  return lines.join('\n');
}
