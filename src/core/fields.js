import { CONTROL_FIELDS, DECISION_LABELS, DOC_LABELS, RISK_LABELS, ROLE_LABELS, SPEC_FIELDS } from './constants.js';
import { pairName } from './names.js';
import {
  cleanText, lineOf, textOrNull, toDate, toDecision, toFlag, toList, toNumber, toResult, toRisk, toRole, toStatus,
} from './normalize.js';

const READERS = {
  text: textOrNull, date: toDate, number: toNumber, list: toList, risk: toRisk, flag: toFlag, status: toStatus,
  result: toResult, role: toRole, decision: toDecision,
};

const HINTS = { date: '要写成 2024-02-01 这样的日期', number: '要写数字', risk: '要写高、中或低', flag: '要写是或否', status: '要写已批准或没批准' };

export function showValue(kind, value) {
  if (value === null || value === undefined) return '';
  if (kind === 'list') return value.join('；');
  if (kind === 'risk') return RISK_LABELS[value] ?? value;
  if (kind === 'flag') return value ? '是' : '否';
  if (kind === 'status') return value === 'APPROVED' ? '已批准' : value;
  if (kind === 'result') return value === 'PASS' ? '通过' : value;
  if (kind === 'role') return ROLE_LABELS[value] ?? value;
  if (kind === 'decision') return DECISION_LABELS[value] ?? value;
  return String(value);
}

export function readValue(kind, raw) {
  const blank = Array.isArray(raw) ? raw.length === 0 : cleanText(raw) === '';
  if (blank) return { value: kind === 'list' ? [] : null };
  const value = READERS[kind](raw);
  const wrong = value === null || (kind === 'risk' && !RISK_LABELS[value]);
  return wrong ? { value: null, error: HINTS[kind] } : { value };
}

function collector(docType) {
  const fields = [];
  const add = (group, locator, prefix, node, specs) => {
    for (const [key, label, kind = 'text'] of specs) {
      fields.push({ docType, group, label, kind, path: `${prefix}.${key}`, value: node[key] ?? null, raw: node.unread?.[key] ?? null, line: lineOf(locator ?? node.loc?.[key]) });
    }
  };
  return { fields, add };
}

function eventFields(event) {
  const { fields, add } = collector('CHANGE');
  add('', null, 'event', event, [
    ['event_id', '变更编号'], ['revision', '版本'], ['approved_at', '批准日期', 'date'], ['risk_level', '风险等级', 'risk'],
    ['affected_process_steps', '受影响工序', 'list'], ['affected_characteristics', '受影响特性', 'list'], ['change_summary', '变更内容'],
  ]);
  if ('no_requirement' in event) add('', null, 'event', event, [['no_requirement', '变更内容里的数和规格无关', 'flag']]);
  event.affected_links.forEach((link, i) => {
    const at = `event.affected_links.${i}`;
    add(`组合 ${i + 1}`, link.locator, at, link, [['process_step_id', '工序'], ['characteristic_id', '特性']]);
    if (!link.specification) return;
    add(`组合 ${i + 1}`, link.locator, `${at}.specification`, link.specification,
      SPEC_FIELDS.map(({ key, label }) => [key, `要求${label}`, key === 'unit' ? 'text' : 'number']));
  });
  event.validation_evidence.forEach((item, i) => add(`验证证据 ${i + 1}`, item.src, `event.validation_evidence.${i}`, item, [
    ['evidence_id', '编号'], ['result', '结果', 'result'], ['locator', '报告位置'],
  ]));
  event.approvals.forEach((item, i) => add(`审批 ${i + 1}`, item.src, `event.approvals.${i}`, item, [
    ['role', '角色', 'role'], ['decision', '决定', 'decision'], ['event_revision', '批准的版本'],
  ]));
  return fields;
}

function documentFields(doc, index) {
  const { fields, add } = collector(doc.document_type);
  const base = `documents.${index}`;
  add('', null, base, doc, [
    ['document_id', '文件编号'], ['revision', '版本'], ['status', '状态', 'status'], ['revision_date', '修订日期', 'date'],
  ]);
  add('', doc.loc?.process_steps, `${base}.fields`, doc.fields, [['process_steps', '工序清单', 'list']]);
  doc.fields.risks?.forEach((risk, i) => add(pairName(risk), risk.locator, `${base}.fields.risks.${i}`, risk, [
    ['process_step_id', '工序'], ['characteristic_id', '特性'], ['special_characteristic', '特殊特性', 'flag'],
  ]));
  doc.fields.characteristics?.forEach((item, i) => {
    const at = `${base}.fields.characteristics.${i}`;
    add(pairName(item), item.locator, at, item, [['process_step_id', '工序'], ['characteristic_id', '特性']]);
    add(pairName(item), item.locator, `${at}.specification`, item.specification,
      SPEC_FIELDS.map(({ key, label }) => [key, label, key === 'unit' ? 'text' : 'number']));
    if (doc.document_type === 'CONTROL_PLAN') {
      add(pairName(item), item.locator, at, item, CONTROL_FIELDS.map(({ key, label }) => [key, label]));
    }
  });
  for (const [key, reference] of Object.entries(doc.fields.references ?? {})) {
    add(`引用${DOC_LABELS[key] ?? key}`, reference.locator, `${base}.fields.references.${pathKey(key)}`, reference, [
      ['document_id', '编号'], ['revision', '版本'],
    ]);
  }
  return fields;
}

export function listFields({ event, documents }) {
  return [...(event.absent ? [] : eventFields(event)), ...documents.flatMap(documentFields)];
}

// 引用类型是文件里的原话，可能带点号，拼进路径前先换掉。
export const pathKey = (key) => key.replaceAll('%', '%25').replaceAll('.', '%2E');
const keysOf = (path) => path.split('.').map((key) => key.replaceAll('%2E', '.').replaceAll('%25', '%'));

export function getPath(node, path) {
  return keysOf(path).reduce((value, key) => value?.[key], node);
}

export function setPath(node, path, value) {
  const keys = keysOf(path);
  const last = keys.pop();
  const parent = keys.reduce((inner, key) => inner[key], node);
  parent[last] = value;
  if (parent.unread) delete parent.unread[last];
}

// 只接受已有字段的新值，不让提交的内容增删行或改行号。
export function applyEdits(original, submitted) {
  const next = structuredClone(original);
  const edits = [];
  for (const { path, docType, group, label, kind, value, line } of listFields(original)) {
    const { value: after, error } = readValue(kind, getPath(submitted, path));
    const name = [group, label].filter(Boolean).join(' ');
    if (error) return { error: `${DOC_LABELS[docType]}的${name}${error}。` };
    if (JSON.stringify(after) === JSON.stringify(value)) continue;
    setPath(next, path, after);
    edits.push({ docType, label: name, from: showValue(kind, value), to: showValue(kind, after), path, line });
  }
  return { case: next, edits };
}
