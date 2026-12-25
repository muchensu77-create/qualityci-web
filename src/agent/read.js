import { DOC_LABELS, DOC_TYPES } from '../core/constants.js';
import { readModelJson } from '../core/extracting.js';
import { setPath } from '../core/fields.js';
import { identity } from '../core/normalize.js';
import { buildPartial, parseDocument } from '../core/parse.js';
import { verifyAgainstSource } from '../core/verify.js';
import { parseJson } from './bundle.js';
import { sectionsOf } from './sections.js';

const FIELDS = { event_id: '变更编号', document_id: '编号', revision: '版本', approved_at: '批准日期', revision_date: '修订日期', target: '目标值', minimum: '下限', maximum: '上限', unit: '单位' };

// 豆包抽出来的值，原文里找不到的不用，记下来告诉用户。
function dropUnfound(type, partial, lines) {
  const { event = { absent: true }, document } = partial;
  const holder = { event, documents: document ? [document] : [] };
  const lost = verifyAgainstSource(holder, { [type]: { lines } }).filter((item) => !item.found);
  for (const { path } of lost) setPath(holder, path, null);
  return lost.map(({ path, value }) => `${DOC_LABELS[type]}的${FIELDS[path.split('.').at(-1)] ?? '值'} ${value}`);
}

// 只读到编号、一行内容都没有的，当作没读出来，免得说成缺这缺那。
function isUsable({ event, document }) {
  if (event) return Boolean(event.event_id);
  const { process_steps: steps, risks, characteristics } = document.fields;
  return (risks ?? characteristics ?? steps).length > 0;
}

// 豆包没答上来的，按常见的表头对照着读。
function readFree(section, answer) {
  const { lines } = section;
  try {
    const record = readModelJson(answer ?? '');
    const type = section.type ?? (DOC_TYPES.includes(record.type) ? record.type : null);
    if (type && (record.document_id || record.event_id || record.items?.length)) {
      const partial = buildPartial(type, record);
      return { type, partial, byModel: true, lost: dropUnfound(type, partial, lines) };
    }
  } catch { /* 往下按表头读 */ }
  if (!section.type) return null;
  const loose = parseDocument(section.type, lines.join('\n'), { loose: true }).partial;
  return isUsable(loose) ? { type: section.type, partial: loose, byModel: true, lost: [] } : null;
}

const numberOf = (partial) => partial?.event?.event_id ?? partial?.document?.document_id ?? null;

// 同一类文件收到几份：用检验记录引用的那份，看不出就用管着受影响工序的那份，再不行用先发的。
function pickCopy(type, copies, read) {
  const cited = read.INSPECTION_RECORD?.[0].partial.document.fields.references?.[type]?.document_id;
  const affected = (read.CHANGE?.[0].partial.event.affected_process_steps ?? []).map(identity);
  const score = ({ partial }) => (cited && identity(numberOf(partial)) === identity(cited) ? 2 : 0)
    + ((partial.document?.fields.process_steps ?? []).some((step) => affected.includes(identity(step))) ? 1 : 0);
  return copies.reduce((best, copy) => (score(copy) > score(best) ? copy : best));
}

// known 是以前存下的字段，drafts 是豆包这次的回答，按份数的顺序来。
export function readText(text, known, drafts = []) {
  const found = { parts: {}, sources: {}, model: {}, unread: [], kept: [], extra: [], lost: [] };
  const read = {};
  let asked = 0;
  for (const section of sectionsOf(text, known)) {
    const got = section.free ? readFree(section, drafts[asked]) : section;
    if (section.free) asked += 1;
    if (!got) {
      found.unread.push({ type: section.type, name: section.label });
      continue;
    }
    found.lost.push(...got.lost ?? []);
    const copy = { ...got, label: section.label, lines: section.lines };
    const copies = read[got.type] ??= [];
    // 同一份又发了一遍，用后发的。
    const same = copies.findIndex((item) => numberOf(item.partial) && identity(numberOf(item.partial)) === identity(numberOf(got.partial)));
    if (same >= 0) copies[same] = copy;
    else copies.push(copy);
  }
  for (const [type, copies] of Object.entries(read)) {
    const used = copies.length > 1 ? pickCopy(type, copies, read) : copies[0];
    found.parts[type] = used.partial;
    found.sources[type] = { name: `${DOC_LABELS[type]}.csv`, lines: used.lines };
    if (used.byModel) found.model[type] = used.partial;
    for (const copy of copies) if (copy !== used) found.extra.push({ type, number: numberOf(copy.partial) ?? copy.label });
  }
  return found;
}

// 只发来一两份：编号和上次核对的一样，或者正好是上次缺的，就换上这几份，其余沿用上次的。
// 正在一份一份攒的（collecting），不看编号，直接并进去。
function withPrevious(now, text, { collecting = false, ...known }) {
  const types = Object.keys(now.parts);
  if (!text || !types.length || types.length === DOC_TYPES.length) return now;
  const before = readText(text, known);
  const same = (type) => numberOf(now.parts[type]) && numberOf(now.parts[type]) === numberOf(before.parts[type]);
  const lacked = (type) => !before.parts[type];
  if (!collecting && !(before.parts.CHANGE && types.every((type) => same(type) || lacked(type)))) return now;
  const model = Object.fromEntries(DOC_TYPES.flatMap((type) => {
    const partial = (now.parts[type] ? now : before).model[type];
    return partial ? [[type, partial]] : [];
  }));
  return { ...now, parts: { ...before.parts, ...now.parts }, sources: { ...before.sources, ...now.sources }, model, kept: collecting ? [] : types.map((type) => DOC_LABELS[type]) };
}

export function run({ text, parts, drafts, previous, previous_parts: previousParts }) {
  if (!text?.trim()) return { files: '' };
  return { files: JSON.stringify(withPrevious(readText(text, parseJson(parts, {}), drafts ?? []), previous, parseJson(previousParts, {}))) };
}
