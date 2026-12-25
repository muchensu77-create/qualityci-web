import { DOC_LABELS, SPEC_FIELDS } from './constants.js';
import { parseCsv, recordAt } from './csv.js';
import { pathKey } from './fields.js';
import { identity, lineOf, toDate, toNumber } from './normalize.js';

const SENTENCE_NUMBER = /[+-]?\d+(?:\.\d+)?/g;
const SENTENCE_DATE = /\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}/g;

// 表格按格子比；一段文字里的值，从句子里把数字和日期挑出来比。
function appears(cells, value) {
  const words = (pattern) => cells.flatMap((cell) => cell.match(pattern) ?? []);
  if (typeof value === 'number') return cells.some((cell) => toNumber(cell) === value) || words(SENTENCE_NUMBER).some((word) => Number(word) === value);
  if (cells.some((cell) => identity(cell).includes(identity(value)))) return true;
  return toDate(value) === value && (cells.some((cell) => toDate(cell) === value) || words(SENTENCE_DATE).some((word) => toDate(word) === value));
}

function* checkedFields({ event, documents }) {
  if (!event.absent) {
    for (const key of ['event_id', 'revision', 'approved_at']) {
      yield { path: `event.${key}`, value: event[key], docType: 'CHANGE', locator: event.loc?.[key] };
    }
  }
  for (const [index, doc] of documents.entries()) {
    const base = { docType: doc.document_type };
    for (const key of ['document_id', 'revision', 'revision_date']) {
      yield { ...base, path: `documents.${index}.${key}`, value: doc[key], locator: doc.loc?.[key] };
    }
    for (const [at, item] of (doc.fields.characteristics ?? []).entries()) {
      for (const { key } of SPEC_FIELDS) {
        const path = `documents.${index}.fields.characteristics.${at}.specification.${key}`;
        const { written } = item.specification;
        yield { ...base, path, value: item.specification[key] === null ? null : written ?? item.specification[key], locator: item.locator };
      }
    }
    for (const [key, reference] of Object.entries(doc.fields.references ?? {})) {
      const path = `documents.${index}.fields.references.${pathKey(key)}`;
      yield { ...base, path: `${path}.document_id`, value: reference.document_id, locator: reference.locator };
      yield { ...base, path: `${path}.revision`, value: reference.revision, locator: reference.locator };
    }
  }
}

export function verifyAgainstSource(caseData, sources) {
  const checked = [];
  for (const { path, value, docType, locator } of checkedFields(caseData)) {
    if (value === null || value === undefined) continue;
    const lines = sources[docType]?.lines ?? [];
    const claimed = lineOf(locator);
    const found = claimed ? claimed <= lines.length && appears([...recordAt(lines, claimed).cells, lines[claimed - 1]], value)
      : lines.some((line) => appears(parseCsv(line, 1)[0]?.cells ?? [], value));
    checked.push({ path, value, docType, doc: DOC_LABELS[docType], line: claimed, found });
  }
  return checked;
}
