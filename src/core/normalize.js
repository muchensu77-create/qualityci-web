import { DOC_LABELS, ROLE_LABELS, DECISION_LABELS } from './constants.js';

export function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value).normalize('NFKC').trim().replace(/\s+/gu, ' ');
}

export function identity(value) {
  return cleanText(value).toLowerCase();
}

export function pairKey(step, characteristic) {
  return `${identity(step)}\n${identity(characteristic)}`;
}

export function textOrNull(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
}

export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = cleanText(value).replace(/^(\d{1,3})((?:,\d{3})+)(?=\.\d+$|$)/, (all, head, tail) => head + tail.replaceAll(',', ''));
  return /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text) ? Number(text) : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// “12-Mar-2026”“March 12, 2026”换成年月日的顺序。
function withoutMonthNames(text) {
  const month = (name) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const name = `(${MONTHS.join('|')})[a-z]*\\.?`;
  return text
    .replace(new RegExp(`^(\\d{1,2})[-\\s/.]*${name}[-\\s/.,]*(\\d{4}|\\d{2})$`, 'i'), (all, day, word, year) => `${year.length === 2 ? 20 : ''}${year}-${month(word)}-${day}`)
    .replace(new RegExp(`^${name}[-\\s/.]*(\\d{1,2})[-\\s/.,]+(\\d{4})$`, 'i'), (all, word, day, year) => `${year}-${month(word)}-${day}`);
}

export function toDate(value) {
  const text = withoutMonthNames(cleanText(value));
  const parts =
    text.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:[T ].*)?$/u) ||
    text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!parts) return null;
  const [year, month, day] = parts.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

export function toList(value) {
  const items = Array.isArray(value) ? value : String(value ?? '').split(/[;；、,，\n]/);
  return items.map((item) => textOrNull(item)).filter(Boolean);
}

const pick = (table, value) => (Object.hasOwn(table, identity(value)) ? table[identity(value)] : null);

function lookup(table, value) {
  return pick(table, value) ?? textOrNull(value);
}

// “退回，要求补方案”算退回，“同意（第 2 版）”算同意；“同意，但要补方案”带着条件，留原话由人定。
function lookupVerdict(table, value, positive) {
  const [first, ...more] = cleanText(value).replace(/[✓✔√]/gu, '').trim().split(/[,;(。]/);
  const head = pick(table, first);
  const onlyVersion = /^(?:针对|对)?\s*(?:第\s*)?[a-z]?\d*\s*版?\s*\)?$|^(?:补签|已签|签字)\)?$/i.test(more.join(''));
  return pick(table, value) ?? (head !== positive || onlyVersion ? head : null) ?? textOrNull(value);
}

function reverse(labels) {
  return Object.fromEntries(
    Object.entries(labels).flatMap(([code, label]) => [[identity(code), code], [identity(label), code]]),
  );
}

const DOC_TYPE_NAMES = reverse(DOC_LABELS);
const TITLES = [
  ['PFMEA', /fmea|失效模式|风险分析/i],
  ['CONTROL_PLAN', /(?:控制|管制)计划|QC\s*工程|control\s*plan/i],
  ['PROCESS_FLOW', /流程图|(?:过程|工艺)流程|process\s*flow/i],
  ['INSPECTION_RECORD', /(?:检验|检查|抽检|首检|巡检)(?:记录|报告|单|成绩)|inspection\s*(?:record|report)/i],
  ['SOP', /\bsop\b|作业(?:指导|标准|要领)?书|标准作业|操作(?:规程|指导书)|work\s*instruction|^wi$/i],
  ['CHANGE', /变更(?:单|通知|申请)|更改(?:单|通知|申请)|\bec[nor]\b|change\s*(?:request|order|notice)/i],
];

// 一行里提到几种文件时，写在最前面的那个才是它自己。
export function titleType(text) {
  const clean = cleanText(text).replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '');
  const found = TITLES.map(([type, pattern]) => [type, clean.search(pattern)]).filter(([, at]) => at >= 0);
  return found.sort((one, two) => one[1] - two[1])[0]?.[0] ?? null;
}

const ROLES = reverse(ROLE_LABELS);
const DECISIONS = { ...reverse(DECISION_LABELS), 同意: 'APPROVED', 通过: 'APPROVED', 不同意: 'REJECTED', 拒绝: 'REJECTED', 不批准: 'REJECTED', 未批准: 'REJECTED', 不予批准: 'REJECTED', 退回: 'REJECTED', rejected: 'REJECTED', ok: 'APPROVED', ng: 'REJECTED' };
const RISKS = { 高: 'HIGH', 中: 'MEDIUM', 低: 'LOW', 高风险: 'HIGH', 中风险: 'MEDIUM', 低风险: 'LOW', high: 'HIGH', medium: 'MEDIUM', low: 'LOW' };
const SCOPES = { 修订日期例外: 'REVISION_DATE_EXCEPTION', revision_date_exception: 'REVISION_DATE_EXCEPTION' };
const RESULTS = { 通过: 'PASS', 合格: 'PASS', pass: 'PASS', 不通过: 'FAIL', 不合格: 'FAIL', fail: 'FAIL' };
const FLAGS = {
  是: true, 有: true, yes: true, y: true, true: true, '1': true, '√': true, '✓': true, '★': true, '☆': true, '◆': true, '▲': true, sc: true, cc: true, 关键: true, 重要: true,
  否: false, 无: false, no: false, n: false, false: false, '0': false, '×': false, 一般: false,
};

export const toDocType = (value) => pick(DOC_TYPE_NAMES, value) ?? titleType(value);
export const toRole = (value) => lookup(ROLES, value);
export const toDecision = (value) => lookupVerdict(DECISIONS, value, 'APPROVED');
export const toRisk = (value) => lookup(RISKS, value);
const APPROVED = /已批准|批准发布|已发布|已签发|受控|现行有效|已生效|^(?:批准|生效|有效|现行)$|批准\s*:?\s*已签|approved|released|effective/i;
const NOT_YET = /未|没|待|不|非|中$|草稿|草案|作废|失效|废止|过期|\bnot\b|pending|draft|obsolete|superseded/i;
const REVIEWED = /^(?:已审核|审核通过|审核完成|已审批|审批通过)$/;

// 认得出批准或没批准的才算数；“已审核”对检验记录就是定稿，对别的文件还差一道批准，看不准的返回空，由人定。
export function toStatus(value, type) {
  const text = cleanText(value);
  if (NOT_YET.test(text)) return textOrNull(value);
  const settled = APPROVED.test(text) || /审批/.test(text) || (type === 'INSPECTION_RECORD' && REVIEWED.test(text));
  return settled ? 'APPROVED' : null;
}

// “A 版”“Rev.A”都只留版本号。
export function toRevision(value) {
  const text = cleanText(value).replace(/^(?:revision|rev\.?|version|ver\.?|版本|第)\s*/i, '').replace(/\s*版$/, '');
  return textOrNull(text);
}
export const toScope = (value) => lookup(SCOPES, value);
export const toResult = (value) => lookupVerdict(RESULTS, value, 'PASS');

export function toFlag(value) {
  if (typeof value === 'boolean') return value;
  return pick(FLAGS, value);
}

export function lineOf(locator) {
  const match = /row-(\d+)/.exec(locator ?? '');
  return match ? Number(match[1]) : null;
}

export function toLocator(line) {
  return Number.isInteger(line) && line > 0 ? `CSV#row-${line}` : null;
}

// “B 版”“Rev.B”“b”是同一个版本，“N·m”“N.m”“Nm”是同一个单位。
export function revisionKey(value) {
  return identity(value).replace(/^(?:revision|rev\.?|version|ver\.?|版本|第|v(?=\d))\s*/, '').replace(/\s*版$/, '');
}

export function unitKey(value) {
  return cleanText(value).replace(/[\s·⋅•.*-]/g, '');
}

export function spaced(text) {
  return text.replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2').replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2');
}
