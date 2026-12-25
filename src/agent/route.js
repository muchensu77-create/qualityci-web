import { DOC_LABELS, RULES } from '../core/constants.js';
import { parseJson, SEND_FILES, waitsRecord } from './bundle.js';
import { agreesUnnamed, namesOf, readSigning, ROLE_NAMES, ROLES, tally } from './opinions.js';
import { holdText, listRuns, readRuns, releaseText, repairOf, signedFor } from './records.js';
import { askedTerm } from './terms.js';
import { docsIn, readEdits, triesChange } from './try.js';

const STAGES = { M001: 'before', M018: 'sample', K001: 'sample' };
const SAMPLE = 'K001';

const EVERYONE = /都|两位|两个|全部|一起/;
const ASKS = /什么|怎么|哪|吗|呢|[?？]/;
const fieldOf = (title) => /的([^的]+?)(?:以哪个为准)?$/.exec(title)?.[1] ?? '';

// 要看例子的，认出是哪个案例；问案例里的事不算。
function pickDemo(said) {
  if (/怎么办|为什么|哪里|哪份|哪条|还差|格式/.test(said)) return null;
  const asks = /案例|例子|演示|试一下|试试/.test(said);
  if (/卡钳|螺栓/.test(said) && (asks || /看/.test(said))) return 'K001';
  if (asks && /豁免/.test(said)) return 'M018';
  if (asks && /另一?个|别的|换个|其他|还有/.test(said)) return 'K001';
  return asks || /^焊渣$/.test(said) ? 'M001' : null;
}

// 从“上限按 0”“都按控制计划”里认出每个问题选了哪一个。
export function readAnswers(said, open) {
  const answers = {};
  const docs = Object.values(DOC_LABELS).filter((label) => said.includes(label));
  const pointed = open.some((item) => said.includes(fieldOf(item.title)));
  for (const { key, title, options } of open) {
    const field = fieldOf(title);
    const own = open.length === 1 || said.includes(field);
    if (!options) {
      const written = new RegExp(`(?:${field}|^)\\s*(?:填|写成?|改成|用|按|是|为|：|:)\\s*([^，,；;。]+)`).exec(said)?.[1]?.trim();
      if (own && written && !ASKS.test(written)) answers[key] = written;
      continue;
    }
    const at = said.indexOf(field);
    const [number] = own ? said.slice(at < 0 ? 0 : at + field.length).match(/\d+(?:\.\d+)?/) ?? [] : [];
    const chosen = options.find((item) => number !== undefined && item.value === number)
      ?? (docs.length === 1 && (own || !pointed || EVERYONE.test(said)) ? options.find((item) => item.docs.includes(docs[0])) : undefined)
      ?? (own ? options.find((item) => Number.isNaN(Number(item.text)) && said.includes(item.text)) : undefined);
    if (chosen) answers[key] = chosen.value;
  }
  return answers;
}

const HELP = `汽车零部件厂改一处工艺，变更单、过程流程图、风险分析、控制计划、作业指导书、检验记录这 6 份文件要一起改。我逐行核对，指出哪份文件第几行没跟上。

- 发“看焊渣案例”，看一份作业指导书没跟着改的例子
- 发“示例”，拿六份原文，改一个数再发回来试
- 发“查核对记录”，看以前核对过的

${SEND_FILES}`;
const NO_PLAN = '还没有要确认的方案。先发“看焊渣案例”，或者把文件发来核对。';
const TRY_LIKE = '没认出要改哪一格。请写成：作业指导书的上限改成 0。';
const WAITS = '两位负责人都同意过了，文件也改好了，只等新的检验记录。重新检验以后把它发来，我再核对一遍。';
const LOST = '这句我答不了，我只核对这 6 份质量文件。可以问“还差哪几条”“作业指导书哪里错了”“旧零件怎么办”，也可以试着改：“作业指导书的上限改成 0 能过吗”。';

// 问签字这件事本身的，不算表态，照实回答。
function aboutSigning(said, last, signed) {
  if (!/同意|签字|两个人|两位|负责人/.test(said)) return null;
  if (/为什么|为啥|干嘛/.test(said)) return '文件一改，现场做法和质量判定都跟着变，所以要质量负责人、工艺负责人都同意才改。只有一位同意时，文件还是现在的样子。';
  if (/会怎|会发生|以后|之后|然后/.test(said)) return '两位都同意以后，我按方案把文件改好，再核对一遍，列出 7 条规则改之前和改之后的结果，还可以拿修改通知单和改好的文件。';
  if (/必须|一定要|只要一|一个人/.test(said)) return '要质量负责人、工艺负责人两位都同意，方案才执行。';
  if (last && /了没|有没有|没有|谁|哪位|吗|[?？]/.test(said)) {
    if (waitsRecord(last)) return WAITS;
    const plan = parseJson(last.plan_json);
    if (!plan?.changes?.length) return last.gate === 'CLEAR' ? '上次核对 7 条都对得上，没有要确认的方案。' : '还没有生成方案，先定下来改成什么。';
    const opinions = tally({}, signed);
    return `方案 ${plan.id}：${ROLES.map((role) => `${ROLE_NAMES[role]}${opinions[role] ?? '还没表态'}`).join('，')}。`;
  }
  return null;
}

// 有的 PDF 字体特殊，插件只读得出数字，汉字全丢。字太少的当没读出来，免得按残缺的内容核对。
const readable = (text) => (text.match(/[\u4e00-\u9fff]|[A-Za-z]{3,}/g) ?? []).length >= 20;

// PDF 由插件读成文字，一份一条，顺序和 pdf_names 一样；没读出来的写明是哪份。
function withPdf({ file_text: file = '', file_error: error = '', pdf_names: names, pdf_texts: texts }) {
  const read = parseJson(names, []).map((name, index) => ({ name, text: String(texts?.[index] ?? '').trim() }))
    .map((item) => (readable(item.text) ? item : { ...item, text: '' }));
  const lost = read.filter(({ text }) => !text).map(({ name }) => name);
  return {
    file: [file, ...read.filter(({ text }) => text).map(({ name, text }) => (/^===.+===\s*$/m.test(text) ? text : `===${name}===\n${text}`))].filter(Boolean).join('\n'),
    fileError: [error, lost.length && `${lost.join('、')}这份 PDF 没读出文字，请换成 Excel 或 Word，或者把内容粘贴过来。`].filter(Boolean).join(''),
  };
}

// 先看带没带文件，再看这句话要做哪件事。要核对的给出原文，不用核对的直接给回复。
// facts 是评测的几个数，打包时从 data/bench 算好放进来。
export function route({ query, history, signed, ...given }, demos, facts) {
  const said = String(query ?? '').trim();
  const { file, fileError } = withPdf(given);
  const { runs, pending } = readRuns(history);
  const [last = null] = runs;
  const opinionsSaid = signedFor(signed, last);
  const plan = parseJson(last?.plan_json);
  const say = (reply) => ({ kind: 'say', reply });
  const demo = (caseId) => ({ kind: 'demo', text: demos[caseId], caseId, stage: STAGES[caseId] });
  const again = (kind, item, more = {}) => ({ kind, text: item.bundle_text, parts: item.parts_json, caseId: item.case_no, stage: item.stage_no, from: { ...item, bundle_text: undefined, parts_json: undefined }, ...more });
  const upload = (text) => {
    const base = pending ?? last;
    const known = pending ? JSON.stringify({ ...parseJson(pending.parts_json, {}), collecting: true }) : last?.parts_json;
    return { kind: 'upload', text: text.replace(/^```.*$/gm, ''), previous: base?.bundle_text, previousParts: known, collecting: Boolean(pending), from: base && { run_id: base.run_id } };
  };

  if (file?.trim()) return { ...upload(file), note: fileError };
  if (fileError) return say(fileError);
  if (/^===.+===\s*$/m.test(said)) return upload(said);
  if (pending && /先(?:按|用|就)?.{0,6}(?:这几份|这些|现有|已有|核对)|就这几份|不(?:发|等)了/.test(said)) {
    return { kind: 'upload', text: pending.bundle_text, parts: pending.parts_json, force: true, from: { run_id: pending.run_id } };
  }
  const term = askedTerm(said);
  if (term) return { kind: 'term', term };
  const wanted = runs.find((item) => said.includes(item.run_id));
  if (wanted) return again('reopen', wanted);

  // 空着的格子要填什么，“填”后面写的都算内容，里面有“记录”“同意”也不当成别的事。
  const answers = plan?.open?.length ? readAnswers(said, plan.open) : {};
  const choose = Object.keys(answers).length ? again('choose', last, { answers: { ...plan.answers, ...answers } }) : null;
  const blank = plan?.open?.find(({ options }) => !options);
  if (choose && blank && /填|写成/.test(said)) return choose;

  if (/通知单|改(?:好|完|过)的/.test(said) && !/怎么|什么是/.test(said)) {
    const repair = repairOf(last, runs, signed);
    if (repair) return again(/通知单/.test(said) ? 'notice' : 'files', last, { repair });
    if (plan?.open?.length) return again('open', last);
    return say(plan?.changes?.length ? `两位负责人都同意、文件改好以后才有。方案 ${plan.id} 还差${namesOf(ROLES.filter((role) => tally({}, opinionsSaid)[role] !== '同意'))}。` : NO_PLAN);
  }

  const opinions = readSigning(said) ?? lateReason(said, opinionsSaid);
  const unnamed = !opinions && agreesUnnamed(said);
  if (opinions || unnamed) {
    if (!last) return say(NO_PLAN);
    if (waitsRecord(last)) return say(WAITS);
    if (last.gate === 'CLEAR') return say(`上次核对（${last.run_id}）7 条都对得上，没有要确认的方案。`);
    if (unnamed && plan?.changes?.length) {
      const wait = ROLES.filter((role) => tally({}, opinionsSaid)[role] !== '同意');
      return say(`请说清是哪位同意。方案 ${plan.id} 还差${namesOf(wait)}，发“${wait.length > 1 ? '两位负责人都同意' : `${namesOf(wait)}同意`}”。`);
    }
    return again('sign', last, { opinions: opinions ?? {}, signed: opinionsSaid });
  }
  if (/^我?们?(?:不同意|反对|不行|不可以)[了吧。！!\s]*$/.test(said)) return say('请说清是哪位不同意，理由写在后面，例如“质量负责人不同意，理由：频次没写清”。');
  const about = aboutSigning(said, last, opinionsSaid);
  if (about) return say(about);

  const named = /M0?(?:01|18)|K0?01/i.exec(said)?.[0].toUpperCase();
  if (named) return demo(`${named[0]}0${named.slice(-2)}`);
  if (/日期.*(?:早|不对|晚).*(?:放行|能过|过了)/.test(said)) return demo('M018');
  const example = pickDemo(said);
  if (example) return demo(example);
  if (/格式|PDF|Word|Excel|几个文件|传几|几份/i.test(said) && !triesChange(said)) return say(`Excel、CSV、Word、PDF、TXT 都能发。${SEND_FILES}`);
  if (/示例|样例|模板|样本|核对(?:我|自己)的文件/.test(said)) {
    return say(`${SEND_FILES}\n\n先拿这六份试也行，7 条里有 3 条没过。改一个数，整段发回来：\n\n\`\`\`\n${demos[SAMPLE]}\n\`\`\``);
  }
  if (/^记录|(?:核对|查|看|最近|以前|上次|有).{0,6}记录|台账|历史|以前核对/.test(said) && !/检验记录/.test(said)) return say(listRuns(runs));
  const rule = /R\s*00([1-7])/i.exec(said)?.[1];
  if (rule) return { ...(last ? again('rule', last) : demo('M001')), kind: 'rule', rule: `R00${rule}` };

  if (choose) return choose;
  if (plan?.open?.length && (/按|为准|选|填/.test(said) || docsIn(said).length === 1 || plan.open.some(({ title }) => said.includes(fieldOf(title))))) return again('open', last);
  if (triesChange(said) && (last || readEdits(said).length)) {
    const edits = readEdits(said);
    if (!last) return say('还没有核对过。先发“看焊渣案例”，再说要改哪一格。');
    return edits.length ? again('try', last, { edits }) : say(TRY_LIKE);
  }
  if (/有哪些规则|规则(?:有哪|是什么|是啥)|哪(?:几|7|七)条规则|查(?:哪|什么)|怎么(?:判|查)|AI ?判|谁判/i.test(said)) {
    return say(`查 7 条，都由代码判，豆包只管读文件：${Object.entries(RULES).map(([key, { name }]) => `${key} ${name}`).join('；')}。发“R004 为什么没过”，可以看依据在哪一行。`);
  }
  if (/准不准|准确|靠谱|可信|会不会(?:错|判错|看错|漏)|判错|误判|漏报|准吗/.test(said)) {
    return say(`规则用 ${facts.groups} 组文件试过，${facts.states} 个状态判对 ${facts.right} 个。豆包读 ${facts.files} 份没见过的文件，${facts.fields} 个字段读对 ${facts.read} 个。判对不上由代码算，读出的内容一样，结论就一样；豆包只抽字段，抽出来的值要在原文里找得到才用。`);
  }
  if (/^(?:明白|知道了|收到|懂了|好嘞)/.test(said) || (said.length < 12 && /谢谢|感谢|多谢|谢啦|辛苦/.test(said))) return say(last && last.gate !== 'CLEAR' ? '不客气。还有没过的，发“还差哪几条”接着看。' : '不客气。有新的变更，把六份文件发来就行。');
  if (/放行|放过|发货|出货|先发|特采|让步|先用/.test(said)) return say(last ? releaseText(last) : `还没有核对过。${SEND_FILES}`);
  if (last && /零件|那批|这批|做好的|做出来|做的件|做过的|装车|库存|库里|隔离|复检|返工/.test(said)) return say(holdText(last, runs, signed));
  const docs = docsIn(said);
  if (last && docs.length && docs.length < 4) return again('doc', last, { docs });
  if (last && /还差|差(?:哪|什么|几)|哪(?:几)?[条份些里]|没过|没跟上|下一步|接下来|然后|该(?:做|干|怎么)|还要(?:做|干)|怎么办|什么问题|什么情况|问题出|错在|卡在|为什么|哪错|不对|进度|总结/.test(said)) return again('status', last, { signed: opinionsSaid });
  if (/方案|怎么改|结果|重新看/.test(said) && last) return again('reopen', last);
  if (/^(?:你好|您好|hi|hello|在吗|嗨|哈喽)|能做什么|会做什么|干什么|能干嘛|会什么|怎么用|你是谁|帮助|介绍/i.test(said) || !last) return say(/核对|检查|上传|文件|怎么发|粘贴/.test(said) ? SEND_FILES : HELP);
  if (blank && said.length <= 30 && !ASKS.test(said) && !/帮|你|今天/.test(said)) return say(`要把${fieldOf(blank.title)}写成“${said}”，请发“填 ${said}”。`);
  return say(/核对|检查|上传|文件|怎么发|粘贴/.test(said) ? SEND_FILES : LOST);
}

// 上一句说了不同意、没写理由，这一句补上。
function lateReason(said, signed) {
  const reason = /^(?:理由|原因|因为)(?:是|：|:)?\s*(.+)$/.exec(said)?.[1];
  const refused = reason && ROLES.find((role) => signed.at(-1)?.[`${role}_opinion`] === '不同意');
  return refused && !signed.at(-1).refuse_reason ? { [refused]: '不同意', reason: reason.slice(0, 200) } : null;
}

export function run(params, demos, facts) {
  const { text, parts, previous, previousParts, caseId, stage = 'upload', ...turn } = route(params, demos, facts);
  return { turn: JSON.stringify(turn), has_term: turn.kind === 'term', term: turn.term ?? '', text: text ?? '', parts: parts ?? '', previous: previous ?? '', previous_parts: previousParts ?? '', case_id: turn.kind === 'upload' ? '' : caseId ?? '', stage };
}
