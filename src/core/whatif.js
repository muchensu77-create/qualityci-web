import { evaluateCase } from './check.js';
import { DOC_ABBR, DOC_LABELS } from './constants.js';
import { withoutRepeats } from './describe.js';
import { listFields, readValue, setPath, showValue } from './fields.js';
import { cleanText, spaced } from './normalize.js';
import { unitName } from './names.js';
import { needsRecheck } from './recheck.js';
import { applyResolution } from './resolve.js';
import { isNewer } from './revision.js';
import { affectedPairs } from './rules.js';

const NAMES = [...Object.entries(DOC_LABELS), ...Object.entries(DOC_ABBR), ['PROCESS_FLOW', '流程图'], ['SOP', '指导书']].map(([type, label]) => [label, type]);
const NUMBER = '\\d+(?:\\.\\d+)?';
const DATE = /\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}/;
const INTO = '到|至|为|成|是|改|换|升|降|减|增|调|设|写|:|=';
const CLEARED = /删|去掉|清空|空着|没写|不写|没有/;
// 同一个字段的几种叫法。
const SAID = [[/归零|清零/g, '为 0'], [/零/g, '0'], [/最大值?|最高值?|最多|允许/g, '上限'], [/最小值?|最低值?/g, '下限'], [/(?:目标|标准)值?/g, '目标值'], [/频率/g, '频次']];
const TAIL = /(?:(?:以|之)?后)?(?:还有|还剩|还差|还会|还能|能不能|能过|能放|会怎|会如何|怎么样|是不是|行不行|可以吗|行吗|的话|然后).*$/u;
// 问的是“改了会怎样”。
const HYPOTHESIS = /如果|要是|假如|假设|有(?:没有)?问题吗?|够不够|行了吗|一致了|会怎|会如何|怎么样|过不了|过不去|能过|能放行|放得了|还有哪|还剩|还差|还会|行不行|行吗|可以吗|然后呢/;
const ASKS_WHY = /为什么|为啥|凭什么|怎么会|原因|谁|什么意思|怎么改|改成什么|改成多少|什么时候|哪天|第几|几版|几处|几份文件|多久/;
// 说了要动某一处，值却没说清。
const SETS = /(?:改|换|降|升|减|增|调|设|提|推|挪|压|填|推迟|提前|延|放宽|收紧|加|定|变|写)\S{0,2}(?:到|至|为|成)(?!什么|多少|第?几|哪)/;
// 说了要做什么，没说到具体哪一格。
const INTENDS = /补(?:个|一|上|张|份|条|齐)|重做|重新(?:检验|出|做)|都按|升版|换版|只(?:改|动|换)/;
const ONLY = /只(?:改|动|换)/;
const KEEPS = /(?:不|别)(?:动|改|换|碰)/;
const ASKS_PASS = /能过|能放行|过得了|过不了|过不去|没过|全过|还有哪|还剩|还差|够不够|够了?[吗吧]|就够|行不行|行[吗吧]|可以吗|就行/;
// 说的是文件现在怎么写，不是要改成什么。
const AS_WRITTEN = /现行|现在(?:是|写)|目前/;
// 要动文件的意思。
const MEANS_CHANGE = /改|换|补|重做|重新|升|降|调|撤|删|去掉|推迟|提前|[不别]动/;
const WHOLE_PLAN = /方案|[按照]\S{0,4}建议|(?:都|全部?)改(?!成|为|到)|改(?:完|好)/;
const EXCEPT = /除了(.+?)[,、]?(?:别的|其他|其它|其余|剩下)[^,;。?]*?[不别](?:改|动|换)/;
const MOVES = /改|换|降|升|减|调|设|放宽|收紧|推迟|提前|挪/;
const UNTOUCHED = /(?:没|不|未)\s*(?:换|改|动|升)/;
const REFUSES = /(?:(?<!分)别|不要|不用)\s*(?:改|换|降|升|调|设)/;
// 案例号、单号、日期、版次和“几份几条”里的数，不是要改成的值。
const ASIDE = /[A-Za-z]+\d*(?:-[A-Za-z0-9]+)+|\b[A-Za-z]\d{2,}\b|\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?|第\s*\d+\s*版|\d+\s*(?:份|条|位|次|组|万|辆|个文件)/g;
const FOLLOWS = /(?<!没|没有)(?:跟着|跟上|同步)|一起(?:改|换)/;

export function mentionedType(text) {
  const upper = text.toUpperCase();
  return NAMES.filter(([label]) => upper.includes(label.toUpperCase())).sort((a, b) => b[0].length - a[0].length)[0]?.[1] ?? null;
}

// “检验记录引用的 SOP 版本”说的是检验记录，不是 SOP。一句话可以同时说两份文件。
function ownersOf(text) {
  if (/引用/.test(text)) return ['INSPECTION_RECORD'];
  const upper = text.toUpperCase();
  const said = [...new Set(NAMES.filter(([label]) => upper.includes(label.toUpperCase())).map(([, type]) => type))];
  if (said.length) return said;
  if (/频次|控制方法|反应计划/.test(text)) return ['CONTROL_PLAN'];
  return /风险等级|批准日期|ECO(?![-\w])/i.test(text) ? ['CHANGE'] : [];
}

const isVersion = (text) => /版(?!式)|升级|\brev/i.test(text);

// 这句话提到了哪几个字段；先认长的，“特殊特性”不会再认成“特性”。
function namedFields(caseData, type, text) {
  const own = listFields(caseData).filter((field) => field.docType === type);
  if (/引用/.test(text)) {
    const target = mentionedType(text.slice(text.indexOf('引用'))) ?? 'SOP';
    return own.filter((field) => field.path.endsWith(`references.${target}.revision`));
  }
  const [pair] = affectedPairs(caseData.event);
  const at = own.findLastIndex((field) => field.path.endsWith('.characteristic_id') && field.value === pair?.characteristic_id);
  let rest = text;
  return [...new Set(own.map((field) => field.label))].sort((a, b) => b.length - a.length).flatMap((label) => {
    const said = rest.includes(label) || (label === '版本' && isVersion(rest)) || (/^(?:修订|批准)日期$/.test(label) && (/日期/.test(rest) || (DATE.test(rest) && rest.includes(label.slice(0, 2)))));
    if (!said) return [];
    rest = rest.replaceAll(label, '，');
    const same = own.filter((field) => field.label === label);
    return [same.find((field) => at >= 0 && field.group && field.group === own[at].group) ?? same[0]];
  });
}

const lastMatch = (text, pattern) => [...text.matchAll(new RegExp(pattern, 'gi'))].at(-1)?.[1] ?? null;

function valueSaid(field, text) {
  if (field.kind === 'number') return lastMatch(text, `(?:${INTO}|${field.label})\\s*(?:了\\s*)?(${NUMBER})`);
  if (field.kind === 'date') return DATE.exec(text)?.[0] ?? null;
  if (field.label === '版本') {
    const revision = '[a-z]{1,2}\\d*|\\d+(?:\\.\\d+)?';
    return lastMatch(text, `(?:第\\s*)?(?<![a-z0-9-])(${revision})\\s*版(?!本)`) ?? lastMatch(text, `(?:版本?|${INTO})\\s*(${revision})(?![a-z0-9-])`);
  }
  return /(?:改成|改为|换成|写成|设成|设为|定为|变成|变为|调成|调到|到|至|为|成|是)\s*(.+)$/.exec(text)?.[1].replace(/[呢吗了]+$/u, '').trim() || null;
}

function readField(field, text) {
  const said = valueSaid(field, text);
  const { value, error } = said === null ? { value: null } : readValue(field.kind, said);
  return { value, known: value !== null && !error };
}

// “1 颗改 0 颗”“改成 0 颗”没说是哪一格：单位对得上，又只有一格写着旧值、或只有一格不是新值，就是那一格。
function byUnit(caseData, type, text) {
  const all = namedFields(caseData, type, '目标值 下限 上限 单位');
  const unit = unitName(all.find((field) => field.label === '单位')?.value);
  if (!unit || !text.includes(unit)) return [];
  const pattern = new RegExp(`(?:(${NUMBER})[^\\d,]{0,6})?(?:改|换|降|减|升|增|加|提|变|调|压|放宽|收紧|→)(?:少|高|低|大|小)?(?:成|为|到|至)?\\s*(${NUMBER})`);
  const [, from, to] = pattern.exec(text) ?? [];
  if (to === undefined) return [];
  const fits = all.filter((field) => field.kind === 'number' && (from === undefined ? field.value !== Number(to) : field.value === Number(from)));
  return fits.length === 1 ? [{ field: fits[0], value: Number(to), known: true }] : [];
}

// 读出这半句要把哪几个字段改成什么。一个值对着几个字段时，每个都改。
function readPart(caseData, type, part) {
  const named = NAMES.reduce((text, [label]) => (/引用/.test(part) ? text : text.replaceAll(new RegExp(label, 'gi'), ' ')), part);
  const text = SAID.reduce((all, [pattern, label]) => all.replace(pattern, label), named)
    .replace(/第\s*\d+\s*行|R00\d|\d+\s*条/g, ' ').replace(TAIL, '');
  const fields = type ? namedFields(caseData, type, text) : [];
  if (type && !fields.length) return { text, read: byUnit(caseData, type, text) };
  const read = fields.map((field) => {
    const from = text.indexOf(field.label);
    const after = from < 0 ? text : text.slice(from);
    const next = fields.map((other) => after.indexOf(other.label, 1)).filter((index) => index > 0);
    const own = after.slice(0, next.length ? Math.min(...next) : undefined);
    if (CLEARED.test(own) && field.kind !== 'list') return { field, value: null, known: true };
    const alone = readField(field, own);
    if (alone.known) return { field, ...alone };
    const shared = fields.length > 1 && (text.match(new RegExp(NUMBER, 'g')) ?? []).length > 1 ? null : text;
    return { field, ...(shared ? readField(field, text) : { value: null, known: false }) };
  });
  return { text, read };
}

// “上下限改成 39 到 45”拆成下限 39、上限 45。
function splitLimits(text) {
  const pair = new RegExp(`(?:上下限|范围|区间)([^\\d,;。]{0,8})(${NUMBER})[^\\d,;。、]{0,4}[到至~和、,/-]\\s*(${NUMBER})`, 'g');
  return text.replace(pair, (all, verb, low, high) => `下限${verb || '为'}${low},上限${verb || '为'}${high}`).replaceAll('上下限', '上限和下限');
}

// 认“SOP 上限降到 0，版本升到 B”这种问法，一次可以改几样，按改后的值重新判一遍。认不出的记在 missed 里，不猜。
export function askWhatIf(caseData, question) {
  const trial = structuredClone(caseData);
  const edits = [];
  const tried = [];
  const missed = [];
  const same = [];
  let types = [];
  let refused = [];
  for (const part of splitLimits(cleanText(question)).split(/[,、;。?!]|并且|同时|以及|再把/).map((item) => item.trim()).filter(Boolean)) {
    if (AS_WRITTEN.test(part)) continue;
    const owners = ownersOf(part);
    if (owners.length) types = owners;
    const parts = types.map((type) => ({ type, ...readPart(caseData, type, part) }));
    const { text } = parts[0] ?? readPart(caseData, null, part);
    let read = parts.flatMap(({ type, read: found }) => found.map((item) => ({ ...item, type })));
    if (REFUSES.test(part)) {
      refused = read;
      continue;
    }
    // “别改成 0，改成 2”：后半句没说字段，接着前半句那一格。
    if (!read.length && refused.length) {
      read = refused.map((item) => ({ ...item, ...readField(item.field, text) }));
    }
    refused = [];
    const vague = read.length ? read.some((item) => !item.known) || (parts.length > 1 && parts.some((item) => !item.read.length)) : SETS.test(text) || FOLLOWS.test(text) || INTENDS.test(part) || (MOVES.test(text) && /\d/.test(text.replace(ASIDE, '')));
    if (vague && (!UNTOUCHED.test(part) || ONLY.test(part))) missed.push(part);
    for (const { field, value, type } of read.filter((item) => item.known)) {
      const label = /引用/.test(part) ? `${field.group.replace('引用', '引用的')}${field.label}` : field.label;
      const shown = (item) => (field.label === '单位' ? unitName(item) : showValue(field.kind, item)) || '空';
      if (JSON.stringify(value) === JSON.stringify(field.value)) same.push({ docType: type, label, value: shown(value) });
      else {
        setPath(trial, field.path, value);
        tried.push({ path: field.path, value });
        edits.push({ docType: type, label, from: shown(field.value), to: shown(value) });
      }
    }
  }
  const supposes = HYPOTHESIS.test(question);
  if (ASKS_WHY.test(question) && !(supposes && edits.length)) return null;
  if (!edits.length && !missed.some((part) => supposes || SETS.test(part))) return null;
  return { edits, tried, same, missed, check: evaluateCase({ ...trial, stage_no: 'trial' }) };
}

const summarize = (check) => {
  const failed = check.rules.filter((item) => item.status !== 'PASS');
  const cautions = check.cautions.map((item) => item.text).join('');
  if (!failed.length) return `7 条都对得上。${cautions}`;
  return `还有 ${failed.map((item) => item.rule).join('、')} 没过：${withoutRepeats(failed.map((item) => item.summary)).join('')}${cautions}`;
};

// 既说要动文件，又问过不过：结论只能由代码给。
export const triesChange = (question) => MEANS_CHANGE.test(question) && ASKS_PASS.test(question) && !ASKS_WHY.test(question);
export const asksPlan = (question) => WHOLE_PLAN.test(question) && !ASKS_WHY.test(question) && (HYPOTHESIS.test(question) || ASKS_PASS.test(question));
export const describePlan = (check, total, changes) => spaced(`按方案改完 ${total.files} 份文件、${total.places} 处${needsRecheck(changes) ? '，检验记录也按新规格重新检验、另出一份以后' : ''}，${summarize(check)}`);
export const refuse = (question, check) => describeWhatIf({ edits: [], same: [], missed: [question], check });

// 程序挡回去的回答。
export const REFUSAL = /^没认出“|(?:^|\n)没有重算：/;

// “只改作业指导书，不动检验记录”：从方案里挑出说到的那几处。
function pickChanges(question, changes) {
  const text = cleanText(question);
  if (ASKS_WHY.test(text) || !ASKS_PASS.test(text)) return null;
  const except = EXCEPT.exec(text);
  const only = ONLY.exec(text);
  const clause = (from) => text.slice(from).split(/[,;。?]/)[0];
  // “作业指导书改完能过吗”说的也是只改这一份。
  const finished = !only && /改(?:完|好)/.test(text) && !/方案|建议|都改|全改/.test(text) && ownersOf(text).length;
  if (except || only || finished) {
    const named = except ? except[1] : finished ? text : clause(only.index).split(KEEPS)[0];
    const types = ownersOf(named);
    const labels = ['版本', '日期', '目标值', '上限', '下限', '单位'].filter((label) => named.includes(label));
    if (!types.length) return null;
    return { types, only: true, picked: changes.filter((item) => types.includes(item.docType) && (!labels.length || labels.some((label) => item.label.includes(label)))) };
  }
  const kept = text.split(/[,;。?]/).find((part) => KEEPS.test(part));
  const types = kept ? ownersOf(kept) : [];
  // “流程图不改，就把检验记录的日期往后调一天”：另外说了要改哪里，就不能当成其余都按方案改。
  const others = text.split(/[,;。?]/).filter((part) => !KEEPS.test(part) && MEANS_CHANGE.test(part));
  if (others.some((part) => !/其他|其它|其余|别的|剩下|方案|重做/.test(part))) return null;
  return types.length ? { types, only: false, picked: changes.filter((item) => !types.includes(item.docType)) } : null;
}

// 只套用方案里的一部分，重新核对。检验记录引的版本和方案给的新版本不同，也说一下定成它引的那版会怎样。
export function askPartOfPlan(caseData, question, changes) {
  if (/只(?:改|动|换)(?:其中)?(?:一|1|哪)\s*份/.test(question) && ASKS_PASS.test(question)) {
    return [...new Set(changes.map((item) => item.docType))].map((type) => askPartOfPlan(caseData, `只改${DOC_LABELS[type]}能过吗`, changes)).join('\n');
  }
  const part = pickChanges(question, changes);
  if (!part) return null;
  const names = part.types.map((type) => DOC_LABELS[type]).join('、');
  if (!part.picked.length) return spaced(part.only ? `方案里没有要改${names}的地方，没有重算。` : `方案要改的都在${names}里，它不动就没有别的可改，没有重算。`);
  const recheck = (list) => evaluateCase(applyResolution(caseData, {}, { changes: list }).case);
  const what = part.picked.map((item) => `${part.only && part.types.length === 1 ? '' : DOC_LABELS[item.docType]}${item.label}改成 ${item.to}`).join('，');
  const said = `${part.only ? `只按方案改${names}` : `${names}不动，其余按方案改`}（${what}）以后，${summarize(recheck(part.picked))}`;
  const record = caseData.documents.find((doc) => doc.document_type === 'INSPECTION_RECORD');
  const move = part.picked.find((item) => item.path === 'revision' && record?.fields.references?.[item.docType]);
  const cited = move && record.fields.references[move.docType].revision;
  if (!cited || cited === move.to || !isNewer(cited, move.from)) return spaced(said);
  const other = recheck(part.picked.map((item) => (item === move ? { ...item, to: cited } : item)));
  return spaced(`${said}检验记录引用的是 ${cited} 版，${DOC_LABELS[move.docType]}的新版本定成 ${cited} 版的话，${summarize(other)}`);
}

export function describeWhatIf({ edits, same, missed, check }) {
  const place = ({ docType, label }) => `${DOC_LABELS[docType]}${label.startsWith('引用') ? '' : '的'}${label}`;
  const done = edits.map((item) => `${place(item)}从 ${item.from} 改成 ${item.to}`).join('，');
  if (missed.length) {
    const failed = check.rules.filter((item) => item.status !== 'PASS').length;
    const known = done ? `认出来的是${done}。` : `按现在的内容，${failed ? `7 条里 ${failed} 条没过` : '7 条都对得上'}。`;
    return spaced(`没认出${missed.map((part) => `“${part}”`).join('、')}要把哪份文件的哪一项改成多少，没有重算。${known}要重算，请写成“作业指导书的上限改成 0”这样。`);
  }
  const kept = same.map((item) => `${place(item)}本来就是 ${item.value}`).join('，');
  return spaced(`${kept ? `${kept}。` : ''}${done}以后，${summarize(check)}`);
}

// “作业指导书的上限改成 0，版本升到 B，还有哪几条过不了”：每半句都写明了文件、哪一项、改成什么。
const ITEM = '引用的\\s*(?:作业指导书|SOP|控制计划)\\s*的?版本|版本|修订日期|批准日期|目标值|上限|下限|日期';
const PLAIN = new RegExp(`^(?:如果|要是|把|再把)*\\s*(${NAMES.map(([label]) => label).sort((a, b) => b.length - a.length).join('|')})?\\s*的?\\s*(?:${ITEM})\\s*(?:改成|改为|改到|降到|降为|升到|升为|调到|换成)\\s*(?:\\d{4}-\\d{1,2}-\\d{1,2}|[A-Z]{1,2}\\d{0,2}|\\d+(?:\\.\\d+)?)\\s*[颗版]?(?:以?后)?$`, 'i');
const TAIL_ASK = /^(?:还有哪几?条(?:过不了|没过)|(?:还|就)?能(?:过|放行)(?:了)?吗)$/;

export function isPlainEdit(question) {
  const parts = cleanText(question).split(/[,、;。?]/).map((part) => part.trim()).filter(Boolean);
  const edits = parts.filter((part) => !TAIL_ASK.test(part));
  return edits.length > 0 && Boolean(PLAIN.exec(edits[0])?.[1]) && edits.every((part) => PLAIN.test(part));
}

const ASKS_VALUE = /多少|几颗|几版|哪一版|哪版|哪天|什么时候|第几行|是几/;

// 问某个值是多少时，直接从对照台取，带上行号。
export function lookUp({ matrix }, question) {
  const [type = null] = ownersOf(question);
  if (!ASKS_VALUE.test(question) && !(type && /写的|写着/.test(question))) return null;
  const version = /哪一?版|几版/.test(question);
  const cited = /引用/.test(question) ? `引用的${mentionedType(question.replace('检验记录', '')) === 'CONTROL_PLAN' ? '控制计划' : '作业指导书'}` : null;
  const wanted = cited ?? (version ? '版本' : question.includes('批准日期') ? '修订日期' : question);
  const row = matrix.rows.filter((item) => wanted.includes(item.label.replace(/\s/g, '')) || wanted.includes(item.label)).sort((a, b) => b.label.length - a.label.length)[0];
  if (!row) return null;
  const unit = matrix.rows.find((item) => item.key === row.key.replace(/^\w+/, 'unit'));
  const places = matrix.columns.filter((key) => row.cells[key].text && (!type || key === type));
  if (!places.length) return null;
  const numeric = /^(?:target|minimum|maximum):/.test(row.key);
  return spaced(`${places.map((key) => {
    const { text, line } = row.cells[key];
    if (cited && key === 'INSPECTION_RECORD') return `${DOC_LABELS[key]}${line ? `第 ${line} 行` : ''}${row.label}是 ${text} 版`;
    return `${DOC_LABELS[key]}${line ? `第 ${line} 行` : ''}的${key === 'CHANGE' && row.key === 'revision_date' ? '批准日期' : row.label}是 ${text}${numeric ? ` ${unit?.cells[key].text ?? ''}` : ''}`.trim();
  }).join('，')}。`);
}
