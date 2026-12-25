import { DOC_LABELS } from './constants.js';
import { shortName } from './names.js';
import { cleanText, spaced } from './normalize.js';
import { needsRecheck, onlyRecord } from './recheck.js';
import { isNewer } from './revision.js';

const MAX_LENGTH = 20;
const COUNTED = ['颗', '粒', '个', '处', '点', '条'];
// 先看规格，再看日期、引用，最后看审批和证据。
const ORDER = [
  'status', 'maximum', 'minimum', 'target', 'unit', 'requirement', 'listed', 'revision_date', 'reference', 'step', 'steps', 'characteristics',
  'links', 'link', 'special', 'control_method', 'frequency', 'reaction_plan', 'approval', 'evidence', 'risk',
];

const kindOf = (row) => row.key.split(':')[0];
const isBroken = (cell) => cell.state === 'bad' || cell.state === 'missing';
const listed = (types) => types.map((type) => DOC_LABELS[type]).join('、');
const numeric = (text) => /^-?\d+(?:\.\d+)?$/.test(text);

// 同一行里别的文件写的值，一样的并在一起说。
function othersIn(row, docType, unitOf = () => '') {
  const groups = new Map();
  for (const [type, cell] of Object.entries(row.cells)) {
    if (type === docType || cell.state === 'na' || !cell.text) continue;
    groups.set(cell.text, [...(groups.get(cell.text) ?? []), type]);
  }
  return [...groups].map(([text, types]) => `${listed(types)}${types.includes('CHANGE') ? (types.length > 1 ? '都写着' : '要求') : '是'} ${text}${unitOf(types[0])}`).join('，');
}

// 定得出该是多少的：变更单写明了，或者别的文件都写同一个值。
function expectedIn(row) {
  if (row.cells.CHANGE.text) return row.cells.CHANGE.text;
  const agreed = new Set(Object.values(row.cells).filter((cell) => cell.state === 'ok' && cell.text).map((cell) => cell.text));
  return agreed.size === 1 ? [...agreed][0] : null;
}

function specBreak({ row, docType, cell, rows }) {
  const doc = DOC_LABELS[docType];
  const pair = row.key.slice(row.key.indexOf(':') + 1);
  const units = rows.find((item) => item.key === `unit:${pair}`);
  const unitOf = (type) => {
    const unit = units?.cells[type].text || units?.cells[docType].text;
    return row.label === '单位' || !unit ? '' : ` ${unit}`;
  };
  // 整项都没有的，只说没有这一项，不再逐格说没写。
  if (!cell.text && rows.some((item) => item.key === `listed:${pair}` && isBroken(item.cells[docType]))) return null;
  const others = othersIn(row, docType, unitOf);
  const expected = expectedIn(row);
  if (!cell.text) return { text: `${doc}没写${row.label}`, others, expected };
  if (cell.state === 'missing' && row.label !== '单位') {
    if (!numeric(cell.text)) return { text: `${doc}的${row.label}不是数字`, others, expected };
    const own = ['target', 'minimum', 'maximum', 'unit'].map((key) => rows.find((item) => item.key === `${key}:${pair}`)?.cells[docType].text ?? '');
    const [target, minimum, maximum] = own;
    if (!own.every(Boolean) || ![target, minimum, maximum].every(numeric)) return null;
    const low = Number(minimum) > Number(target);
    const wrong = { 目标值: low ? '目标值比下限还低' : '目标值比上限还高', 下限: low && '下限比目标值还高', 上限: !low && '上限比目标值还低' }[row.label];
    return wrong ? { text: `${doc}的${wrong}`, others, expected, once: `${docType} ${pair}` } : null;
  }
  if (cell.state === 'missing') return null;
  const unit = units?.cells[docType].text ?? '';
  const loose = row.label === '上限' && COUNTED.includes(unit) && numeric(cell.text) && expected !== null && Number(cell.text) > Number(expected);
  const said = loose ? `${doc}还允许 ${cell.text} ${unit}${shortName(pair.split('\n')[1])}` : `${doc}的${row.label}是 ${cell.text}${unitOf(docType)}`;
  return { text: said, short: `${doc}的${row.label}对不上`, others, expected };
}

function dateBreak({ row, docType, cell }) {
  const doc = DOC_LABELS[docType];
  if (docType === 'CHANGE') return { text: cell.text ? '变更单的批准日期认不出' : '变更单没写批准日期' };
  if (cell.state === 'missing') return { text: cell.text ? `${doc}的修订日期认不出` : `${doc}没写修订日期` };
  return { text: `${doc}是变更批准前修订的`, others: `变更单 ${row.cells.CHANGE.text} 批准` };
}

function referenceBreak({ row, docType, cell }) {
  const type = row.key.split(':')[1];
  if (docType !== 'INSPECTION_RECORD') return null;
  if (!DOC_LABELS[type]) return { text: '检验记录多引用了别的文件' };
  if (!cell.text) return { text: `检验记录没写引用哪版${DOC_LABELS[type]}` };
  if (cell.text === '没写') return { text: `检验记录没写${DOC_LABELS[type]}的版本` };
  const current = row.cells[type].text;
  // 编号都不是同一份时，格子里写的是编号加版本。
  if (/\s/.test(cell.text)) return { text: `检验记录引用的不是这份${DOC_LABELS[type]}` };
  // 记录引的比现行的新，多半是那份文件没换版，哪边对要人来查，所以不写应该是多少。
  if (isNewer(cell.text, current)) return { text: `检验记录引用的${DOC_LABELS[type]} ${cell.text} 版还没发`, others: `现行的还是 ${current} 版` };
  return { text: `检验记录引用的${DOC_LABELS[type]}版本不对`, others: current === '没写' ? `${DOC_LABELS[type]}没写版本` : `现行的是 ${current} 版`, expected: current === '没写' ? null : current };
}

const CONTROLS = { control_method: '控制方法', frequency: '频次', reaction_plan: '反应计划' };

function listedBreak({ docType, cell }) {
  const doc = DOC_LABELS[docType];
  if (cell.text.startsWith('写成')) return { text: `${doc}把工序或特性写岔了`, expected: '有' };
  return { text: { PFMEA: `${doc}没写这一项的风险`, CONTROL_PLAN: `${doc}没管这一项` }[docType] ?? `${doc}里没有这一项`, expected: '有' };
}

function approvalBreak({ row, cell }) {
  if (cell.text === '没有批准') return { text: `${row.label}还没批准` };
  if (cell.text === '没写决定') return { text: `${row.label}没写同不同意` };
  if (cell.text === '没写批的哪一版') return { text: `${row.label}没写批的哪一版` };
  return { text: cell.text.startsWith('批的是') ? `${row.label}批的不是这一版变更` : `${row.label}没有同意这次变更` };
}

function evidenceBreak({ cell }) {
  if (!cell.text) return { text: '变更还没有验证证据' };
  if (cell.text === '没写结果') return { text: '变更验证没写结果' };
  return { text: cell.text.startsWith('通过') ? '验证报告没写在哪一页' : '变更验证没通过' };
}

const SAY = {
  status: ({ docType, cell, unread }) => ({ text: `${DOC_LABELS[docType]}${unread ? '看不出批没批准' : cell.text ? '还没批准' : '没写批没批准'}`, value: cell.text }),
  maximum: specBreak, minimum: specBreak, target: specBreak, unit: specBreak,
  requirement: () => ({ text: '变更单没说清改的是哪一项' }),
  listed: listedBreak, revision_date: dateBreak, reference: referenceBreak,
  step: ({ docType, row }) => ({ text: `${DOC_LABELS[docType]}漏了受影响的工序`, others: othersIn({ cells: { ...row.cells, CHANGE: { state: 'na' } } }, docType).replace('是 有', '里有'), expected: '有' }),
  steps: () => ({ text: '变更单没写受影响的工序' }),
  characteristics: () => ({ text: '变更单没写受影响的特性' }),
  links: () => ({ text: '变更单没写特性在哪道工序' }), link: () => ({ text: '变更单没写特性在哪道工序' }),
  special: ({ cell }) => ({ text: cell.text ? '风险分析的特殊特性认不出' : '风险分析没写是不是特殊特性' }),
  control_method: controlBreak, frequency: controlBreak, reaction_plan: controlBreak,
  approval: approvalBreak, evidence: evidenceBreak,
  risk: ({ cell }) => ({ text: cell.text ? '变更单的风险等级认不出' : '变更单没写风险等级' }),
};

function controlBreak({ row }) {
  return { text: `控制计划没写${CONTROLS[kindOf(row)]}` };
}

// 整份没有的文件，只说一句，不逐格列。
function absentTypes({ matrix, change }) {
  const versions = matrix.rows.find((row) => row.key === 'revision');
  const types = matrix.columns.filter((type) => type !== 'CHANGE' && !versions.cells[type].text);
  return change.id || change.revision || change.approvedAt ? types : ['CHANGE', ...types];
}

// 两位都同意、文件也改好了，只等新的检验记录。
export const awaitsRecord = (check) => check.gate !== 'CLEAR' && needsRecheck(check.repair?.changes) && onlyRecord(describeBreaks(check));

// 现在能不能放行，差在哪几处。
export function describeStatus(check) {
  if (check.gate === 'CLEAR') return `7 条都对得上，放行由负责人定。${(check.cautions ?? []).map((item) => item.text).join('')}`;
  const places = describeBreaks(check).slice(0, 6).map((item) => `${item.text}${item.line ? `（${DOC_LABELS[item.docType]}第 ${item.line} 行）` : ''}`).join('；');
  return spaced(`还不能放行，7 条里 ${check.rules.filter((item) => item.status !== 'PASS').length} 条没过：${places}。`);
}

// 每处断口的一句大白话，最该先看的排最前；value 是它写的，expected 是别的文件写的，定不出以谁为准时为空。
export function describeBreaks(check) {
  const { rows } = check.matrix;
  const absent = absentTypes(check);
  const status = rows.find((row) => row.key === 'status');
  const unsettled = new Set(Object.entries(status?.cells ?? {}).filter(([, cell]) => cell.state === 'missing').map(([type]) => type));
  const found = absent.map((docType) => ({ row: 'revision', docType, line: null, value: null, expected: null, text: `还没有${DOC_LABELS[docType]}`, others: '', rank: -1 }));
  const told = new Set();
  for (const row of rows) {
    const kind = kindOf(row);
    for (const [docType, cell] of Object.entries(row.cells)) {
      if (!isBroken(cell) || absent.includes(docType) || (unsettled.has(docType) && kind !== 'status')) continue;
      const unread = kind === 'status' && check.rules.some((item) => item.summary.includes(`${DOC_LABELS[docType]}的状态写的是`));
      const said = SAY[kind]?.({ row, docType, cell, rows, unread });
      if (!said || told.has(said.once)) continue;
      if (said.once) told.add(said.once);
      const text = spaced(cleanText(said.text));
      found.push({
        row: row.key, docType, line: cell.line, value: cell.text || null, expected: said.expected ?? null,
        text: text.length > MAX_LENGTH ? spaced(said.short ?? text) : text, others: spaced(said.others ?? ''),
        rank: ORDER.indexOf(kind) + (cell.state === 'bad' ? 0 : 0.5),
      });
    }
  }
  return found.sort((a, b) => a.rank - b.rank).map(({ rank, ...item }) => item);
}
