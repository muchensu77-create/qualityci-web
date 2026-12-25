import { detectType, splitBundle, toLines } from '../core/parse.js';
import { DOC_LABELS, DOC_TYPES } from '../core/constants.js';
import { parseCsv, toCsvLine } from '../core/csv.js';
import { titleType, toDocType } from '../core/normalize.js';
import { AppError, badRequest } from './errors.js';
import { docxText } from './docx.js';
import { assertInflatedSize, readEntry } from './zip.js';

const MAX_FILES = 12;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_INFLATED = 12 * 1024 * 1024;
const MAX_SHEETS = 20;
const MAX_ROWS = 2000;
const MAX_COLUMNS = 60;
const MAX_LINE = 4000;

const NAME_HINTS = [['PROCESS_FLOW', /流程|flow/i], ['INSPECTION_RECORD', /检验|检查|抽检|inspection/i], ['SOP', /作业|操作/], ['CHANGE', /变更|change/i]];

function typeFromName(name) {
  return titleType(name.replace(/[-_.]/g, ' ')) ?? NAME_HINTS.find(([, pattern]) => pattern.test(name))?.[0] ?? null;
}

function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('gb18030').decode(buffer);
  }
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  if (typeof value !== 'object') return String(value);
  if (value.richText) return value.richText.map((part) => part.text).join('');
  if ('result' in value) return cellText(value.result);
  return value.text === undefined ? '' : cellText(value.text);
}

function rowCells(row, name) {
  const cells = [];
  row.eachCell((cell, column) => {
    if (column > MAX_COLUMNS) throw badRequest(`${name} 有超过 ${MAX_COLUMNS} 列的表，读不了。`, 'FILE_TOO_LARGE');
    while (cells.length < column - 1) cells.push('');
    cells.push(cell.isMerged && cell.master !== cell ? '' : cellText(cell.value));
  });
  return cells;
}

function sheetText(sheet, name) {
  if (sheet.rowCount > MAX_ROWS) throw badRequest(`${name} 超过 ${MAX_ROWS} 行，读不了。`, 'FILE_TOO_LARGE');
  const lines = [];
  for (let number = 1; number <= sheet.rowCount; number += 1) lines.push(toCsvLine(rowCells(sheet.getRow(number), name)));
  return lines.join('\n').trimEnd();
}

async function readWorkbook(name, buffer) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  try {
    assertInflatedSize(buffer, MAX_INFLATED);
    await workbook.xlsx.load(buffer);
  } catch {
    throw badRequest(`${name} 打不开，请另存为 xlsx 或 csv 再传。`, 'FILE_UNREADABLE');
  }
  if (workbook.worksheets.length > MAX_SHEETS) throw badRequest(`${name} 超过 ${MAX_SHEETS} 张表，读不了。`, 'FILE_TOO_LARGE');
  const sheets = workbook.worksheets.map((sheet) => ({ title: sheet.name, text: sheetText(sheet, name) })).filter(({ text }) => text.trim());
  return sheets.map(({ title, text }) => ({
    name: sheets.length > 1 ? `${name} ${title}` : name, hint: sheets.length > 1 ? title : name, text,
  }));
}

// 压缩包可能是 Excel，也可能是 Word，看里面有没有 Word 的正文。
function readWord(name, buffer) {
  try {
    const xml = readEntry(buffer, 'word/document.xml', MAX_INFLATED);
    return xml === null ? null : docxText(xml);
  } catch {
    throw badRequest(`${name} 打不开，请另存为 ${/\.docx$/i.test(name) ? 'docx' : 'xlsx 或 csv'} 再传。`, 'FILE_UNREADABLE');
  }
}

function assertLines(name, text) {
  const lines = toLines(text);
  if (lines.length > MAX_ROWS) throw badRequest(`${name} 超过 ${MAX_ROWS} 行，读不了。`, 'FILE_TOO_LARGE');
  if (lines.some((line) => line.length > MAX_LINE)) throw badRequest(`${name} 有一行超过 ${MAX_LINE} 字，读不了。`, 'FILE_TOO_LARGE');
}

async function readFile({ name, base64, type }) {
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0) throw badRequest(`${name} 是空文件。`, 'FILE_EMPTY');
  if (buffer.length > MAX_BYTES) throw badRequest(`${name} 超过 2 MB。`, 'FILE_TOO_LARGE');
  const zipped = buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (buffer.toString('latin1', 0, 5) === '%PDF-') throw badRequest(`${name} 是 PDF，网页读不了，请换成 Excel 或 Word 再传。`, 'FILE_UNREADABLE');
  if (/\.xls$/i.test(name) && !zipped) throw badRequest(`${name} 是旧版 Excel 格式，请另存为 xlsx 或 csv 再传。`, 'FILE_UNREADABLE');
  const word = zipped ? readWord(name, buffer) : null;
  if (word !== null && !word) throw badRequest(`${name} 里没有内容。`, 'FILE_EMPTY');
  if (zipped && !word) {
    const parts = await readWorkbook(name, buffer);
    if (!parts.length) throw badRequest(`${name} 里没有内容。`, 'FILE_EMPTY');
    // 一个工作簿里有好几份文件时，各按各的内容认类型。
    return parts.length > 1 ? parts : parts.map((part) => ({ ...part, type }));
  }

  const text = word ?? decodeText(buffer).replace(/^\uFEFF/, '');
  if (text.includes('\0')) throw badRequest(`${name} 不是文本、Excel 或 Word 文件。`, 'FILE_UNREADABLE');
  assertLines(name, text);
  const sections = splitBundle(text);
  if (!sections.length) return [{ name, hint: name, text, type }];
  return sections.map((section) => ({ name: `${name} ${section.label}`, hint: section.label, text: section.text, type: section.type }));
}

// 一份坏文件只影响它自己，别的照常读。
export async function readUploads(files) {
  if (!Array.isArray(files) || files.length === 0) throw badRequest('没有收到文件。', 'NO_FILES');
  if (files.length > MAX_FILES) throw badRequest(`一次最多传 ${MAX_FILES} 个文件。`, 'TOO_MANY_FILES');
  const documents = [];
  const failures = [];
  for (const file of files) {
    if (typeof file?.name !== 'string' || typeof file?.base64 !== 'string') throw badRequest('文件内容没传完整，请重新选择。');
    const name = file.name.slice(0, 120);
    const type = toDocType(file.type);
    try {
      documents.push(...await readFile({ name, base64: file.base64, type }));
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      failures.push({ name, type: type ?? typeFromName(name), message: error.message });
    }
  }
  if (!documents.length) throw badRequest(failures.map((item) => item.message).join(' '), 'NOTHING_READ');
  return {
    failures,
    documents: documents.map(({ name, hint, text, type }) => ({ name, text, lines: toLines(text), type: type ?? detectType(text, typeFromName(hint)) })),
  };
}

export async function writeWorkbook(sources) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  for (const type of DOC_TYPES.filter((item) => sources[item])) {
    const { lines } = sources[type];
    const sheet = workbook.addWorksheet(DOC_LABELS[type]);
    for (const { cells } of parseCsv(lines.join('\n'))) sheet.addRow(cells);
    for (let column = 1; column <= sheet.columnCount; column += 1) sheet.getColumn(column).width = column === 2 ? 28 : 18;
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
