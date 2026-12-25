import { describeStatus } from './breaks.js';
import { evaluateCase } from './check.js';
import { DOC_LABELS, ROLE_LABELS } from './constants.js';
import { withoutRepeats } from './describe.js';
import { listFields, readValue, setPath, showValue } from './fields.js';
import { pairName, unitName } from './names.js';
import { cleanText, spaced, toDate, toDocType } from './normalize.js';
import { totalOf } from './resolve.js';
import { isNewer } from './revision.js';
import { affectedPairs } from './rules.js';

const MAX_PAIRS = 8;
const ALL = '全部';
const KEYS_OF_ROW = ['工序', '特性', '角色'];

// 问句里怎么称呼一格：一份文件只有一个特性时直接说“上限”，有几个特性时带上特性名。
function nameOf({ group, label }, { approvals, evidenceCount, pairCount }) {
  if (!group) return label;
  if (group.startsWith('引用')) return `引用的${group.slice(2)}${label}`;
  const [, kind, index] = /^(审批|验证证据) (\d+)$/.exec(group) ?? [];
  if (kind === '审批') return `${ROLE_LABELS[approvals[index - 1].role] ?? group}${label === '决定' ? '的审批' : label}`;
  if (kind) return `${evidenceCount > 1 ? group : kind}${label}`;
  return pairCount > 1 ? `${group} ${label}` : label;
}

// 问句里可能改到的格子。特性太多时只留这次变更涉及的。
export function cellsOf(caseData) {
  const { event } = caseData;
  const fields = listFields(caseData).filter((field) => !(field.group && KEYS_OF_ROW.includes(field.label)));
  const isPair = ({ group }) => group && !/^(?:引用|审批 |验证证据 )/.test(group);
  const groups = (type) => new Set(fields.filter((field) => field.docType === type && isPair(field)).map((field) => field.group));
  const affected = new Set(affectedPairs(event).slice(0, MAX_PAIRS).map(pairName));
  const counts = Object.fromEntries(Object.keys(DOC_LABELS).map((type) => [type, groups(type).size]));
  return fields
    .filter((field) => counts[field.docType] <= MAX_PAIRS || !isPair(field) || affected.has(field.group) || Number(/^组合 (\d+)$/.exec(field.group)?.[1]) <= MAX_PAIRS)
    .map((field) => ({
      ...field,
      name: nameOf(field, { approvals: event.approvals ?? [], evidenceCount: event.validation_evidence?.length, pairCount: counts[field.docType] }),
    }));
}

const show = (cell, value) => (cell.label === '单位' ? unitName(value) : showValue(cell.kind, value)) || '空';
const placeOf = (cell) => `${DOC_LABELS[cell.docType]}${cell.name.startsWith('引用') ? '' : '的'}${cell.name}`;

// 前面几句已经试过的改动，写成“作业指导书的上限=0”。
export function listTried(caseData, tried) {
  const cells = cellsOf(caseData);
  return tried.map(({ path, value }) => [cells.find((cell) => cell.path === path), value]).filter(([cell]) => cell)
    .map(([cell, value]) => `${placeOf(cell)}=${show(cell, value)}`).join('；');
}

export function listCells(caseData) {
  const cells = cellsOf(caseData);
  return Object.entries(DOC_LABELS).map(([type, label]) => [label, cells.filter((cell) => cell.docType === type)])
    .filter(([, own]) => own.length).map(([label, own]) => `${label}：${own.map((cell) => `${cell.name}=${show(cell, cell.value)}`).join('；')}`).join('\n');
}

const bare = (text) => cleanText(text).replace(/[\s的]/g, '').toLowerCase();

function docTypeOf(text) {
  const clean = cleanText(text);
  return clean ? toDocType(clean) ?? (/指导书/.test(clean) ? 'SOP' : null) : null;
}

const DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const withDigits = (text) => cleanText(text)
  .replace(/([一二两三四五六七八九])?十([一二三四五六七八九])?/g, (all, tens, ones) => (DIGITS[tens] ?? 1) * 10 + (DIGITS[ones] ?? 0))
  .replace(/[零〇一二两三四五六七八九]/g, (digit) => DIGITS[digit]);
const numbersIn = (text) => new Set([...withDigits(text).matchAll(/\d+(?:\.\d+)?/g)].map(([number]) => Number(number)));

const NONE = /归零|清零|不许|不允许|不得|不能有|没有|都不/;
const ALIKE = /照|按|跟|和|同|一样|一致|统一|当天/;
const CLEARED = /删|去掉|清空|空着|没写|不写|没有|撤|取消/;
const MEANS_CHANGE = /改|换|补|加|重|删|去|撤|升|降|调|挪|填|写/;
const FLAG_SAID = /是|否|取消|去掉|删|特殊|有|无/;

const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

function dateSaid(cell, to, said, others) {
  const numbers = numbersIn(said);
  const moved = withDigits(to).replace(/^(?:往后|推迟|晚|延后)\D{0,2}/, '+').replace(/^(?:往前|提前|早)\D{0,2}/, '-');
  const [, shift] = /^([+-]\d{1,3})\s*天?$/.exec(moved) ?? [];
  if (shift) return cell.value && numbers.has(Math.abs(shift)) ? addDays(cell.value, Number(shift)) : null;
  const year = String(cell.value ?? others.find((item) => item.kind === 'date' && item.value)?.value ?? '').slice(0, 4);
  const [, month, day] = /^(\d{1,2})\s*[月.\-/]\s*(\d{1,2})\s*[日号]?$/.exec(to) ?? [];
  const date = toDate(month ? `${year}-${month}-${day}` : to);
  if (!date) return null;
  const spoken = numbers.has(Number(date.slice(5, 7))) && numbers.has(Number(date.slice(8, 10)));
  return spoken || (ALIKE.test(said) && others.some((item) => item.value === date)) ? date : null;
}

// 豆包读出来的值要在问句里找得到，找不到就当没说清。
function valueSaid(cell, raw, said, cells) {
  const to = cleanText(raw);
  if (!to) return null;
  if (/^(?:删掉|清空|空)$/.test(to)) return CLEARED.test(said) ? { value: cell.kind === 'list' ? [] : null } : null;
  const others = cells.filter((item) => item.path !== cell.path);
  if (cell.kind === 'date') {
    const date = dateSaid(cell, to, said, others);
    return date && { value: date };
  }
  const plain = { number: () => /^[+-]?[\d.]+/.exec(withDigits(to))?.[0] ?? to }[cell.kind] ?? (() => (cell.label === '版本' ? to.replace(/^第\s*|\s*版$/g, '') : to));
  const { value, error } = readValue(cell.kind, plain());
  if (error || value === null) return null;
  const alike = ALIKE.test(said) && others.some((item) => item.label === cell.label && JSON.stringify(item.value) === JSON.stringify(value));
  const spoken = {
    number: () => numbersIn(said).has(Math.abs(value)) || (value === 0 && NONE.test(said)),
    flag: () => FLAG_SAID.test(said),
    list: () => value.every((item) => cells.some((other) => other.kind === 'list' && other.value?.includes(item))),
    decision: () => /批|同意|签|驳|退/.test(said),
    result: () => /通过|合格/.test(said),
  }[cell.kind] ?? (() => bare(withDigits(said)).includes(bare(withDigits(to).replace(/^第\s*|\s*版$/g, ''))));
  return alike || spoken() ? { value } : null;
}

// 没说哪份文件时，先看哪一份的这一格现在对不上，再看上一句说的是哪一份、前面在改哪一份、方案要改哪一份，最后看哪一份的值和要改成的不同。
function narrow(candidates, { matrix }, { changes, planned, said }, wanted) {
  const wrong = ({ docType, label, line }) => matrix.rows.some((row) => row.label === label && row.cells[docType].state === 'bad' && row.cells[docType].line === line);
  const differs = (cell) => wanted !== undefined && JSON.stringify(cell.value) !== JSON.stringify(wanted);
  const asked = said.split('\n').slice(0, -1).join('');
  const going = new Set([...changes.values()].map(({ cell }) => cell.docType));
  for (const test of [wrong, (cell) => asked.includes(DOC_LABELS[cell.docType]), (cell) => going.has(cell.docType), (cell) => planned.has(cell.path), differs]) {
    const fits = candidates.filter(test);
    if (fits.length === 1) return fits[0];
  }
  return null;
}

function locate({ doc, field, to }, { cells, check, changes, planned, said }) {
  const type = docTypeOf(doc);
  const wanted = bare(field);
  const own = cells.filter((cell) => !type || cell.docType === type);
  const exact = own.filter((cell) => bare(cell.name) === wanted);
  const candidates = exact.length ? exact : own.filter((cell) => wanted && (bare(cell.label) === wanted || bare(cell.name).endsWith(wanted)));
  if (!candidates.length) return { problem: `${type ? DOC_LABELS[type] : '文件'}里没有“${cleanText(field) || cleanText(to)}”这一格` };
  if (candidates.length === 1) return { cell: candidates[0] };
  const cell = narrow(candidates, check, { changes, planned, said }, valueSaid(candidates[0], to, said, cells)?.value);
  if (cell) return { cell, guessed: true };
  const likely = candidates.filter((item) => planned.has(item.path));
  const types = [...new Set((likely.length > 1 ? likely : candidates).map((item) => DOC_LABELS[item.docType]))];
  return { problem: types.length > 1 ? `没说清是哪份文件的${candidates[0].label}，${types.join('、')}都有` : `没说清是哪个特性的${candidates[0].label}` };
}

const typesIn = (text) => Object.entries(DOC_LABELS).filter(([type, label]) => text.includes(label) || (type === 'SOP' && /指导书|SOP/i.test(text)) || (type === 'PFMEA' && /FMEA/i.test(text))).map(([type]) => type);

// “风险分析不用动，只改指导书行不行”：话里说了只改哪几份，豆包没读出来时补上。
function withOnly(reading, asked) {
  const [, named] = /(?:只|就|光|单)(?:改|动|换)(?:了|一下)?([^,;。?]{1,16})/.exec(cleanText(asked)) ?? [];
  const only = named && !reading.edits.length && !reading.plan.length ? typesIn(named) : [];
  if (!only.length) return reading;
  return { ...reading, plan: only.map((type) => DOC_LABELS[type]), keep: reading.keep.filter((text) => !typesIn(text).some((type) => only.includes(type))) };
}

const ABOUT_PARTS = /隔离|复检|[那这](?:批|几天|些).{0,4}件|件.{0,4}(?:抽|全检)|抽\s*\d+\s*%/;
const HOW_MANY = /抽|少|几个|几件|全检|%/;

// 提到了哪几件规则管不到的事。说到隔离、复检的一定算上；说的是零件怎么检，就不提检验记录要重新检验。
function mentionsIn(reading, asked) {
  const parts = ABOUT_PARTS.test(asked);
  const names = new Set([...reading.mentions, ...(parts ? ['隔离复检'] : [])]);
  if (parts && !/检验记录|重新检/.test(asked)) names.delete('重新检验');
  return [...names].filter((name) => REMINDERS[name]?.[0].test(asked));
}

// 把豆包读出来的意思落到格子上：改哪几格、哪些没变、哪些没说清。接着上一句改的，tried 里的改动也算上。
export function settleReading(caseData, check, said, raw, tried = []) {
  const asked = said.split('\n').at(-1);
  const reading = withOnly(raw, asked);
  const mentions = mentionsIn(reading, asked);
  const cells = cellsOf(caseData);
  const indexOf = Object.fromEntries(caseData.documents.map((doc, index) => [doc.document_type, index]));
  const planned = new Map((check.resolution?.changes ?? []).map((item) => [`documents.${indexOf[item.docType]}.${item.path}`, item]));
  const changes = new Map();
  // 只是在说那批零件检多少，和前面试的改动无关。
  const aside = ABOUT_PARTS.test(asked) && HOW_MANY.test(asked) && !reading.edits.length && !reading.plan.length && !/再|改完|改了|这样|以后|放行/.test(asked);
  for (const { path, value } of reading.more && !aside ? tried : []) {
    const cell = cells.find((item) => item.path === path);
    if (cell && JSON.stringify(cell.value) !== JSON.stringify(value)) changes.set(path, { cell, value });
  }
  const same = [];
  const problems = [];
  const guessed = [];

  const keeps = reading.keep.map((text) => {
    const [type] = Object.entries(DOC_LABELS).find(([, label]) => bare(text).startsWith(bare(label))) ?? [docTypeOf(text)];
    const rest = type ? bare(text).replace(bare(DOC_LABELS[type]), '') : bare(text);
    return { type, cell: rest ? cells.find((cell) => (!type || cell.docType === type) && bare(cell.name) === rest) : null, whole: Boolean(type) && !rest };
  }).filter((item) => item.whole || item.cell);
  const isKept = (cell) => keeps.some((item) => (item.whole ? item.type === cell.docType : item.cell.path === cell.path));

  const whole = reading.plan.includes(ALL);
  const planTypes = reading.plan.map(docTypeOf).filter(Boolean);
  for (const cell of cells) {
    if (planned.has(cell.path) && (whole || planTypes.includes(cell.docType)) && !isKept(cell)) changes.set(cell.path, { cell, value: planned.get(cell.path).to, byPlan: true });
  }
  const untouched = planTypes.filter((type) => planned.size && ![...planned.values()].some((item) => item.docType === type));
  for (const type of untouched) problems.push(`方案里没有要改${DOC_LABELS[type]}的地方，也没说改成什么`);

  for (const edit of reading.edits) {
    // “改成班组长签，是不是就不算高风险了”问的是审批，没有要改风险等级。
    if (mentions.includes('换人签') && bare(edit.field) === '风险等级' && !cleanText(edit.to)) continue;
    const { cell, problem, guessed: isGuess } = locate(edit, { cells, check, changes, planned, said });
    if (problem) {
      problems.push(problem);
      continue;
    }
    const read = valueSaid(cell, edit.to, said, cells);
    const fallback = !cleanText(edit.to) && planned.has(cell.path) ? { value: planned.get(cell.path).to, named: true } : null;
    const found = read ?? fallback;
    if (!found) {
      problems.push(cleanText(edit.to) ? `没认出${placeOf(cell)}要改成什么` : `没说${placeOf(cell)}改成什么`);
      continue;
    }
    if (isGuess) guessed.push(cell);
    changes.delete(cell.path);
    if (JSON.stringify(found.value) === JSON.stringify(cell.value)) same.push(cell);
    else changes.set(cell.path, { cell, ...found });
  }
  for (const text of problems.length ? [] : reading.unclear) if (bare(said).includes(bare(text)) && MEANS_CHANGE.test(text)) problems.push(`没看懂“${cleanText(text)}”要改哪一格`);

  const exact = whole && changes.size === planned.size && [...changes.values()].every((item) => item.byPlan);
  return { changes: [...changes.values()], same, keeps, guessed, mentions, problems: [...new Set(problems)], wholePlan: exact, wantsPlan: whole || planTypes.length > 0, hasPlan: planned.size > 0, planned };
}

const failedOf = (check) => check.rules.filter((item) => item.status !== 'PASS');
const ids = (rules) => rules.map((item) => item.rule).join('、');

function compare(before, after) {
  const now = failedOf(after);
  if (!now.length) return '7 条都对得上。';
  const was = new Set(failedOf(before).map((item) => item.rule));
  const added = now.filter((item) => !was.has(item.rule));
  const fixed = after.rules.filter((item) => item.status === 'PASS' && was.has(item.rule));
  if (!was.size) return `${ids(now)} 没过了：${withoutRepeats(now.map((item) => item.summary)).join('')}`;
  const lead = [fixed.length && `${ids(fixed)} 对得上了`, added.length && `多了 ${ids(added)} 没过`].filter(Boolean).join('，');
  const details = withoutRepeats(now.map((item) => item.summary)).join('');
  if (!lead) return `和现在一样，还是 ${ids(now)} 没过：${details}`;
  return `${lead}，${fixed.length ? '还有' : '一共'} ${ids(now)} 没过：${details}`;
}

// 受影响时段。这次试改了批准日期或修订日期的，按试的日期算。
function holdAfter({ resolution, repair }, changes) {
  const hold = resolution?.hold ?? repair?.hold;
  const dates = (types, label) => changes.filter(({ cell }) => types.includes(cell.docType) && cell.label === label).map((item) => item.value).filter(Boolean).sort();
  return { from: dates(['CHANGE'], '批准日期').at(-1) ?? hold?.from, to: dates(['SOP', 'CONTROL_PLAN'], '修订日期').at(-1) ?? hold?.to };
}

// 规则管不到的几件事，问句里提到了就说一句。
const REMINDERS = {
  隔离复检: [/隔离|复检|零件|那批|下线|件/, ({ caseData, check, changes, asked }) => {
    const { from, to } = holdAfter(check, changes);
    const when = from && to && from < to ? `${from} 变更批准，${to} 才换版，这期间` : '变更批准以后、换版以前';
    const plan = caseData.documents.find((doc) => doc.document_type === 'CONTROL_PLAN')?.fields.characteristics?.[0];
    const written = [plan?.control_method, plan?.frequency].filter(Boolean).join('、');
    const amount = HOW_MANY.test(asked) ? `检多少由质量负责人定${written ? `，控制计划现在写的是${written}` : ''}。` : '';
    return `${when}按旧文件做的零件要隔离，按改好的规格复检。${amount}这一项不在 7 条规则里，文件都对得上也要做。`;
  }],
  重新检验: [/检/, () => '检验记录写的是已经做过的检验，要重新检验才能出新的。规则只比版本号，看不出有没有真的重新检验。'],
  不升版: [/不升|不换版|手写|版本?号?不/, () => '7 条规则不查内容改了有没有升版，升不升按你们厂的文件管理规定。'],
  豁免: [/豁免/, () => '豁免只管修订日期早于批准日期（R004），要在变更单里登记写全；规格不一样（R002）不能靠豁免。'],
  换人签: [/签|批/, () => '风险等级按变更的影响来评，和谁签字没关系。高风险变更要有质量负责人、工艺负责人两位的批准，变更单里少一位，R007 就过不了。'],
  一人同意: [/同意|签|批/, () => '修改方案要质量负责人、工艺负责人都同意才执行。只有一位同意时，文件还是现在的样子。'],
};

function notesOn(changes, after, check, asked) {
  const passes = (rule) => after.rules.find((item) => item.rule === rule)?.status === 'PASS';
  const touched = (labels) => changes.filter(({ cell }) => labels.includes(cell.label));
  const notes = [];
  if (touched(['控制方法', '频次', '反应计划']).some(({ value }) => value !== null) && passes('R003')) notes.push('R003 只看控制方法、频次、反应计划写没写，这样控制够不够由工程师判断。');
  if (touched(['风险等级']).some(({ value }) => value !== 'HIGH')) notes.push('R007 只对高风险变更查两位负责人的批准，风险定几级由你们评。');
  // 日期记的是已经发生的事，不能为了过规则往前改，也不能倒签。
  const signed = /倒签|补签|签(?:到|成|在)/.test(asked);
  const dated = changes.filter(({ cell, value, byPlan, named }) => cell.kind === 'date' && !byPlan && !named && value && cell.value && (signed || cell.label === '批准日期' || value < cell.value));
  for (const label of new Set(dated.map(({ cell }) => cell.label))) notes.push(`${label}记的是实际${label.slice(0, 2)}的那天。那天没有真的${label.slice(0, 2)}，只改日期就是造假。`);
  const limits = touched(['目标值', '下限', '上限']).filter(({ byPlan, named }) => !byPlan && !named);
  const known = new Set(check.matrix.rows.filter((row) => /^(?:target|minimum|maximum):/.test(row.key)).map((row) => row.cells.CONTROL_PLAN.text));
  if (limits.some(({ value }) => !known.has(String(value))) && passes('R002')) notes.push('R002 只比三份文件写得一不一样，数值本身行不行由工程师定。');
  return notes;
}

// 只按方案改作业指导书时，检验记录引的可能是另一个版本，说一下定成那一版会怎样。
function citedVersion(caseData, changes, check, recheck) {
  const record = caseData.documents.find((doc) => doc.document_type === 'INSPECTION_RECORD');
  const move = changes.find(({ cell, byPlan }) => byPlan && cell.name === '版本' && record?.fields.references?.[cell.docType]);
  const cited = move && record.fields.references[move.cell.docType].revision;
  const follows = changes.some(({ cell }) => move && cell.name === `引用的${DOC_LABELS[move.cell.docType]}版本`);
  if (!cited || follows || cited === move.value || !isNewer(cited, move.cell.value)) return '';
  const other = recheck(changes.map((item) => (item === move ? { ...item, value: cited } : item)));
  return `检验记录引用的是 ${cited} 版，${DOC_LABELS[move.cell.docType]}的新版本定成 ${cited} 版的话，${compare(check, other)}${other.cautions.map((item) => item.text).join('')}`;
}

function echo({ changes, same, keeps, guessed, wholePlan }) {
  const planTypes = [...new Set(changes.filter((item) => item.byPlan).map((item) => item.cell.docType))];
  const byPlan = planTypes.map((type) => [type, changes.filter((item) => item.byPlan && item.cell.docType === type)]);
  const parts = wholePlan ? (({ files, places }) => [`按方案改完 ${files} 份文件、${places} 处`])(totalOf(changes.map(({ cell }) => cell)))
    : byPlan.map(([type, items]) => `${DOC_LABELS[type]}按方案改（${items.map(({ cell, value }) => `${cell.name}改成 ${show(cell, value)}`).join('，')}）`);
  for (const { cell, value, byPlan: whole, named } of changes) {
    if (!whole) parts.push(named ? `${placeOf(cell)}按方案改成 ${show(cell, value)}` : `${placeOf(cell)}从 ${show(cell, cell.value)} 改成 ${show(cell, value)}`);
  }
  for (const cell of same) parts.push(`${placeOf(cell)}还是 ${show(cell, cell.value)}`);
  const still = keeps.filter(({ cell }) => !cell || !same.includes(cell)).map(({ type, cell }) => (cell ? placeOf(cell) : DOC_LABELS[type]));
  if (still.length) parts.push(`${[...new Set(still)].join('、')}不动`);
  const which = [...new Set(guessed.map((cell) => DOC_LABELS[cell.docType]))];
  return `${which.length ? `没说哪份文件，按${which.join('、')}算。` : ''}${parts.length ? `按你说的：${parts.join('，')}。` : ''}`;
}

// 豆包只读问句，结论由这里重新核对得出；tried 留给下一句接着改。读不出要改哪里时返回 null。
export function answerReading(caseData, check, said, reading, earlier = []) {
  const settled = settleReading(caseData, check, said, reading, earlier);
  const { changes, same, keeps, problems, wantsPlan, hasPlan } = settled;
  const reminders = settled.mentions.map((name) => REMINDERS[name][1]({ caseData, check, changes, asked: said.split('\n').at(-1) }));
  const tried = changes.map(({ cell, value }) => ({ path: cell.path, value }));
  const end = (text, notes = []) => ({ text: spaced([text, ...notes, ...reminders].filter(Boolean).join('\n')), tried });
  if (wantsPlan && !hasPlan && !changes.length && !problems.length) {
    return end(check.gate === 'CLEAR' ? '现在 7 条都对得上，没有要改的地方。' : '还没有生成方案，先在方案里选好改成什么。');
  }
  if (problems.length) return end(`没有重算：${problems.join('；')}。按现在的内容，${describeStatus(check)}`);
  if (!changes.length) {
    if (!same.length && !keeps.length && !reminders.length) return null;
    return end(`${echo(settled)}${same.length || keeps.length ? '结果和现在一样。' : ''}${describeStatus(check)}`);
  }
  const recheck = (list) => {
    const trial = structuredClone(caseData);
    for (const { cell, value } of list) setPath(trial, cell.path, value);
    return evaluateCase({ ...trial, stage_no: 'trial' });
  };
  const after = recheck(changes);
  const cautions = after.cautions.map((item) => item.text);
  return end(`${echo(settled)}重新核对，${compare(check, after)}${citedVersion(caseData, changes, check, recheck)}`, [...cautions, ...notesOn(changes, after, check, said.split('\n').at(-1))]);
}
