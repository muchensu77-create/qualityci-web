import { DOC_LABELS, STATUS_LABELS } from '../../core/constants.js';
import { describeCheck, searchTerms } from '../../core/describe.js';
import { spaced } from '../../core/normalize.js';
import { evaluateCase } from '../../core/check.js';
import { applyResolution } from '../../core/resolve.js';
import { describeBreaks, describeStatus } from '../../core/breaks.js';
import { answerReading } from '../../core/asked.js';
import {
  askPartOfPlan, asksPlan, askWhatIf, describePlan, describeWhatIf, isPlainEdit, lookUp, mentionedType, REFUSAL, refuse, triesChange,
} from '../../core/whatif.js';
import { readQuestion } from './ask.js';
import { ABOUT, BACKGROUND, chatMessages, explainMessages, nextStep } from './prompts.js';

// 先开始生成，用不用后面再定；不用时 stop 掉。
function ahead(stream) {
  const iterator = stream[Symbol.asyncIterator]();
  const first = iterator.next();
  first.catch(() => {});
  return {
    stop: () => { iterator.return().catch(() => {}); },
    async* [Symbol.asyncIterator]() {
      for (let item = await first; !item.done; item = await iterator.next()) yield item.value;
    },
  };
}

// 豆包学着程序的口气说核对过了，这一段不能用。
const PRETENDS = /按你说的：|重新核对，|程序算出来|没有重算/;

// 豆包没回、只回了半句，或者冒充程序的结论时，整段换成代码拼的文字；by 记下最后是谁写的。
function speak(stream, { signal }, fallback, instead = fallback) {
  const reply = {
    by: 'doubao',
    async* parts() {
      let written = '';
      try {
        for await (const text of stream) {
          written += text;
          if (PRETENDS.test(written)) break;
          yield { text };
        }
        if (written && !PRETENDS.test(written)) return;
      } catch {
        if (signal?.aborted) return;
      }
      reply.by = 'code';
      yield { text: PRETENDS.test(written) ? instead : fallback, replace: true };
    },
  };
  return reply;
}

const say = (text) => ({ by: 'code', async* parts() { yield { text }; } });

export function explainCheck(check, { llm, ...options }) {
  return speak(llm.stream(explainMessages(check), { ...options, temperature: 0.2 }), options, describeCheck(check));
}

const ASKS_TERM = /什么是|是什么|什么意思|干什么|要写什么|写全|怎么写/;
const ASKS_RESULT = /放行|哪份|哪条|哪几|哪里(?:错|不|没)|为什么|怎么改|先改|对不上|冲突|没过|核对结果|原因|错/;
const ASKS_PARTS = /已经做|做出来|做了多少|这批|零件|围堵|隔离/;
const ASKS_RECALL = /召回|万辆|哪款车|车型|丰田|真实案例/;
const ASKS_MODEL = /豆包|大模型|智能体|AI/i;
const ASKS_NEXT = /下一步|接下来|该做什么|谁来?(?:签|批|定)|几份文件|几处/;
const ASKS_TOOL = /(?:系统|工具|网站|网页|软件|这个).*(?:干嘛|干什么|做什么|有什么用|怎么用)|QualityCI/i;
const ASKS_STATUS = /放行|过不了|过不去|没过|过了[吗没]|能过|都过|还差|还剩|问题/;
const ASKS_OTHER = /为什么|为啥|凭什么|依据|轻重|出什么问题|规则.*(?:写错|逻辑|本身)|原因|谁|怎么|如果|要是|假如|意思|是什么|什么是|改|换|重做/;
const ASKS_ACCURACY = /准不准|准吗|准确率|多准|会不会(?:判|出|搞|算|读)?错|会不会漏|漏判|漏报|(?<!就)(?:判|读|算|出)错|看走眼|(?<!别)(?:瞎编|胡编)|靠得住|靠不住|(?:系统|工具|程序|豆包|AI|你|结果|结论|核对).*(?:准确|靠谱|可靠|可信|信得过|出错|判错|误判)/i;
const ASKS_RELEASE = /(?:能|可以|就).{0,3}放行|能过|过得了/;
const ASKS_BLAME = /担责|负责|兜底|规则.*(?:写错|逻辑)/;
const OFF_TOPIC = '我只回答核对结果和质量文件的术语。';

function answerAboutParts({ resolution, repair }) {
  const hold = resolution?.hold ?? repair?.hold;
  if (!hold) return '这次没算出要隔离的时段，做了多少件要查生产记录。';
  return `${hold.from} 变更批准，${hold.to} 才换版，这期间按旧文件做的零件要隔离，按改好的规格复检。做了多少件，按这两个日期查生产记录。`;
}

function answerAboutModel({ steps = [] }) {
  const done = steps.filter((step) => step.by === 'doubao').map((step) => step.name);
  return `这次核对里，豆包做的是${[...done, '写说明', '回答提问'].join('、')}。7 条规则都由代码判，豆包不参与。`;
}

function answerAboutRules(check, question) {
  const [id] = /R00[1-7]/.exec(question.toUpperCase()) ?? [];
  const one = check.rules.find((item) => item.rule === id);
  if (one) return `${one.rule} ${STATUS_LABELS[one.status]}。${one.summary}${one.status === 'PASS' ? '' : one.fix}`;
  const type = mentionedType(question);
  if (!type && !ASKS_RESULT.test(question)) return null;
  const failed = check.rules.filter((item) => item.status !== 'PASS');
  const related = type ? failed.filter((item) => item.evidence.some((entry) => entry.docType === type)) : failed;
  if (!failed.length) return describeCheck(check);
  if (!related.length) return spaced(`${DOC_LABELS[type]}没有对不上的地方。`);
  return related.map((item) => `${item.summary}${item.fix}`).join('\n');
}

function answerAboutCheck(check, question) {
  if (ASKS_RECALL.test(question)) return check.stage === 'upload' ? '这次核对的文件里没有写召回。' : BACKGROUND;
  if (ASKS_MODEL.test(question)) return answerAboutModel(check);
  if (ASKS_NEXT.test(question)) return nextStep(check);
  if (ASKS_PARTS.test(question)) return answerAboutParts(check);
  return lookUp(check, question) ?? answerAboutRules(check, question);
}

function answerWithoutModel({ check, terms, question }) {
  const [term] = terms;
  if (ASKS_TOOL.test(question)) return ABOUT;
  if (term && ASKS_TERM.test(question)) return `${term.text}${term.example ?? ''}`;
  return (check && answerAboutCheck(check, question)) ?? (term ? `${term.text}${term.example ?? ''}` : OFF_TOPIC);
}

// 准不准，只报跑出来的数。
function answerAboutAccuracy({ groups, states, right, files, fields, read, recognized, asked, answered }) {
  return `7 条规则由代码判，${groups} 组文件、${states} 个状态，判对 ${right} 个。豆包读文件，${files} 份没见过的只跑一遍，${fields} 个字段读对 ${read} 个，代码当时认出 ${recognized} 个，后来又补了几种写法。问答拿 ${asked} 句没见过的连着问过一次，答对 ${answered} 句。说不准的留空让人填。发现不对，点行号看原文，在试改里改过来重新核对；方案要两位负责人都同意才执行。评测页可以现场把规则再跑一遍，也列着豆包最近一次读文件的结果。`;
}

// 现在能不能放行、还差哪几条，代码按当前结果直接答。
function answerAboutStatus(check, question) {
  const [rule] = /R00[1-7]/.exec(question.toUpperCase()) ?? [];
  const asked = check.rules.find((item) => item.rule === rule);
  if (asked) return `${asked.rule} ${STATUS_LABELS[asked.status]}。${asked.summary}`;
  const type = mentionedType(question);
  if (type) {
    const breaks = describeBreaks(check).filter((item) => item.docType === type);
    if (!breaks.length) return `${DOC_LABELS[type]}没有对不上的地方。`;
    const places = breaks.slice(0, 6).map((item) => `${item.text}${item.line ? `（${DOC_LABELS[type]}第 ${item.line} 行）` : ''}`).join('；');
    return spaced(`${DOC_LABELS[type]}有 ${breaks.length} 处对不上：${places}。`);
  }
  const next = check.gate === 'BLOCK' && check.resolution?.changes && /同意|负责人/.test(question) ? '两位负责人在这里同意方案以后，会按改好的内容再核对一遍。' : '';
  return `${describeStatus(check)}${next}`;
}

const asksStatus = (question) => ASKS_STATUS.test(question) && !ASKS_OTHER.test(question);

// 程序挡回去的问答不给豆包看，程序算的换个写法，免得它照着学。
const retold = (text) => text.replace('按你说的：', '试着改：').replace('重新核对，', '程序算出来：');
function forDoubao(history) {
  return history.filter((item, i) => !(item.role === 'assistant' && REFUSAL.test(item.content)) && !(item.role === 'user' && REFUSAL.test(history[i + 1]?.content ?? '')))
    .map(({ role, content }) => ({ role, content: role === 'assistant' ? retold(content) : content }));
}

// 术语的举例写的是 M001 的数，核对别的文件时不带，免得被当成当前数据。
const withoutExample = ({ example, ...term }) => term;

// 豆包读不了问句时，按句式认；改了以后还有哪几条没过，由代码重新核对后回答。
function answerByPattern({ check, caseData, accuracy, question }) {
  if (accuracy && ASKS_ACCURACY.test(question) && !ASKS_RECALL.test(question) && !ASKS_BLAME.test(question) && !(caseData && mentionedType(question))) return answerAboutAccuracy(accuracy);
  if (!caseData) return null;
  const whatIf = askWhatIf(caseData, question);
  if (whatIf?.edits.length) return describeWhatIf(whatIf);
  const tries = triesChange(question);
  if (check.gate === 'CLEAR' && tries) return '现在 7 条都对得上，没有要改的地方。';
  const { changes, total } = check.resolution ?? {};
  const part = changes ? askPartOfPlan(caseData, question, changes) : null;
  if (part) return part;
  if (check.gate === 'BLOCK' && asksPlan(question)) {
    if (!changes) return '还没有生成方案，先在方案里选好改成什么。';
    const hold = ASKS_PARTS.test(question) ? answerAboutParts(check) : '';
    return `${describePlan(evaluateCase(applyResolution(caseData, {}, { changes }).case), total, changes)}${hold}`;
  }
  if (whatIf) return describeWhatIf(whatIf);
  if (tries) return refuse(question, check);
  return asksStatus(question) ? answerAboutStatus(check, question) : null;
}

// 写法规整的改动、只问现在能不能放行的短句，代码直接认得，不用等豆包读。
function answerPlainly({ check, caseData, question }) {
  if (isPlainEdit(question)) {
    const whatIf = askWhatIf(caseData, question);
    if (whatIf?.edits.length && !whatIf.missed.length) return { text: describeWhatIf(whatIf), tried: whatIf.tried };
  }
  const short = question.length <= 20 && !/[,，、；;]/.test(question);
  const plain = short && ![MAY_CHANGE, ASKS_ACCURACY].some((pattern) => pattern.test(question)) && asksStatus(question);
  return plain ? { text: answerAboutStatus(check, question) } : null;
}

const MAY_CHANGE = /改|换|退|补|重做|重新|升|降|调|撤|删|去掉|挪|推迟|提前|往后|往前|不动|别动|不管|不签|先签|同意|豁免|隔离|抽检|如果|要是|假如|假设|万一/;

// 前面三问里最近一次试过的改动，这一句可能接着往下改。
function lastTry(history) {
  const recent = history.slice(-6);
  const at = recent.findLastIndex((item) => item.tried);
  return at > 0 ? { question: recent[at - 1].content, tried: recent[at].tried } : null;
}

// 先定这一句由谁答：要改动的、问现状的、问准不准的由代码答，其余交给豆包。
// 返回 text 就是代码答了；返回 reading 就是要等豆包读完问句才知道。
function sortOut(context, options) {
  const { check, caseData, history, question } = context;
  if (!caseData) return { text: answerByPattern(context) };
  const before = lastTry(history);
  const plain = before ? null : answerPlainly(context);
  if (plain) return plain;
  if (!before && ASKS_TERM.test(question) && !MAY_CHANGE.test(question)) return { text: null };
  return { before, reading: readQuestion({ check, caseData, before, question }, options) };
}

async function answerByReading(context, { before, reading: pending }) {
  const { check, caseData, accuracy, question } = context;
  const reading = await pending;
  if (!reading) return { text: answerByPattern(context) };
  // 接着上一句问“这样能放行了吗”，说的是改完以后；问零件复检了能不能放行，也由代码答。
  const asksPass = reading.kind === 'status' || (reading.kind === 'other' && ASKS_RELEASE.test(question) && !ASKS_OTHER.test(question));
  const goesOn = before?.tried.length > 0 && (reading.more || /这样|这么|改完|改了/.test(question));
  if (reading.kind === 'change' || (asksPass && (goesOn || /隔离|复检/.test(question)))) {
    const more = reading.more || (asksPass && goesOn);
    const said = [more ? before?.question : null, question].filter(Boolean).join('\n');
    const answer = answerReading(caseData, check, said, { ...reading, more }, before?.tried) ?? { text: refuse(question, check), tried: before?.tried ?? [] };
    return { ...answer, read: true };
  }
  if (reading.kind === 'status') return { text: answerAboutStatus(check, question) };
  return { text: reading.kind === 'accuracy' && accuracy ? answerAboutAccuracy(accuracy) : null };
}

const USED_UP = '豆包次数用完了，这句按固定说法认的。';

// reply.read 为真时，问句是豆包读的，结论是代码算的；reply.tried 是这次试过的改动，存着给下一句用。
export function answerQuestion(context, { llm, model, limited = () => false, ...options }) {
  const { check, glossary, accuracy, history, question } = context;
  const reply = {
    by: 'code', read: false, tried: null, terms: [],
    async* parts() {
      const sorted = sortOut(context, { llm, ...options });
      if (sorted.text) {
        reply.tried = sorted.tried ?? null;
        yield { text: sorted.text };
        return;
      }
      const found = searchTerms(question, glossary);
      reply.terms = check && check.stage === 'upload' ? found.map(withoutExample) : found;
      // 没问到召回就不给背景，免得被说成当前文件的后果。
      const background = check && check.stage !== 'upload' && ASKS_RECALL.test(question) ? BACKGROUND : null;
      const messages = chatMessages({ check, terms: reply.terms, background, accuracy, model, history: forDoubao(history), question });
      const write = () => llm.stream(messages, { ...options, temperature: 0.3 });
      // 多半不是问改动的，读问句的同时就开始写回答，省得等两轮。
      const started = sorted.reading && !triesChange(question) ? ahead(write()) : null;
      if (sorted.reading) {
        const { text, read = false, tried = null } = await answerByReading(context, sorted);
        if (text) {
          started?.stop();
          Object.assign(reply, { read, tried, terms: [] });
          yield { text };
          if (limited()) yield { text: `\n${USED_UP}` };
          return;
        }
      }
      const spoken = speak(started ?? write(), options, answerWithoutModel({ check, terms: reply.terms, question }), check ? refuse(question, check) : OFF_TOPIC);
      yield* spoken.parts();
      reply.by = spoken.by;
      if (limited()) yield { text: `\n${USED_UP}` };
    },
  };
  return { reply };
}
