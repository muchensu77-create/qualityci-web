import { DOC_LABELS } from './constants.js';
import { parseCsv } from './csv.js';
import { characteristicName, pairName, partOf, stepName } from './names.js';
import {
  identity, pairKey, textOrNull, titleType, toDate, toDecision, toDocType, toFlag, toList, toLocator,
  toNumber, toResult, toRevision, toRisk, toRole, toScope, toStatus,
} from './normalize.js';
import { requirementsOf, waiverCovers } from './rules.js';
import { readSpecText } from './tolerance.js';
import { fillScope } from './scope.js';

const CHANGE_META = {
  变更编号: 'event_id', 文件类型: 'document_type', 版本: 'revision', 批准日期: 'approved_at',
  风险等级: 'risk_level', 受影响工序: 'affected_process_steps', 受影响特性: 'affected_characteristics',
  变更内容: 'change_summary',
};

const DOCUMENT_META = {
  文件编号: 'document_id', 文件类型: 'document_type', 版本: 'revision', 状态: 'status',
  修订日期: 'revision_date', 工序清单: 'process_steps',
};

const SPEC_COLUMNS = {
  工序: 'process_step_id', 特性: 'characteristic_id', 目标值: 'target', 下限: 'minimum', 上限: 'maximum', 单位: 'unit',
};

const TABLES = {
  CHANGE: {
    affected_links: { 组合工序: 'process_step_id', 组合特性: 'characteristic_id' },
    validation_evidence: { 证据编号: 'evidence_id', 证据结果: 'result', 证据位置: 'locator' },
    approvals: { 审批角色: 'role', 审批决定: 'decision', 批准的变更版本: 'event_revision' },
    waivers: {
      豁免编号: 'waiver_id', 对应文件编号: 'document_id', 对应变更版本: 'event_revision', 豁免范围: 'scope',
      批准角色: 'approved_roles', 生效日期: 'valid_from', 失效日期: 'valid_until', 登记位置: 'locator',
    },
  },
  PROCESS_FLOW: {},
  PFMEA: {
    items: {
      失效模式编号: 'failure_mode_id', 工序: 'process_step_id', 特性: 'characteristic_id',
      是否特殊特性: 'special_characteristic', 后果: 'effect',
    },
  },
  CONTROL_PLAN: {
    items: {
      工序: 'process_step_id', 控制项编号: 'control_id', 特性: 'characteristic_id', 目标值: 'target', 下限: 'minimum',
      上限: 'maximum', 单位: 'unit', 控制方法: 'control_method', 频次: 'frequency', 反应计划: 'reaction_plan',
    },
  },
  SOP: { items: SPEC_COLUMNS },
  INSPECTION_RECORD: {
    items: SPEC_COLUMNS,
    references: { 引用文件类型: 'document_type', 引用文件编号: 'document_id', 引用版本: 'revision' },
  },
};

// 写了更好、不写也行的列。
const OPTIONAL = {
  affected_links: { 要求目标值: 'target', 要求下限: 'minimum', 要求上限: 'maximum', 要求单位: 'unit' },
};

const ALIASES = {
  event_id: ['变更单号', '变更单编号', 'ecn no', 'eco no', 'ecn no.', 'change no.'],
  document_id: ['控制计划编号', '流程图编号', '作业指导书编号', '指导书编号', 'fmea编号', 'pfmea编号', '编号', '文件号', '文件编码', 'document no.', 'doc no.', 'document id'],
  document_type: ['类型', 'document type', 'type'],
  revision: ['版次', '版本号', '版本/状态', 'rev', 'rev.', 'revision', 'version'],
  status: ['文件状态', 'status'],
  approved_at: ['批准日', '批准时间', 'approved date', 'approval date'],
  revision_date: ['修订', '修订日', '修订时间', '生效日期', 'revision date', 'rev. date', 'date'],
  risk_level: ['风险', '风险级别', 'risk level', 'risk'],
  process_steps: ['工序', '工序列表', '涉及工序', 'process steps', 'processes'],
  affected_process_steps: ['影响工序', '涉及工序', 'affected processes', 'affected process steps'],
  affected_characteristics: ['影响特性', '涉及特性', 'affected characteristics'],
  change_summary: ['变更说明', '变更描述', 'change description', 'description'],
  process_step_id: ['工序编号', '过程编号', '零件/过程编号', '工位', '工序号', 'process', 'process step', 'operation', 'station'],
  characteristic_id: ['特性编号', '产品特性', '过程特性', '质量特性', 'characteristic', 'ctq'],
  failure_mode_id: ['失效模式', 'failure mode'],
  special_characteristic: ['特殊特性', '特殊特性分类', 'special characteristic', 'sc'],
  effect: ['失效后果', 'effect'],
  control_id: ['控制编号', 'control no.', 'control no', 'control id'],
  spec_text: ['规格', '规格/公差', '规格公差', '产品规格', '规格要求', 'specification', 'specification/tolerance'],
  target: ['标准值', '名义值', 'target', 'nominal'],
  minimum: ['下限值', '最小值', 'lsl', 'min', 'minimum'],
  maximum: ['上限值', '最大值', 'usl', 'max', 'maximum'],
  unit: ['计量单位', 'unit'],
  control_method: ['检查方法', '检验方法', '测量技术', '评价/测量技术', 'method', 'control method'],
  frequency: ['频率', '检验频次', '容量/频率', '样本容量/频率', 'frequency', 'freq.'],
  reaction_plan: ['异常处理', '处置措施', 'reaction plan', 'reaction'],
  evidence_id: ['验证编号', 'evidence no.'],
  result: ['验证结果', 'result'],
  locator: ['报告位置', 'location'],
  role: ['角色', 'role'],
  decision: ['决定', 'decision'],
  event_revision: ['变更版本', 'change revision'],
};

const ROW_KEY = {
  affected_links: 'characteristic_id', validation_evidence: 'evidence_id', approvals: 'role', waivers: 'waiver_id',
  items: 'characteristic_id', references: 'revision',
};

const metaOf = (type) => (type === 'CHANGE' ? CHANGE_META : DOCUMENT_META);

function columnReader(labels, loose) {
  const index = new Map();
  if (loose && labels.目标值) for (const alias of ALIASES.spec_text) index.set(identity(alias), 'spec_text');
  for (const [label, key] of Object.entries(labels)) {
    index.set(identity(label), key);
    if (loose) for (const alias of ALIASES[key] ?? []) if (!index.has(identity(alias))) index.set(identity(alias), key);
  }
  return (cell) => index.get(identity(cell)) ?? null;
}

function findHeader(type, cells, loose) {
  const filled = cells.filter(Boolean);
  for (const [name, labels] of Object.entries(TABLES[type])) {
    const read = columnReader({ ...labels, ...OPTIONAL[name] }, loose);
    const keys = cells.map(read);
    const hits = new Set(keys.filter(Boolean)).size;
    const complete = hits === filled.length && Object.values(labels).every((key) => keys.includes(key));
    if (complete || (loose && hits >= 2 && keys.includes(ROW_KEY[name]))) return { name, keys };
  }
  return null;
}

// 原文里某一行的某个字段在第几格，从 0 数起。meta 表示这一行是“名称,值”。
export function placeOf(type, lines, lineNumber, key) {
  const cellsAt = (index) => parseCsv(lines[index] ?? '', 1)[0]?.cells ?? [];
  const own = cellsAt(lineNumber - 1);
  if (columnReader(metaOf(type), true)(own[0] ?? '') === key) {
    return { column: Math.max(own.findIndex((cell, index) => index > 0 && cell), 1), meta: true };
  }
  for (let index = lineNumber - 2; index >= 0; index -= 1) {
    const header = findHeader(type, cellsAt(index), true);
    if (header) return header.keys.includes(key) ? { column: header.keys.indexOf(key), meta: false } : null;
  }
  return null;
}

// 这两列是随手写的句子，里面没加引号的逗号也算正文。
const PROSE_COLUMNS = ['reaction_plan', 'effect'];

function readRow(header, { line, cells }) {
  const row = { row: line };
  const last = header.keys.length - 1;
  const filled = cells.slice(0, cells.findLastIndex(Boolean) + 1);
  header.keys.forEach((key, i) => {
    if (!key) return;
    const value = i === last && PROSE_COLUMNS.includes(key) ? filled.slice(i).join(',') : (cells[i] ?? '');
    // 产品特性、过程特性这类分成几列写的，取填了的那一列。
    if (value || row[key] === undefined) row[key] = value;
  });
  return row;
}

const INLINE_VALUES = {
  document_id: /^(?=.*\d)[\w./-]{2,40}$/, event_id: /^(?=.*\d)[\w./-]{2,40}$/, revision: /^(?:[A-Za-z]{0,2}[./-]?\d{0,3})(?:\/\d{1,3})?$/,
  revision_date: /^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?$/, approved_at: /^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?$/,
  status: /^(?:已批准|已发布|批准|发布|草稿|approved|released)$/i,
};

// 表头上方常见“版本：C/0”“控制计划编号 CP-210 版本 E”这样挤在一格里的信息。
function readInlineMeta(cells, line, readMeta, record) {
  for (const cell of cells) {
    const words = cell.slice(0, 300).split(/[：:\s]+/);
    words.slice(0, -1).forEach((label, index) => {
      const key = readMeta(label);
      const value = words[index + 1].replace(/[，,；;。].*$/, '');
      // 标题里也有“修订”“版本”这些词，后面跟的不像值就不认。
      if (!key || record[key] !== undefined || !INLINE_VALUES[key]?.test(value)) return;
      record[key] = value;
      record.rows[key] = line;
    });
  }
}

function readRecord(type, text, { loose = false } = {}) {
  const readMeta = columnReader(metaOf(type), loose);
  const record = { rows: {} };
  for (const name of Object.keys(TABLES[type])) record[name] = [];
  const unknown = [];
  let header = null;

  for (const { line, cells } of parseCsv(text)) {
    if (cells.every((cell) => cell === '')) continue;
    const nextHeader = findHeader(type, cells, loose);
    if (nextHeader) {
      header = nextHeader;
      continue;
    }
    if (header) {
      record[header.name].push(readRow(header, { line, cells }));
      continue;
    }
    if (loose) readInlineMeta(cells, line, readMeta, record);
    const key = readMeta(cells[0]);
    if (key && record[key] === undefined) {
      record[key] = cells.slice(1).filter(Boolean).join(',');
      record.rows[key] = line;
    } else unknown.push({ line, text: cells.join(',') });
  }
  return { record, unknown };
}

// 写了但读不懂的值留着原文，核对时能说清楚写的是什么。
function unreadable(source, node, keys) {
  const unread = Object.fromEntries(keys.filter((key) => node[key] === null && textOrNull(source[key])).map((key) => [key, textOrNull(source[key])]));
  return Object.keys(unread).length ? { unread } : {};
}

const LIMIT_KEYS = ['target', 'minimum', 'maximum'];

// 没单列出来的值，从写在一起的规格原文里补；和已经列出来的对不上就不补。
function specification(row) {
  const spec = { target: toNumber(row.target), minimum: toNumber(row.minimum), maximum: toNumber(row.maximum), unit: textOrNull(row.unit) };
  const written = textOrNull(row.spec_text);
  if (written) {
    const limits = readSpecText(written);
    const given = LIMIT_KEYS.filter((key) => textOrNull(row[key]));
    const adds = LIMIT_KEYS.some((key) => !given.includes(key) && limits[key] !== null);
    const agrees = given.every((key) => spec[key] === limits[key]);
    if (!given.length || (adds && agrees)) return { ...limits, unit: spec.unit ?? limits.unit, written };
  }
  return { ...spec, ...unreadable(row, spec, LIMIT_KEYS) };
}

// 表里的“特性编号”常常只是 1、2、31 这样的流水号，别的文件对不上，这时用名称。
function characteristicOf({ characteristic_id: id, characteristic_name: name }) {
  const serial = /^\d{1,3}$/.test(textOrNull(id) ?? '');
  return textOrNull(serial ? textOrNull(name) ?? id : id) ?? textOrNull(name);
}

function buildItem(type, row) {
  const base = {
    process_step_id: textOrNull(row.process_step_id),
    characteristic_id: characteristicOf(row),
    locator: toLocator(row.row),
  };
  if (type === 'PFMEA') {
    const risk = {
      failure_mode_id: textOrNull(row.failure_mode_id), ...base,
      special_characteristic: toFlag(row.special_characteristic), effect: textOrNull(row.effect),
    };
    return { ...risk, ...unreadable(row, risk, ['special_characteristic']) };
  }
  if (type === 'CONTROL_PLAN') {
    return {
      ...base, control_id: textOrNull(row.control_id), specification: specification(row),
      control_method: textOrNull(row.control_method), frequency: textOrNull(row.frequency),
      reaction_plan: textOrNull(row.reaction_plan),
    };
  }
  return { ...base, specification: specification(row) };
}

function buildReferences(rows) {
  const references = {};
  for (const row of rows) {
    const name = textOrNull(row.document_type) ?? '未写类型';
    const base = toDocType(name) ?? (name in {} ? `“${name}”` : name);
    let key = base;
    for (let n = 2; key in references; n += 1) key = `${base}_${n}`;
    references[key] = {
      document_id: textOrNull(row.document_id), revision: toRevision(row.revision), locator: toLocator(row.row),
    };
  }
  return references;
}

export function requirement(row) {
  const { target, minimum, maximum, unit } = specification(row);
  return [target, minimum, maximum].some((value) => value !== null) ? { specification: { target, minimum, maximum, unit } } : {};
}

function buildEvent(record) {
  const event = {
    event_id: textOrNull(record.event_id),
    revision: toRevision(record.revision),
    approved_at: toDate(record.approved_at),
    risk_level: toRisk(record.risk_level),
    change_summary: textOrNull(record.change_summary),
    affected_process_steps: toList(record.affected_process_steps),
    affected_characteristics: toList(record.affected_characteristics),
    affected_links: (record.affected_links ?? []).map((row) => ({
      process_step_id: textOrNull(row.process_step_id), characteristic_id: textOrNull(row.characteristic_id),
      locator: toLocator(row.row), ...requirement(row),
    })),
    validation_evidence: (record.validation_evidence ?? []).map((row) => ({
      evidence_id: textOrNull(row.evidence_id), result: toResult(row.result), locator: textOrNull(row.locator),
      src: toLocator(row.row),
    })),
    approvals: (record.approvals ?? []).map((row) => ({
      role: toRole(row.role), decision: toDecision(row.decision), event_revision: toRevision(row.event_revision),
      src: toLocator(row.row),
    })),
    loc: locators(record.rows),
  };
  return { ...event, ...unreadable(record, event, ['approved_at']) };
}

function buildWaivers(rows = []) {
  return rows.map((row) => ({
    waiver_id: textOrNull(row.waiver_id), document_id: textOrNull(row.document_id),
    event_revision: toRevision(row.event_revision), scope: toScope(row.scope),
    approved_roles: toList(row.approved_roles).map(toRole), valid_from: toDate(row.valid_from),
    valid_until: toDate(row.valid_until), locator: textOrNull(row.locator), src: toLocator(row.row),
  }));
}

function locators(rows = {}) {
  return Object.fromEntries(
    Object.entries(rows).filter(([key]) => key !== 'document_type').map(([key, line]) => [key, toLocator(line)]),
  );
}

function buildDocument(type, record) {
  const items = (record.items ?? []).map((row) => buildItem(type, row));
  // 没单列工序清单的，表里写到的工序就是它覆盖的工序。
  const listed = toList(record.process_steps);
  const steps = listed.length ? listed : [...new Set(items.map((item) => item.process_step_id).filter(Boolean))];
  const fields = { process_steps: steps };
  if (type === 'PFMEA') fields.risks = items;
  else if (type !== 'PROCESS_FLOW') fields.characteristics = items;
  if (type === 'INSPECTION_RECORD' && record.references?.length) fields.references = buildReferences(record.references);
  const document = {
    document_id: textOrNull(record.document_id),
    document_type: type,
    revision: toRevision(record.revision),
    status: toStatus(record.status, type),
    revision_date: toDate(record.revision_date),
    fields,
    loc: locators(record.rows),
  };
  return { ...document, ...unreadable(record, document, ['revision_date', 'status']) };
}

export function buildPartial(type, record) {
  return type === 'CHANGE'
    ? { event: buildEvent(record), waivers: buildWaivers(record.waivers) }
    : { document: buildDocument(type, record) };
}

export function parseDocument(type, text, options) {
  const { record, unknown } = readRecord(type, text, options);
  const idKey = type === 'CHANGE' ? 'event_id' : 'document_id';
  const issues = unknown.map(({ line, text: raw }) => ({ line, message: `第 ${line} 行没认出来：${raw}` }));
  if (record[idKey] === undefined) issues.push({ line: null, message: `没找到${DOC_LABELS[type]}的编号` });
  return { partial: buildPartial(type, record), issues };
}

export function templateLines(type) {
  const filled = { 文件类型: DOC_LABELS[type] };
  return [
    ...Object.keys(metaOf(type)).map((label) => `${label},${filled[label] ?? ''}`),
    ...Object.entries(TABLES[type]).map(([name, columns]) => Object.keys({ ...columns, ...OPTIONAL[name] }).join(',')),
  ];
}

const REFERS = /依据|引用|参照|参考|根据|按照|见/;

// 先看写明的文件类型，再看第一行标题，再看文件名，最后才看第二、三行里像标题的短句；正文里提到别的文件不算。
export function detectType(text, byName = null) {
  const top = parseCsv(text, 12);
  for (const { cells } of top) {
    if (['文件类型', 'document type', '类型'].includes(identity(cells[0]))) return toDocType(cells[1]);
  }
  const [first = '', ...next] = top.slice(0, 3).map(({ cells }) => cells.join(' ').trim());
  const below = next.filter((line) => line.length <= 40 && !REFERS.test(line)).map(titleType).find(Boolean);
  return titleType(first) ?? byName ?? below ?? null;
}

export function splitBundle(text) {
  const marker = /^===\s*(.+?)\s*===\s*$/;
  const sections = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.startsWith('===') && line.length < 200 && marker.exec(line.replace(/,{1,20}$/, ''));
    if (match) sections.push({ label: match[1], type: toDocType(match[1]), lines: [] });
    else sections.at(-1)?.lines.push(line);
  }
  return sections.map(({ label, type, lines }) => ({ label, type, text: lines.join('\n').trimEnd() }));
}

export function toLines(text) {
  const lines = text.split(/\r\n?|\n/);
  return lines.slice(0, Math.max(lines.findLastIndex((line) => line !== ''), 0) + 1);
}

function missingDocument(type) {
  return { path: null, label: `整份${DOC_LABELS[type]}`, docType: type };
}

function missingEvent(event) {
  const gaps = [];
  const need = (path, label, absent) => absent && gaps.push({ path, label, docType: 'CHANGE' });
  need('event.event_id', '变更编号', !event.event_id);
  need('event.revision', '版本', !event.revision);
  need('event.approved_at', '批准日期', !event.approved_at);
  need('event.risk_level', '风险等级', !['HIGH', 'MEDIUM', 'LOW'].includes(event.risk_level));
  need('event.affected_process_steps', '受影响工序', event.affected_process_steps.length === 0);
  need('event.affected_characteristics', '受影响特性', event.affected_characteristics.length === 0);
  need(null, '受影响的工序和特性组合', event.affected_links.length === 0);
  need(null, '验证证据', event.validation_evidence.length === 0);
  return gaps;
}

// 特性对得上、只是没写工序，或者工序对得上、没写特性的，直接说缺的是哪一格。
function halfWritten(document, index, link) {
  const list = document.document_type === 'PFMEA' ? 'risks' : 'characteristics';
  const same = (a, b) => identity(a) !== '' && identity(a) === identity(b);
  for (const [blank, known, name] of [['process_step_id', 'characteristic_id', characteristicName(link.characteristic_id)], ['characteristic_id', 'process_step_id', stepName(link.process_step_id)]]) {
    const at = document.fields[list].findIndex((row) => !row[blank] && same(row[known], link[known]));
    if (at >= 0) return [{ path: `documents.${index}.fields.${list}.${at}.${blank}`, label: `${name}的${blank === 'process_step_id' ? '工序' : '特性'}`, docType: document.document_type, suggest: link[blank] }];
  }
  return [];
}

// 同一道工序里有一行特性叫法不同时，让用户来认是不是同一个特性。
function renames(document, index, link, links) {
  const list = document.document_type === 'PFMEA' ? 'risks' : 'characteristics';
  const taken = new Set(links.map((item) => pairKey(item.process_step_id, item.characteristic_id)));
  const rows = document.fields[list].flatMap((row, at) => {
    const other = identity(row.process_step_id) === identity(link.process_step_id) && row.characteristic_id && !taken.has(pairKey(row.process_step_id, row.characteristic_id));
    return other ? [{ path: `documents.${index}.fields.${list}.${at}.characteristic_id`, name: row.characteristic_id }] : [];
  });
  return rows.length ? { renames: rows, to: link.characteristic_id } : {};
}

function missingRisks(document, index, links) {
  return links.flatMap((link) => {
    const known = document.fields.risks.some((risk) => pairKey(risk.process_step_id, risk.characteristic_id) === pairKey(link.process_step_id, link.characteristic_id));
    if (known) return [];
    const half = halfWritten(document, index, link);
    if (half.length) return half;
    const found = renames(document, index, link, links);
    return found.renames ? [{ path: null, label: partOf(pairName(link), '风险行'), docType: 'PFMEA', ...found }] : [];
  });
}

function missingSpecs(document, index, links) {
  const items = document.fields.characteristics ?? [];
  const labels = { target: '目标值', minimum: '下限', maximum: '上限', unit: '单位' };
  return links.flatMap((link) => {
    const where = pairName(link);
    const at = items.findLastIndex(
      (item) => pairKey(item.process_step_id, item.characteristic_id) === pairKey(link.process_step_id, link.characteristic_id),
    );
    if (at < 0) {
      const half = halfWritten(document, index, link);
      return half.length ? half : [{ path: null, label: partOf(where, '规格行'), docType: document.document_type, ...renames(document, index, link, links) }];
    }
    return Object.entries(labels)
      .filter(([key]) => items[at].specification[key] === null)
      .map(([key, label]) => ({
        path: `documents.${index}.fields.characteristics.${at}.specification.${key}`,
        label: partOf(where, label),
        docType: document.document_type,
        ...(items[at].specification.written && { written: items[at].specification.written }),
      }));
  });
}

function missingFlags(document, index, links) {
  return links.flatMap((link) => (document.fields.risks ?? []).flatMap((risk, at) => {
    const same = pairKey(risk.process_step_id, risk.characteristic_id) === pairKey(link.process_step_id, link.characteristic_id);
    if (!same || risk.special_characteristic !== null) return [];
    return [{ path: `documents.${index}.fields.risks.${at}.special_characteristic`, label: `${pairName(link)}是不是特殊特性`, docType: 'PFMEA' }];
  }));
}

function missingInDocument(document, index, links) {
  const type = document.document_type;
  const gaps = [
    ['document_id', '文件编号'], ['revision', '版本'], ['status', '状态'], ['revision_date', '修订日期'],
  ].filter(([key]) => !document[key]).map(([key, label]) => ({ path: `documents.${index}.${key}`, label, docType: type }));
  if (document.fields.characteristics) gaps.push(...missingSpecs(document, index, links));
  if (type === 'PFMEA') gaps.push(...missingRisks(document, index, links), ...missingFlags(document, index, links));
  if (type === 'INSPECTION_RECORD') {
    for (const target of ['SOP', 'CONTROL_PLAN']) {
      if (!document.fields.references?.[target]) {
        gaps.push({ path: null, label: `引用的${DOC_LABELS[target]}版本`, docType: type });
      }
    }
  }
  return gaps;
}

export function findMissing(caseData) {
  const { event, documents } = caseData;
  const gaps = event.absent ? [missingDocument('CHANGE')] : missingEvent(event);
  for (const type of ['PROCESS_FLOW', 'PFMEA', 'CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD']) {
    const index = documents.findIndex((item) => item.document_type === type);
    if (index < 0) gaps.push(missingDocument(type));
    else gaps.push(...missingInDocument(documents[index], index, event.affected_links));
  }
  gaps.push(...missingRequirements(caseData));
  return gaps;
}

// 变更内容里的数分不清是哪一项时，列出来让用户选。
function missingRequirements(caseData) {
  const items = [['target', '目标值'], ['maximum', '上限'], ['minimum', '下限']];
  const links = caseData.event.affected_links;
  return requirementsOf(caseData).unclear.map(({ text, key: known, to }) => ({
    path: null, label: `“${text}”改的是哪一项`, docType: 'CHANGE', to,
    places: links.flatMap((link, index) => items.filter(([key]) => !known || key === known)
      .map(([key, name]) => ({ path: `event.affected_links.${index}.specification.${key}`, name: links.length > 1 ? `${name}，${pairName(link)}` : name }))),
  }));
}

// 豁免整份留在变更单上，每次拼装重新挂到对应的文件，换了变更单就不会留着旧的。
export function attachWaivers({ event, documents, ...rest }) {
  const waivers = event.waivers ?? [];
  const attached = documents.map(({ approved_waiver: old, ...document }) => {
    const own = waivers.filter((item) => item.document_id && item.document_id === document.document_id);
    const waiver = own.find((item) => waiverCovers({ ...document, approved_waiver: item }, event)) ?? own[0];
    return waiver ? { ...document, approved_waiver: waiver } : document;
  });
  return { ...rest, event, documents: attached };
}

// 检验记录引用的文件叫法各厂不同，编号和传上来的文件一样，就是那一份。
function matchReferences(documents) {
  const record = documents.find((document) => document.document_type === 'INSPECTION_RECORD');
  const references = record?.fields.references;
  if (!references) return;
  const owner = (reference) => documents.find((document) => document !== record && reference.document_id && identity(document.document_id) === identity(reference.document_id))?.document_type;
  record.fields.references = Object.fromEntries(Object.entries(references).map(([key, reference]) => {
    const type = DOC_LABELS[key] ? null : owner(reference);
    return [type && !references[type] ? type : key, reference];
  }));
}

// 留出空的要求值，用户选定是哪一项以后才有地方写。
function openRequirements(event) {
  event.no_requirement ??= false;
  for (const link of event.affected_links) link.specification ??= { target: null, minimum: null, maximum: null, unit: null };
}

// infer：变更单是豆包读的，没单列的受影响特性从变更内容里找。
export function assembleCase(parts, { caseId = null, stage = 'upload', infer = false } = {}) {
  const { event: written, waivers = [] } = parts.CHANGE ?? { event: { ...buildEvent({}), absent: true } };
  const { waivers: old, ...own } = written;
  const event = waivers.length ? { ...own, waivers } : own;
  const documents = Object.keys(TABLES).filter((type) => parts[type]?.document).map((type) => parts[type].document);
  matchReferences(documents);
  if (infer) fillScope(event, documents);
  const caseData = attachWaivers({ case_id: caseId ?? event.event_id ?? '未编号', stage_no: stage, event, documents });
  if (requirementsOf(caseData).unclear.length) openRequirements(event);
  return { case: caseData, missing: findMissing(caseData) };
}

export function partsOf({ event, documents }) {
  const parts = Object.fromEntries(documents.map((document) => [document.document_type, { document }]));
  if (!event.absent) parts.CHANGE = { event, waivers: event.waivers ?? [] };
  return parts;
}
