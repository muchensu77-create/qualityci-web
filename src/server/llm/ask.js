import { listCells, listTried } from '../../core/asked.js';
import { askMessages } from './prompts.js';

const TIMEOUT = 8000;
const KINDS = ['change', 'status', 'accuracy', 'other'];
const MAX_ITEMS = 20;
const MAX_TEXT = 200;

const text = (value) => (['string', 'number'].includes(typeof value) ? String(value).slice(0, MAX_TEXT).trim() : '');
const list = (value) => (Array.isArray(value) ? value : [value ?? []].flat()).slice(0, MAX_ITEMS);
const texts = (value) => list(value).map(text).filter(Boolean);

export function cleanReading(raw) {
  const start = raw.indexOf('{');
  const data = JSON.parse(raw.slice(start, raw.lastIndexOf('}') + 1));
  if (!KINDS.includes(data.kind)) throw new Error('读出来的类别不对');
  const edits = list(data.edits).filter((item) => item && typeof item === 'object')
    .map(({ doc, field, to }) => ({ doc: text(doc), field: text(field), to: text(to) })).filter((item) => item.field || item.to);
  return { kind: data.kind, more: data.more === true, edits, plan: texts(data.plan), keep: texts(data.keep), mentions: texts(data.mentions), unclear: texts(data.unclear) };
}

// 豆包只把问句读成要改哪一格、改成多少，不下结论。读不成就返回 null，退回按句式认。
export async function readQuestion({ check, caseData, before, question }, { llm, ...options }) {
  try {
    const earlier = before && { question: before.question, tried: listTried(caseData, before.tried) };
    const messages = askMessages({ cells: listCells(caseData), plan: check.resolution?.changes, before: earlier, question });
    return cleanReading(await llm.complete(messages, { ...options, temperature: 0, timeout: TIMEOUT }));
  } catch {
    return null;
  }
}
