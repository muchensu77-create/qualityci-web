import { DOC_LABELS, DOC_TYPES } from './constants.js';
import { replaceCell, toCsvLine } from './csv.js';
import { getPath, setPath } from './fields.js';
import { replaceInline } from './inline.js';
import { spaced, unitKey } from './normalize.js';
import { isNewer } from './revision.js';
import { buildMatrix } from './matrix.js';
import { partOf } from './names.js';

const M001_PLAN = {
  id: 'RES-SYN-001',
  changes: [
    { docType: 'SOP', label: '版本', path: 'revision', line: 3, column: 2, from: 'A', to: 'B' },
    { docType: 'SOP', label: '修订日期', path: 'revision_date', line: 5, column: 2, from: '2024-01-10', to: '2024-02-05' },
    { docType: 'SOP', label: '上限', path: 'fields.characteristics.0.specification.maximum', line: 8, column: 5, from: 1, to: 0 },
  ],
};

const findDocument = (caseData, type) => caseData.documents.find((doc) => doc.document_type === type);

// 变更批准以后、旧文件换版以前做的零件，要隔离复检。
export function holdPeriod(event, changes) {
  const revised = changes.filter((item) => item.path === 'revision_date' && ['SOP', 'CONTROL_PLAN'].includes(item.docType));
  const to = revised.map((item) => item.to).sort().at(-1);
  if (!to || !event.approved_at || to <= event.approved_at) return null;
  return { from: event.approved_at, to, documents: revised.map((item) => item.docType) };
}

// 一共改几份文件、几处，页面上写给签字的人看。
export const totalOf = (changes) => ({ files: new Set(changes.map((item) => item.docType)).size, places: changes.length });

function presetFor(caseData) {
  if (caseData.case_id !== 'M001' || caseData.stage_no !== 'before') return null;
  const fits = M001_PLAN.changes.every(({ docType, path, from }) => {
    const doc = findDocument(caseData, docType);
    return doc && getPath(doc, path) === from;
  });
  if (!fits) return null;
  const changes = M001_PLAN.changes.map((change) => ({ ...change, doc: findDocument(caseData, change.docType).document_id }));
  return { id: M001_PLAN.id, kind: 'preset', changes, total: totalOf(changes), hold: holdPeriod(caseData.event, changes) };
}

export function specOptions(row) {
  const isUnit = row.key.startsWith('unit');
  const options = new Map();
  for (const [type, { text, raw = text, state }] of Object.entries(row.cells)) {
    if (state === 'na' || state === 'missing') continue;
    const key = isUnit ? unitKey(text) : text;
    const option = options.get(key) ?? { value: raw, text, docs: [] };
    option.docs.push(DOC_LABELS[type]);
    options.set(key, option);
  }
  return [...options.values()];
}

function specAction({ row, text }) {
  if (!text) return `补上${partOf(row.group, row.label)}`;
  return Number.isNaN(Number(text)) ? `${row.label}写成数字` : `${row.label} ${text} 和目标值、上下限对不起来，改其中一个`;
}

const ACTIONS = {
  revision_date: ({ name, type, row, state }) => {
    if (type === 'CHANGE') return '写明批准日期';
    return state === 'missing' ? `写明${name}的修订日期` : `重新修订，日期不早于 ${row.cells.CHANGE.text}`;
  },
  steps: () => '写明受影响工序',
  requirement: ({ text }) => `写明“${text}”改的是哪个特性的哪一项`,
  step: ({ row }) => `工序清单补上${row.label}`,
  characteristics: () => '写明受影响特性',
  links: () => '写明受影响的工序和特性组合',
  link: ({ row }) => `写明${row.label}`,
  listed: ({ type, row }) => `补上${partOf(row.group, { PFMEA: '风险行', CONTROL_PLAN: '控制项' }[type] ?? '规格行')}`,
  special: ({ row, text, line }) => (line ? `写明${row.group}是不是特殊特性${text ? '，写“是”或“否”' : ''}` : `补上${partOf(row.group, '风险行')}`),
  target: specAction,
  minimum: specAction,
  maximum: specAction,
  unit: specAction,
  control_method: () => '补上控制方法',
  frequency: () => '补上检验频次',
  reaction_plan: () => '补上反应计划',
  evidence: ({ state }) => (state === 'missing' ? '补上验证证据' : '整改后重新验证，写清结果和报告位置'),
  risk: () => '写明风险等级：高、中或低',
  approval: ({ row }) => `请${row.label}对现行版本重新审批`,
};

function referenceAction({ row, type, state, outdated }) {
  if (type !== 'INSPECTION_RECORD') return null;
  if (row.label === '多出的引用') return '删掉这条引用';
  const [target, { text }] = Object.entries(row.cells).find(([key, cell]) => key !== type && cell.state !== 'na');
  if (state === 'missing') return `写明引用的${DOC_LABELS[target]}版本`;
  const name = DOC_LABELS[target];
  if (text === '没写') return `先补上${name}的版本，再核对引用`;
  if (outdated.has(target) && isNewer(row.cells[type].text, text)) return `${name}换成 ${row.cells[type].text} 版以后就对得上，记录不用改`;
  if (outdated.has(target)) return `${name}换版以后，按新版重新检验，出新的检验记录`;
  if (isNewer(row.cells[type].text, text)) return `先查清是${name}没换版，还是检验记录填错了`;
  return `按现行的 ${text} 版重新检验，出新的检验记录`;
}

function adviceFor(row, outdated) {
  const kind = row.key.split(':')[0];
  if (row.rules.includes('R002') && row.status === 'bad' && kind !== 'listed') {
    const cells = Object.entries(row.cells).filter(([, cell]) => cell.state !== 'na');
    const wanted = row.cells.CHANGE?.text;
    if (wanted) {
      return cells.filter(([, cell]) => cell.state === 'bad').map(([docType, cell]) => ({
        key: row.key, rule: 'R002', docType, line: cell.line, field: row.label, current: cell.text,
        action: spaced(docType === 'INSPECTION_RECORD' ? `按变更单写的${row.label} ${wanted} 重新检验，出新的检验记录` : `${partOf(row.group, row.label)}改成 ${wanted}，变更单写明了`),
      }));
    }
    return [{
      key: row.key, rule: 'R002', docType: null, line: null, field: row.label, action: spaced(`${partOf(row.group, row.label)}以哪个为准`),
      options: specOptions(row), where: cells.map(([docType, cell]) => ({ docType, line: cell.line, text: cell.text })),
    }];
  }
  return Object.entries(row.cells).flatMap(([type, cell]) => {
    if (cell.state !== 'bad' && cell.state !== 'missing') return [];
    const context = { row, type, state: cell.state, text: cell.text, line: cell.line, name: DOC_LABELS[type], outdated };
    const action = kind === 'reference' ? referenceAction(context) : ACTIONS[kind]?.(context);
    if (!action) return [];
    return [{ key: row.key, rule: row.rules[0] ?? null, docType: type, line: cell.line, field: row.label, current: cell.text, action: spaced(action) }];
  });
}

// 内容或日期要改的文件都得换版，引用它的地方要等新版本号。
function documentsToRevise(rows) {
  const content = rows.filter((row) => !row.key.startsWith('reference'));
  return new Set(DOC_TYPES.filter((type) => content.some((row) => row.cells[type].state === 'bad')));
}

// 整份没有或还没批准的文件，先解决文件本身，不逐项列缺什么。
function wholeDocumentAdvice(caseData) {
  return DOC_TYPES.flatMap((type) => {
    const doc = type === 'CHANGE' ? !caseData.event.absent : findDocument(caseData, type);
    if (doc && (type === 'CHANGE' || doc.status === 'APPROVED')) return [];
    const unsure = doc && doc.unread?.status;
    const action = unsure || (doc && !doc.status) ? `确认${DOC_LABELS[type]}批准了没有` : doc ? `换成已批准的${DOC_LABELS[type]}` : `补上${DOC_LABELS[type]}`;
    return [{ key: type, rule: null, docType: type, line: null, field: '', current: '', action: spaced(action) }];
  });
}

export const proposeResolution = (caseData, rules, matrix = buildMatrix(caseData)) => adviseOn(caseData, rules, matrix);

// 对照台已经排好时直接用这个，扣子里几段代码分开放，这一段就不用再带上排对照台的代码。
export function adviseOn(caseData, rules, matrix) {
  if (rules.every((item) => item.status === 'PASS')) return null;
  const preset = presetFor(caseData);
  if (preset) return preset;
  const whole = wholeDocumentAdvice(caseData);
  const settled = new Set(whole.map((item) => item.docType));
  const outdated = documentsToRevise(matrix.rows);
  // 整项都没有的，只说补上这一行，不再逐格说补什么。
  const absent = ({ key, docType, current }) => !current && !key.startsWith('listed') && matrix.rows.some((row) => row.key === `listed:${key.slice(key.indexOf(':') + 1)}` && ['bad', 'missing'].includes(row.cells[docType]?.state));
  const items = [...whole, ...matrix.rows.flatMap((row) => adviceFor(row, outdated)).filter((item) => !settled.has(item.docType) && !absent(item))];
  const seen = new Set();
  const unique = items.filter(({ docType, action }) => {
    const key = `${docType} ${action}`;
    return !seen.has(key) && seen.add(key);
  });
  unique.sort((a, b) => DOC_TYPES.indexOf(a.docType) - DOC_TYPES.indexOf(b.docType));
  return { id: null, kind: 'advice', items: unique };
}

function addToLine(line, text) {
  if (line.includes('\t')) return `${line}\t${text}`;
  return line.includes(',') ? `${line},${toCsvLine([text])}` : `${line}，${text}`;
}

// edits 是核对前手工改过的字段，案例里已经是新值，这里补写进原文。
export function applyResolution(caseData, sources, { changes }, edits = []) {
  const nextCase = structuredClone(caseData);
  const nextSources = structuredClone(sources);
  for (const { docType, path, to } of changes) setPath(findDocument(nextCase, docType), path, to);
  // 同一句里要改几处时从后往前改，前面的位置才不会挪动。
  const ordered = [...edits.filter((item) => item.column || item.inline), ...changes].sort((a, b) => (b.inline?.start ?? 0) - (a.inline?.start ?? 0));
  for (const change of ordered) {
    const lines = nextSources[change.docType]?.lines;
    if (!lines) continue;
    if (change.inline) lines[change.line - 1] = replaceInline(lines[change.line - 1], change.inline, change.to);
    else if (change.append) lines[change.line - 1] = addToLine(lines[change.line - 1], `${change.append}：${change.to}`);
    else if (change.column) replaceCell(lines, change, change.to);
  }
  nextCase.stage_no = 'after';
  return { case: nextCase, sources: nextSources };
}
