import {
  CONTROL_FIELDS, DECISION_LABELS, DOC_LABELS, DOC_TYPES, RISK_LABELS, ROLE_LABELS, SPEC_FIELDS,
} from './constants.js';
import { characteristicName, pairName, stepName, unitName } from './names.js';
import { cleanText, identity, lineOf, textOrNull } from './normalize.js';
import {
  affectedCharacteristics, affectedPairs, affectedSteps, controlRow, currentApprovals, currentDocument, identityText,
  misboundRows, referenceMatches, requirementsOf, rowsForPair, sameSpecValue, unlinkedCharacteristics,
  validSpec, waiverCovers,
} from './rules.js';

const SPEC_DOCS = ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD'];
const STEP_DOCS = ['PROCESS_FLOW', 'PFMEA', 'CONTROL_PLAN'];

const NA = { text: '', line: null, state: 'na' };

// edit 指向案例里的字段，试改时按它写回；没有 edit 的格子改不了。
function cell(state, text, locator = null, edit = null) {
  const made = { text: text === null || text === undefined ? '' : String(text), line: lineOf(locator), state };
  return edit ? { ...made, edit } : made;
}
const ok = (...args) => cell('ok', ...args);
const bad = (...args) => cell('bad', ...args);
const missing = (text = '', ...rest) => cell('missing', text, ...rest);
// 规则不管、但读的人会想知道的值，只写出来，不连线。
const note = (...args) => cell('na', ...args);

const field = (path, kind = 'text') => ({ path, kind });

function pathTo(caseData, type, path) {
  return `documents.${caseData.documents.findIndex((doc) => doc.document_type === type)}.${path}`;
}

function row(key, label, group, rules, cells, extra = {}) {
  const full = Object.fromEntries(DOC_TYPES.map((type) => [type, cells[type] ?? NA]));
  const states = Object.values(full).map((item) => item.state);
  const status = states.includes('bad') ? 'bad' : states.includes('missing') ? 'missing' : 'ok';
  return { key, label, group, status, rules, cells: full, ...extra };
}

// 多数一致时只标少数；没有多数就都标，由负责人来定。
export function markDisagreement(cells, same = (a, b) => a.text === b.text) {
  const groups = [];
  for (const item of Object.values(cells).filter(({ state }) => state === 'ok')) {
    const group = groups.find(([first]) => same(first, item));
    if (group) group.push(item);
    else groups.push([item]);
  }
  if (groups.length < 2) return cells;
  const top = Math.max(...groups.map((group) => group.length));
  const leaders = groups.filter((group) => group.length === top);
  for (const group of groups) if (leaders.length > 1 || group !== leaders[0]) for (const item of group) item.state = 'bad';
  return cells;
}

function documentCells(caseData, build) {
  return Object.fromEntries(caseData.documents.map((doc) => [doc.document_type, build(doc, doc.document_type)]));
}

// 各份文件的版本号本来就不同，只列出来，不拉线比较。
function versionRow(caseData) {
  const { event } = caseData;
  return row('revision', '版本', '文件', [], {
    CHANGE: note(event.revision ?? '没写', event.loc?.revision, field('event.revision')),
    ...documentCells(caseData, (doc, type) => note(doc.revision ?? '没写', doc.loc?.revision, field(pathTo(caseData, type, 'revision')))),
  });
}

function referenceRows(caseData) {
  const record = currentDocument(caseData, 'INSPECTION_RECORD');
  const references = record?.fields.references ?? {};
  const citedPath = (key) => field(pathTo(caseData, 'INSPECTION_RECORD', `fields.references.${key}.revision`));
  const rows = ['SOP', 'CONTROL_PLAN'].map((type) => {
    const doc = currentDocument(caseData, type);
    const reference = references[type];
    const showId = reference && doc && reference.document_id !== doc.document_id;
    const text = (item) => (showId ? identityText(item) : item.revision ?? '没写');
    const state = !reference || !doc || referenceMatches(reference, doc) ? 'ok' : 'bad';
    return row(`reference:${type}`, `引用的${DOC_LABELS[type]}`, '文件', ['R005'], {
      [type]: doc ? cell(state, text(doc), doc.loc?.revision, field(pathTo(caseData, type, 'revision'))) : missing(),
      INSPECTION_RECORD: reference ? cell(state, text(reference), reference.locator, citedPath(type)) : missing(),
    });
  });
  for (const [key, reference] of Object.entries(references)) {
    if (key === 'SOP' || key === 'CONTROL_PLAN') continue;
    const name = DOC_LABELS[key.replace(/_\d+$/, '')] ?? key;
    rows.push(row(`reference:${key}`, '多出的引用', '文件', ['R005'], {
      INSPECTION_RECORD: bad(`${name} ${identityText(reference)}`, reference.locator),
    }));
  }
  return rows;
}

function dateCell(caseData, doc) {
  const { event } = caseData;
  const at = doc.loc?.revision_date;
  const edit = field(pathTo(caseData, doc.document_type, 'revision_date'), 'date');
  const shown = doc.revision_date ?? doc.unread?.revision_date;
  if (doc.status !== 'APPROVED') return note(shown ?? '没写', at, edit);
  if (!doc.revision_date) return missing(shown, at, edit);
  if (!event.approved_at || doc.revision_date >= event.approved_at) return ok(doc.revision_date, at, edit);
  if (!waiverCovers(doc, event)) return bad(doc.revision_date, at, edit);
  const { waiver_id: id, src } = doc.approved_waiver;
  return { ...ok(doc.revision_date, at, edit), waiver: { id, line: lineOf(src) } };
}

function fileRows(caseData) {
  const { event } = caseData;
  const rows = [];
  if (caseData.documents.some((doc) => doc.status !== 'APPROVED')) {
    rows.push(row('status', '状态', '文件', [], documentCells(caseData, (doc, type) => cell(
      doc.status === 'APPROVED' ? 'ok' : 'missing', doc.status === 'APPROVED' ? '已批准' : doc.status ?? doc.unread?.status, doc.loc?.status,
      field(pathTo(caseData, type, 'status'), 'status'),
    ))));
  }
  const approval = field('event.approved_at', 'date');
  const approvedAt = event.approved_at ?? event.unread?.approved_at;
  rows.push(versionRow(caseData), ...referenceRows(caseData), row('revision_date', '修订日期', '文件', ['R004'], {
    CHANGE: cell(event.approved_at ? 'ok' : 'missing', approvedAt, event.loc?.approved_at, approval),
    ...documentCells(caseData, (doc) => dateCell(caseData, doc)),
  }));
  return rows;
}

function stepRows(caseData) {
  const { event } = caseData;
  const at = event.loc?.affected_process_steps;
  const steps = affectedSteps(event);
  const affected = field('event.affected_process_steps', 'list');
  if (!steps.length) return [row('steps', '受影响工序', '受影响工序', ['R001'], { CHANGE: missing('', at, affected) })];
  return steps.map((step) => {
    const cells = { CHANGE: ok('受影响', at, affected) };
    for (const type of STEP_DOCS) {
      const doc = currentDocument(caseData, type);
      const listed = doc?.fields.process_steps?.some((item) => identity(item) === identity(step));
      const edit = field(pathTo(caseData, type, 'fields.process_steps'), 'list');
      cells[type] = doc ? cell(listed ? 'ok' : 'bad', listed ? '有' : '没有', doc.loc?.process_steps, edit) : missing();
    }
    return row(`step:${step}`, stepName(step), '受影响工序', ['R001'], cells);
  });
}

function itemPath(caseData, doc, item, key) {
  const list = doc.document_type === 'PFMEA' ? 'risks' : 'characteristics';
  return pathTo(caseData, doc.document_type, `fields.${list}.${doc.fields[list].indexOf(item)}.${key}`);
}

function presence(caseData, type, pair, absentState) {
  const doc = currentDocument(caseData, type);
  if (!doc) return missing();
  const found = rowsForPair(doc, pair).at(-1);
  const other = found ?? misboundRows(doc, pair, caseData.event)[0];
  if (!other) return cell(absentState, '没有');
  const edit = field(itemPath(caseData, doc, other, 'process_step_id'));
  return found ? ok('有', found.locator, edit) : bad(`写成${pairName(other)}`, other.locator, edit);
}

// 规格没写全的文件不参加比较，但它写对了的那几格不该跟着标黄。
function settleIncomplete(cells) {
  const agreed = Object.values(cells).filter((item) => item.state === 'ok').map((item) => item.text);
  for (const item of Object.values(cells)) if (item.state === 'missing' && item.text && agreed.includes(item.text)) item.state = 'ok';
}

// 变更单写明了要改到多少，就以它为准，没改到的标出来。
function followRequirement(cells, agrees) {
  for (const item of Object.values(cells)) {
    if (item.state === 'ok' && !agrees(item)) item.state = 'bad';
    else if (item.state === 'missing' && item.text && agrees(item)) item.state = 'ok';
  }
}

function specRows(caseData, pair, group, required) {
  return SPEC_FIELDS.map(({ key, label }) => {
    const cells = Object.fromEntries(SPEC_DOCS.map((type) => {
      const doc = currentDocument(caseData, type);
      const item = doc && controlRow(doc, pair);
      if (!item) return [type, missing()];
      const spec = item.specification ?? {};
      const edit = field(itemPath(caseData, doc, item, `specification.${key}`), key === 'unit' ? 'text' : 'number');
      const value = spec[key] ?? spec.unread?.[key];
      const made = cell(validSpec(item) ? 'ok' : 'missing', key === 'unit' ? unitName(value) : value, item.locator, edit);
      return [type, key === 'unit' ? { ...made, raw: value } : made];
    }));
    const same = (a, b) => sameSpecValue(key, a.raw ?? a.text, b.raw ?? b.text);
    const wanted = required?.values[key];
    if (wanted === undefined) settleIncomplete(markDisagreement(cells, same));
    else followRequirement(cells, (item) => same(item, { text: String(wanted) }));
    if (wanted !== undefined) {
      const edit = required.path ? field(`${required.path}.${key}`, key === 'unit' ? 'text' : 'number') : null;
      cells.CHANGE = { ...ok(key === 'unit' ? unitName(wanted) : wanted, required.locator, edit), raw: String(wanted) };
    }
    return row(`${key}:${pair.key}`, label, group, ['R002'], cells);
  });
}

function controlRows(caseData, pair, group) {
  const pfmea = currentDocument(caseData, 'PFMEA');
  const plan = currentDocument(caseData, 'CONTROL_PLAN');
  const risk = pfmea && rowsForPair(pfmea, pair).at(-1);
  const special = Boolean(pfmea && rowsForPair(pfmea, pair).some((item) => item.special_characteristic));
  const known = special || typeof risk?.special_characteristic === 'boolean';
  const flag = known ? (special ? '是' : '否') : risk?.unread?.special_characteristic;
  const item = plan && controlRow(plan, pair);
  const rows = [row(`special:${pair.key}`, '特殊特性', group, ['R003'], {
    PFMEA: risk ? cell(known ? 'ok' : 'missing', flag, risk.locator, field(itemPath(caseData, pfmea, risk, 'special_characteristic'), 'flag')) : missing(),
  })];
  for (const { key, label } of CONTROL_FIELDS) {
    const value = textOrNull(item?.[key]) ?? '';
    let state = 'ok';
    if (!plan) state = 'missing';
    else if (!value) state = special ? 'bad' : 'na';
    const shown = value || (item ? '空着' : state === 'bad' ? '没有' : '');
    rows.push(row(`${key}:${pair.key}`, label, group, ['R003'], {
      CONTROL_PLAN: cell(state, shown, item?.locator, item ? field(itemPath(caseData, plan, item, key)) : null),
    }));
  }
  return rows;
}

function pairRows(caseData) {
  const { event } = caseData;
  const rows = [];
  const group = '受影响特性';
  if (!affectedCharacteristics(event).length) {
    const edit = field('event.affected_characteristics', 'list');
    rows.push(row('characteristics', '受影响特性', group, ['R002'], { CHANGE: missing('', event.loc?.affected_characteristics, edit) }));
  }
  if (!affectedPairs(event).length) {
    rows.push(row('links', '对应的工序', group, ['R001', 'R002', 'R003'], { CHANGE: missing() }));
  } else {
    for (const name of unlinkedCharacteristics(event)) {
      rows.push(row(`link:${name}`, `${characteristicName(name)}对应的工序`, group, ['R001', 'R002', 'R003'], { CHANGE: missing() }));
    }
  }
  const { byPair, unclear } = requirementsOf(caseData);
  if (unclear.length) {
    const text = [...new Set(unclear.map((question) => question.text))].join('；');
    rows.push(row('requirement', '变更要求', group, ['R002'], { CHANGE: missing(text, event.loc?.change_summary) }));
  }
  for (const pair of affectedPairs(event)) {
    const name = pairName(pair);
    const cells = { CHANGE: ok('受影响', pair.locator) };
    for (const type of ['PFMEA', 'CONTROL_PLAN']) cells[type] = presence(caseData, type, pair, 'bad');
    for (const type of ['SOP', 'INSPECTION_RECORD']) cells[type] = presence(caseData, type, pair, 'missing');
    rows.push(
      row(`listed:${pair.key}`, '列入', name, ['R001', 'R002', 'R003'], cells),
      ...specRows(caseData, pair, name, byPair.get(pair.key)),
      ...controlRows(caseData, pair, name),
    );
  }
  return rows;
}

function evidenceRows(event) {
  const list = event.validation_evidence ?? [];
  if (!list.length) return [row('evidence', '验证证据', '验证和审批', ['R006'], { CHANGE: missing() })];
  return list.map((item, index) => {
    const passed = item.result === 'PASS';
    const located = Boolean(cleanText(item.locator));
    const text = !passed ? item.result ?? '没写结果' : located ? '通过' : '通过，没写报告位置';
    return row(`evidence:${index}`, `验证 ${item.evidence_id ?? ''}`.trim(), '验证和审批', ['R006'], {
      CHANGE: cell(passed && located ? 'ok' : 'bad', text, item.src, field(`event.validation_evidence.${index}.result`, 'result')),
    });
  });
}

function approvalCell(event, role) {
  const all = event.approvals ?? [];
  const mine = all.filter((item) => item.role === role);
  const label = (item) => DECISION_LABELS[item.decision] ?? item.decision ?? '没写决定';
  const made = (state, text, item) => cell(state, text, item.src, field(`event.approvals.${all.indexOf(item)}.decision`, 'decision'));
  if (event.risk_level !== 'HIGH') return mine.length ? made('na', label(mine.at(-1)), mine.at(-1)) : NA;
  const current = currentApprovals(event).filter((item) => item.role === role);
  const refused = current.find((item) => item.decision && item.decision !== 'APPROVED');
  if (refused) return made('bad', label(refused), refused);
  const signed = current.find((item) => item.decision === 'APPROVED');
  if (signed) return made('ok', '批准', signed);
  if (current.length) return made('bad', '没写决定', current.at(-1));
  const stale = mine.at(-1);
  return stale ? made('bad', stale.event_revision ? `批的是第 ${stale.event_revision} 版` : '没写批的哪一版', stale) : bad('没有批准');
}

function approvalRows(event) {
  const risk = RISK_LABELS[event.risk_level];
  return [
    row('risk', '风险等级', '验证和审批', ['R007'], {
      CHANGE: cell(risk ? 'ok' : 'missing', risk ?? event.risk_level, event.loc?.risk_level, field('event.risk_level', 'risk')),
    }),
    ...evidenceRows(event),
    ...Object.entries(ROLE_LABELS).map(([role, label]) => row(`approval:${role}`, label, '验证和审批', ['R007'], {
      CHANGE: approvalCell(event, role),
    })),
  ];
}

export function buildMatrix(caseData) {
  return {
    columns: DOC_TYPES,
    rows: [...fileRows(caseData), ...stepRows(caseData), ...pairRows(caseData), ...approvalRows(caseData.event)],
  };
}
