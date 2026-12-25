import { DOC_LABELS, DOC_TYPES, STATUS_LABELS } from '../core/constants.js';
import { partOf } from '../core/names.js';
import { spaced } from '../core/normalize.js';
import { fileChanges, needsRecheck, onlyRecord, pfmeaNote, RECHECK, recordNote } from '../core/recheck.js';
import { parseJson, SEND_FILES, toBundle, uncheckedIn, waitsRecord } from './bundle.js';
import { namesOf, ROLE_NAMES, ROLES, tally } from './opinions.js';
import { COLLECTING } from './records.js';
import { explainTerm } from './terms.js';

export const FAILED = '这次没核对成，请再发一遍。';
const TAKE = '发“修改通知单”或“改好的文件”，可以拿走。';
const AGREE_FIRST = '质量负责人、工艺负责人都同意以后，我按方案改好，再核对一遍。';

const cell = (value) => String(value ?? '').replace(/\|/g, '/').replace(/\s*\n\s*/g, ' ').trim();
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');
// 列多的表在聊天栏里右边会被切掉，所以一处一行写出来：在哪，加粗；是什么，跟在后面。
const lines = (rows) => rows.map(([place, said]) => `- ${place ? `**${place}** ` : ''}${cell(said)}`).join('\n');
const paragraphs = (...parts) => parts.flat().filter(Boolean).join('\n\n');
const blank = (value) => (value === null || value === undefined || value === '' ? '空' : value);
const lineText = (line) => (line ? `第 ${line} 行` : '');
const placeOf = ({ docType, line }) => [docType ? DOC_LABELS[docType] : '', lineText(line)].filter(Boolean).join(' ');
const failedOf = (check) => check.rules.filter((item) => item.status !== 'PASS');

// left 是收到了却没核对的文件，有一份没核对就不能说都对得上。
// waits 是文件都改好了，只等新的检验记录。
const headline = (check, left = [], waits = false) => (waits ? `**先不放行，${[RECHECK, ...left].join('，')}。**` : check.gate !== 'CLEAR' ? `**不放行，7 条里 ${failedOf(check).length} 条没过。**` : left.length ? `**先不放行，${left.join('，')}。**` : '**7 条都对得上。**');
const leftOf = ({ extra = [] }) => extra.map(({ type, number }) => `${DOC_LABELS[type]} ${number} 没核对`);

function extraNote({ extra = [], case: caseData }) {
  return [...new Set(extra.map((item) => item.type))].map((type) => {
    const others = extra.filter((item) => item.type === type).map((item) => item.number);
    const used = caseData.documents.find((doc) => doc.document_type === type)?.document_id ?? caseData.event.event_id;
    return `${DOC_LABELS[type]}收到 ${others.length + 1} 份，这次用的是 ${used}，${others.join('、')} 还没核对。把${DOC_LABELS[type]}换成 ${others[0]}，几份一起再发一次，单独核对。`;
  });
}

const COLUMNS = {
  CHANGE: '变更编号、版本、批准日期、风险等级、受影响工序、受影响特性、变更内容', PROCESS_FLOW: '文件编号、版本、状态、修订日期、工序清单',
  PFMEA: '工序、特性、是否特殊特性、后果', CONTROL_PLAN: '工序、特性、目标值、下限、上限、单位、控制方法、频次、反应计划',
  SOP: '工序、特性、目标值、下限、上限、单位', INSPECTION_RECORD: '工序、特性、目标值、下限、上限、单位，再写引用的文件和版本',
};

// 收到了没读懂的，和没发来的分开说。
const unreadNote = (unread) => unread.map(({ type, name }) => (type ? `${DOC_LABELS[type]}收到了，内容没认出来，这次没算进去。要有这些：${COLUMNS[type]}。` : `${name || '这份文件'}没认出是哪类文件，这次没算进去。`));
const scopeNote = ({ scope_from: names }) => (names ? `变更单没单列受影响特性，按变更内容里写到的“${names.join('、')}”核对。` : '');
const lostNote = (lost = []) => (lost.length ? `这几个值在原文里没找到，没有采用：${lost.join('、')}。` : '');

const NOTHING = [null, undefined, '', '空着', '没写', '没有'];

function breakList({ breaks }, unread = []) {
  const rows = breaks.filter(({ docType, text }) => !(text.startsWith('还没有') && unread.some((item) => item.type === docType))).map(({ docType, line, value, text, others }) => {
    const label = DOC_LABELS[docType];
    const wrong = text.startsWith(label) ? text.slice(label.length).replace(/^[的是里]/, '') : text;
    return [placeOf({ docType, line }), [wrong, NOTHING.includes(value) || wrong.includes(value) ? '' : `写的是 ${value.replace(/^写成/, '')}`, others].filter(Boolean).join('，')];
  });
  return lines(rows);
}

// 先用一句话说出谁写了多少。写法超过两种就只列表。
function sayValues(cells, types) {
  const groups = new Map();
  for (const type of types) if (cells[type].text) groups.set(cells[type].text, [...(groups.get(cells[type].text) ?? []), type]);
  const names = (types) => types.map((type) => DOC_LABELS[type]).join('、');
  const all = [...groups].map(([text, types]) => ({ text, types, bad: types.some((type) => cells[type].state === 'bad') })).sort((a, b) => b.bad - a.bad);
  if (!all.length || all.length > 2) return `${types.length === DOC_TYPES.length ? '六' : `这 ${types.length} `}份文件写的是`;
  if (all.length === 1) return `${names(all[0].types)}${all[0].types.length > 1 ? '都' : ''}写着 ${all[0].text}`;
  return all.map(({ text, types, bad }) => `${names(types)}${types.length > 1 ? '都' : ''}写着 ${bad ? `**${text}**` : text}`).join('，');
}

// 聊天栏最窄时表格只有 377 像素宽，一个汉字 14 像素，每列左右留白 32 像素。横着放不下就竖着排，一行一份文件。
const widthOf = (text) => [...text.replaceAll('*', '')].reduce((sum, char) => sum + (char.codePointAt(0) > 255 ? 14 : 8), 32);
function sheetTable(heads, values) {
  const wide = heads.reduce((sum, head, index) => sum + Math.max(widthOf(head), widthOf(values[index])), 0);
  return wide <= 377 ? table(heads, [values]) : table(['文件', '写的是'], heads.map((head, index) => [head, values[index]]));
}

// 同一项在几份文件里各写了什么，断在哪份一眼看得到。不用写这一项的文件不列。
function sheetRow({ matrix }, key, lead = '') {
  const found = matrix.rows.find((item) => item.key === key);
  if (!found) return '';
  const types = DOC_TYPES.filter((type) => found.cells[type].text || ['bad', 'missing'].includes(found.cells[type].state));
  const shown = types.map((type) => {
    const { state, text } = found.cells[type];
    if (state === 'bad') return `**断开 ${text || '没写'}**`;
    return state === 'missing' ? '**缺**' : text;
  });
  const item = ['文件', '基本信息'].includes(found.group) ? found.label : partOf(found.group, found.label);
  return `${lead}${spaced(item)}，${sayValues(found.cells, types)}：\n\n${sheetTable(types.map((type) => DOC_LABELS[type]), shown)}`;
}
const firstBroken = (check) => check.breaks.find((item) => check.matrix.rows.some((found) => found.key === item.row && Object.values(found.cells).some((cell) => cell.state === 'bad')))?.row;

// 日期早于批准却放行的，写出是凭哪条豁免。
function waiverText(check) {
  const said = check.rules.filter((item) => item.status === 'PASS' && item.summary.includes('豁免')).map((item) => item.summary);
  return said.length ? [said.join(''), sheetRow(check, 'revision_date')] : [];
}

const changeList = (changes) => lines(changes.map((item) => [placeOf(item), (blank(item.from) === '空' ? `${item.label}空着，写上 ${item.to}` : `${item.label} ${item.from} 改成 ${blank(item.to)}`)]));
const holdNote = (hold) => (hold ? `${hold.from} 至 ${hold.to} 按旧版做的零件，隔离后按新规格复检。` : '');
// 检验记录记的是做过的检验，不能改写，只能重新检验后另出一份。
const versionNote = (changes) => {
  const said = changes.filter((item) => item.path === 'revision').map((item) => (item.docType === 'INSPECTION_RECORD'
    ? `检验记录要重新检验后新出 ${item.to} 版，原 ${blank(item.from)} 版留存` : `${DOC_LABELS[item.docType]}由 ${blank(item.from)} 版换成 ${item.to} 版`));
  return said.length ? `${said.join('，')}。` : '';
};
const sizeOf = (changes) => `${new Set(changes.map((item) => item.docType)).size} 份文件 ${changes.length} 处`;
const todoList = (list, unread = []) => {
  const items = list?.filter(({ key, action }) => !(action.startsWith('补上') && unread.some((item) => item.type === key)));
  return items?.length ? lines(items.map((item) => [placeOf(item), item.action])) : '';
};

// 空着的格子教人怎么填，按问的是哪一项举例。
const SAMPLES = [['反应计划', '填 停线，隔离产品'], ['频次', '填 每件'], ['拧紧', '填 电动拧紧枪自动记录'], ['扭矩', '填 电动拧紧枪自动记录']];

function askOpen(open) {
  const lines = open.map(({ title, options }) => (options
    ? `- ${title}？${options.map(({ text, docs }) => `${text}${docs.length ? `（${docs.join('、')}）` : ''}`).join('，还是 ')}`
    : `- ${title}写什么？`));
  // 建议的那句话，挑一份能把几题一次答完的文件。
  const [{ title, options }] = open;
  const common = options?.flatMap((item) => item.docs).find((doc) => open.every((item) => item.options?.some((option) => option.docs.includes(doc))));
  return `先定下来：\n${lines.join('\n')}\n\n回一句“${common ? `${open.length > 1 ? '都' : ''}按${common}` : options ? `按${options[0].docs[0] ?? options[0].text}` : SAMPLES.find(([word]) => title.includes(word))?.[1] ?? '填 100% 目视检查'}”这样的话，我就出修改方案。`;
}

function planText(plan, check, after, unread) {
  if (!plan) return '';
  if (plan.open.length) return askOpen(plan.open);
  if (!plan.changes.length) return paragraphs(plan.problem, todoList(check.resolution?.items, unread), '改好以后把文件再发来，我重新核对。');
  const rest = todoList(after?.resolution?.items, unread);
  return paragraphs(`**修改方案 ${plan.id}**，改 ${sizeOf(plan.changes)}：`, changeList(plan.changes), versionNote(plan.changes.filter((item) => item.docType === 'INSPECTION_RECORD')), pfmeaNote(plan.changes), holdNote(plan.hold), rest && ['改完还有这些没解决：', rest], AGREE_FIRST);
}

function resultText(found, intro, tail, waits = false) {
  const { check, kept, unread, lost } = found;
  const left = leftOf(found);
  return paragraphs(
    headline(check, left, waits && onlyRecord(check.breaks)), extraNote(found), intro,
    check.gate === 'CLEAR' ? waiverText(check) : sheetRow(check, firstBroken(check)),
    kept.length ? `这次收到${kept.join('、')}，其余沿用上次核对的文件。` : '',
    scopeNote(found.case.event), unreadNote(unread), lostNote(lost),
    check.gate !== 'CLEAR' ? breakList(check, unread) : left.length ? '用到的这几份没有对不上的地方。' : '能不能放行，由负责人定。', check.cautions.map((item) => item.text), tail,
  );
}

function ruleText(check, rule) {
  const item = check.rules.find((one) => one.rule === rule);
  const place = ({ docType, rev, line }) => [DOC_LABELS[docType], rev ? `${rev} 版` : '', lineText(line)].filter(Boolean).join(' ');
  return paragraphs(
    `**${item.rule} ${item.name}：${STATUS_LABELS[item.status]}**`, item.summary,
    item.evidence.length ? table(['在哪', '写的是'], item.evidence.map((one) => [place(one), blank(one.value)])) : '',
    item.status === 'PASS' ? '' : `怎么改：${item.fix}`,
  );
}

function signText({ opinions: said }, { plan, opinions, agreed }, before, after, left) {
  if (plan?.open?.length) return askOpen(plan.open);
  if (!plan?.changes?.length) return paragraphs('上次核对没有能直接改的方案，要人来办这些：', todoList(before.resolution?.items), left.join('，'));
  const noted = `记下了：${ROLES.filter((role) => said[role]).map((role) => `${ROLE_NAMES[role]}${said[role]}`).join('；')}${said.reason ? `，理由：${said.reason}` : ''}。`;
  const against = ROLES.filter((role) => opinions[role] === '不同意');
  if (against.length) return paragraphs(noted, `${namesOf(against)}不同意，方案 ${plan.id} 先不改。把文件改好再发来，我重新核对。`, said.reason ? '' : '还没写理由。回一句“理由：……”，我记进去。');
  if (!agreed) return paragraphs(noted, `方案 ${plan.id} 还差${namesOf(ROLES.filter((role) => !opinions[role]))}。`);
  const done = fileChanges(plan.changes);
  const waits = needsRecheck(plan.changes) && onlyRecord(after.breaks);
  const settled = after.gate === 'CLEAR' || waits;
  const now = ({ status }) => (waits && status !== 'PASS' ? '等新记录' : STATUS_LABELS[status]);
  return paragraphs(
    headline(after, left, waits), `${noted}两位负责人都同意了，${done.length ? `按方案 ${plan.id} 改了 ${sizeOf(done)}，重新核对过。` : '别的文件不用改。'}`,
    needsRecheck(plan.changes) ? `${recordNote(plan.changes)}新记录出来以后发给我，再核对一遍。` : '',
    sheetRow(after, firstBroken(before), done.length ? '改好以后，' : ''),
    table(['规则', '改之前', '改之后'], before.rules.map((item, index) => [`${item.rule} ${item.name}`, STATUS_LABELS[item.status], now(after.rules[index])])),
    settled ? '' : breakList(after), after.cautions.map((item) => item.text), pfmeaNote(done), versionNote(done.filter((item) => item.docType !== 'PFMEA')), holdNote(plan.hold), settled ? '' : todoList(after.resolution?.items), TAKE,
  );
}

// 问哪份文件，就列这一份的断口；引用它的地方对不上，也算在它头上。
function docText(check, docs, plan) {
  const planned = (type) => {
    if (!plan?.changes?.length) return '';
    const own = plan.changes.filter((item) => item.docType === type);
    return own.length ? `方案 ${plan.id} 改这份 ${own.length} 处：${own.map((item) => `${item.label} ${blank(item.from)} 改成 ${blank(item.to)}`).join('，')}。` : `这份不用改，按方案 ${plan.id} 改好别的文件就对上了。`;
  };
  return docs.map((type) => {
    const breaks = check.breaks.filter((item) => item.docType === type || item.row === `reference:${type}`);
    const label = DOC_LABELS[type];
    return breaks.length ? `**${label}有 ${breaks.length} 处对不上。**\n\n${paragraphs(breakList({ breaks }), planned(type))}` : `${label}这份都对得上。`;
  });
}

// 还差什么：没过的规则、断口、要定的题、差谁同意。
function statusText(check, plan, signed) {
  if (check.gate === 'CLEAR') return paragraphs('**7 条都对得上。**', check.cautions.map((item) => item.text), '能不能放行，由负责人定。');
  const failed = failedOf(check);
  const opinions = tally({}, signed);
  const wait = ROLES.filter((role) => opinions[role] !== '同意');
  const next = plan?.open?.length ? askOpen(plan.open) : plan?.changes?.length ? `改法已经拟好，方案 ${plan.id}，还差${namesOf(wait)}同意。` : todoList(check.resolution?.items);
  return paragraphs(`**还差 ${failed.length} 条：${failed.map((item) => `${item.rule} ${item.name}`).join('、')}。**`, breakList(check), next);
}

function noticeText({ check, from, repair: { plan, agreed } }) {
  const failed = failedOf(check).map((item) => item.rule).join('、');
  const recheck = check.gate === 'CLEAR' ? '7 条都对得上' : waitsRecord(from) && onlyRecord(check.breaks) ? `${RECHECK}，新记录出来以后再核对` : `还有 ${failed} 没过`;
  return paragraphs(
    `**修改通知单 ${plan.id.replace('RES', 'XG')}**`, `变更 ${from.change_no}：${from.change_title}。方案 ${plan.id}，核对编号 ${from.run_id}。`,
    changeList(plan.changes), versionNote(plan.changes), pfmeaNote(plan.changes), agreed.map(({ name, at }) => `${name} ${at} 同意`).join('；'),
    plan.hold ? `隔离复检：${plan.hold.from} 至 ${plan.hold.to} 按旧版做的零件，按新规格复检。` : '',
    `复核：${recheck}。`, check.cautions.map((item) => item.text),
  );
}

// 改过的那几份，原文照抄，改过的地方已经写进去。检验记录不给，等重新检验。
function filesText({ sources, repair: { plan, renewed } }) {
  const types = DOC_TYPES.filter((type) => fileChanges(plan.changes).some((item) => item.docType === type));
  const record = !needsRecheck(plan.changes) ? '' : renewed ? '检验记录用你新发的那份。' : recordNote(plan.changes);
  return paragraphs(types.length ? `改过的有 ${types.length} 份，按方案 ${plan.id} 改好的：` : '别的文件不用改。', types.map((type) => `**${DOC_LABELS[type]}**\n\n\`\`\`\n${sources[type].lines.join('\n')}\n\`\`\``), pfmeaNote(plan.changes), record);
}

function tryText({ tried, problems }, after) {
  if (problems.length || !tried.length || !after) return paragraphs(problems.join('；'), '请写成：作业指导书的上限改成 0。');
  const said = tried.map(({ docType, label, from, to }, i) => `${tried[i - 1]?.docType === docType ? '' : `${DOC_LABELS[docType]}${label.startsWith('引用') ? '' : '的'}`}${label} ${blank(from)} 改成 ${blank(to)}`).join('，');
  const failed = failedOf(after);
  return paragraphs(
    `**试着改：${said}，${failed.length ? `还有 ${failed.map((item) => item.rule).join('、')} 没过` : '7 条都对得上'}。**`,
    sheetRow(after, tried[0].row), failed.length ? breakList(after) : '', after.cautions.map((item) => item.text), '这是试改，没有存，方案还是原来那份。',
  );
}

// 编号按时间排得出先后，末尾五位随机。
function newRunId(now, random) {
  const digits = new Date(now + 8 * 3600e3).toISOString().replace(/\D/g, '');
  const tail = Array.from({ length: 5 }, () => Math.floor(random() * 16).toString(16)).join('');
  return `${digits.slice(0, 8)}-${digits.slice(8, 14)}-${digits.slice(14, 17)}${tail}`;
}

function toRow({ check, sources, model = {} }, plan, { runId, at, parent = '', left = [], gate = null }) {
  return {
    run_id: runId, checked_at: at, case_no: check.caseId, stage_no: check.stage, change_no: check.change.id ?? '', change_title: check.title,
    gate: gate ?? (left.length ? 'BLOCK' : check.gate), failed_rules: gate ? '' : [...failedOf(check).map((item) => item.rule), ...left].join('、'),
    ...Object.fromEntries(check.rules.map((item) => [item.rule.toLowerCase(), STATUS_LABELS[item.status]])),
    bundle_text: toBundle(sources), plan_json: plan ? JSON.stringify(plan) : '', parent_run_id: parent,
    parts_json: Object.keys(model).length ? JSON.stringify(model) : '',
  };
}

function answer(turn, { found, draft, next, segments }, stamp) {
  if (turn.kind === 'say') return { reply: turn.reply };
  if (turn.kind === 'term') return { reply: explainTerm(turn.term, segments) };
  if (!found) return { reply: FAILED };
  const types = Object.keys(found?.sources ?? {});
  if (!types.length) {
    const names = (found?.unread ?? []).map(({ type, name }) => name || DOC_LABELS[type]).filter(Boolean);
    return { reply: `${names.length ? `收到了${names.join('、')}，${names.length > 1 ? '都' : ''}` : ''}没读出能核对的内容。${turn.note ?? ''}${SEND_FILES}` };
  }
  const missing = DOC_TYPES.filter((type) => !types.includes(type)).map((type) => DOC_LABELS[type]);
  const { check } = found;
  if (!check || draft.failed || (draft.agreed && !next?.check)) return { reply: FAILED };
  // 不够核对的先攒着；正在攒的，六份齐了或者用户说先核对，才往下走。
  const few = types.length < 2 || !types.includes('CHANGE');
  if (turn.kind === 'upload' && (few || (turn.collecting && missing.length && !turn.force))) {
    return {
      reply: paragraphs(
        `收到 ${types.length} 份：${types.map((type) => DOC_LABELS[type]).join('、')}。还缺${missing.join('、')}。`, unreadNote(found.unread), turn.note,
        few ? `接着发就行${types.includes('CHANGE') ? '' : '，变更单一定要有'}。` : '接着发，或者回“先按这几份核对”。',
      ),
      result: toRow(found, null, { ...stamp, gate: COLLECTING }),
    };
  }
  if (turn.kind === 'doc') return { reply: paragraphs(docText(check, turn.docs, draft.plan)) };
  if (turn.kind === 'status') return { reply: statusText(check, draft.plan, turn.signed) };
  if (turn.kind === 'open') return { reply: paragraphs('这几题还没定。', askOpen(draft.plan.open)) };
  if (turn.kind === 'notice') return { reply: noticeText({ check, from: turn.from, repair: turn.repair }) };
  if (turn.kind === 'files') return { reply: filesText({ sources: found.sources, repair: turn.repair }) };
  if (turn.kind === 'try') return { reply: tryText(draft, next?.check) };
  if (turn.kind === 'rule') return { reply: ruleText(check, turn.rule) };
  if (turn.kind === 'sign') {
    const { opinions: said } = turn;
    const left = uncheckedIn(turn.from);
    const waits = draft.agreed && needsRecheck(draft.plan.changes) && next.check.gate !== 'CLEAR' ? [RECHECK] : [];
    const reply = signText(turn, draft, check, next?.check, left);
    if (!draft.plan?.changes?.length) return { reply };
    return {
      reply,
      approval: { run_id: turn.from.run_id, plan_no: draft.plan.id, quality_opinion: said.quality ?? '', process_opinion: said.process ?? '', refuse_reason: said.reason, signed_at: stamp.at },
      result: draft.agreed ? toRow(next, null, { ...stamp, parent: turn.from.run_id, left: [...left, ...waits] }) : null,
    };
  }
  const text = planText(draft.plan, check, next?.check, found.unread);
  if (turn.kind === 'reopen') return { reply: resultText(found, `${turn.from.checked_at} 核对的 ${turn.from.change_no || turn.from.case_no}，编号 ${turn.from.run_id}。`, check.gate === 'CLEAR' ? '' : text, waitsRecord(turn.from)) };
  const result = toRow(found, draft.plan, { ...stamp, left: leftOf(found), parent: found.kept.length || turn.kind === 'choose' ? turn.from?.run_id : '' });
  if (turn.kind === 'choose') return { reply: text, result };
  const intro = turn.kind === 'demo' ? `演示案例 ${check.caseId}，变更单 ${check.change.id} 第 ${check.change.revision} 版：${check.title}。` : '';
  return { reply: paragraphs(resultText(found, intro, text), turn.note), result };
}

export function run({ turn, outcome, draft, next_outcome: next, segments }, { now = Date.now(), random = Math.random } = {}) {
  const stamp = { runId: newRunId(now, random), at: new Date(now + 8 * 3600e3).toISOString().slice(0, 19).replace('T', ' ') };
  const { reply, result = null, approval = null } = answer(parseJson(turn, {}), { found: parseJson(outcome), draft: parseJson(draft, {}), next: parseJson(next), segments }, stamp);
  return {
    reply, has_result: Boolean(result), has_approval: Boolean(approval), result: result ?? {}, approval: approval ?? {},
    // 传给网页的一份：文件还没收齐的不传。
    page: result && result.gate !== COLLECTING ? JSON.stringify({ runId: result.run_id, caseId: result.case_no, stage: result.stage_no, bundle: result.bundle_text, parts: result.parts_json }) : '',
  };
}
