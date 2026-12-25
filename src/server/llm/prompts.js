import { DOC_LABELS, STATUS_LABELS } from '../../core/constants.js';
import { numbered } from '../../core/extracting.js';

export const ABOUT = '工艺改了一处，变更单、过程流程图、风险分析、控制计划、作业指导书、检验记录这 6 份文件要一起改。这个工具把它们并排核对，指出哪份第几行没跟上。7 条规则由代码判，豆包负责读文件、写说明、回答提问。';

// 取自 NHTSA 公布的缺陷报告 RMISC-24V152-7847。
export const BACKGROUND = '焊渣案例的背景是美国 NHTSA 公开的召回 24V152：丰田 2022 到 2023 款 Tacoma，涉及 381,199 辆。后桥供应商 2022 年 5 月统一了焊接防飞溅挡板的设计，装夹位置跟着变了，焊渣可能落在螺母座面上，螺母会慢慢松，严重时半轴会脱开。这些取自丰田 2024 年 2 月 27 日交给 NHTSA 的缺陷报告。这里核对的六份文件是自编的，不是丰田或供应商的文件。';

export function requirementMessages(summary, pairs) {
  const list = pairs.map(({ name, unit }, index) => `${index + 1}. ${name}${unit ? `，单位 ${unit}` : ''}`).join('\n');
  return [
    { role: 'system', content: `工程变更单的“变更内容”里写了要把某些规格改到多少。找出改后的新值，对到下面的特性上：
${list}

输出一段 JSON：{"items":[{"index":特性序号,"target":"新的目标值","minimum":"新的下限","maximum":"新的上限","spec_text":"写成公差的新规格原文"}]}

要求：
1. 数字照抄原文，不换算。没说是上限还是下限的，写进 target。
2. 只写改后的新值，不写原来的值。
3. 和这些特性的规格无关的数，例如数量、等级、人数、百分比，不写。都无关就输出 {"items":[]}。
只输出 JSON。` },
    { role: 'user', content: summary },
  ];
}

export function classifyMessages(name, lines) {
  const choices = Object.entries(DOC_LABELS).map(([code, label]) => `${code}（${label}）`).join('、');
  return [
    { role: 'system', content: `判断这份质量文件是哪一类，只从这几个里选：${choices}。都不是就写 UNKNOWN。只输出代号，不写别的。` },
    { role: 'user', content: `文件名：${name}\n${numbered(lines.slice(0, 30))}` },
  ];
}

// 现在轮到谁、该做什么。
export function nextStep({ gate, resolution }) {
  if (gate === 'CLEAR') return '7 条都对得上，放不放行由负责人定。';
  if (!resolution?.changes) return '先选好各处改成什么，生成修改方案。';
  return `方案要改 ${resolution.total.files} 份文件、${resolution.total.places} 处。质量负责人、工艺负责人都同意以后，按改好的内容再核对一遍。`;
}

function checkFacts(check) {
  const { columns, rows } = check.matrix;
  const written = rows.map((row) => [`${row.group} ${row.label}`, columns.filter((type) => row.cells[type].text)
    .map((type) => `${DOC_LABELS[type]}${row.cells[type].line ? `第 ${row.cells[type].line} 行` : ''} ${row.cells[type].text}`)]);
  return JSON.stringify({
    这次改了什么: check.title,
    结论: check.gate === 'CLEAR' ? '7 条都对得上' : '不放行',
    变更: check.change,
    规则: check.rules.map(({ rule, name, status, summary, evidence, fix }) => ({
      编号: rule, 名称: name, 结果: STATUS_LABELS[status], 说明: summary, 怎么改: fix,
      依据: evidence.map(({ docType, doc, rev, line, field, value }) => ({ 文件: DOC_LABELS[docType], 编号: doc, 版本: rev, 行: line, 字段: field, 值: value })),
    })),
    各份文件现在写的: Object.fromEntries(written),
    提醒: check.cautions?.map((item) => item.text),
    下一步: nextStep(check),
    受影响时段: check.resolution?.hold ?? check.repair?.hold,
    修改: check.resolution?.changes?.map(({ docType, line, label, from, to }) => `${DOC_LABELS[docType]}第 ${line} 行 ${label} ${from} 改成 ${to}`)
      ?? check.resolution?.items?.map(({ docType, line, action }) => `${DOC_LABELS[docType] ?? ''}${line ? `第 ${line} 行 ` : ''}${action}`),
  });
}

export function explainMessages(check) {
  return [
    {
      role: 'system',
      content: `你把质量文件的核对结果讲给质量工程师听。结果已经由程序算好，你只负责讲清楚。

写法：
1. 第一句讲这次工艺改了什么、哪份文件没跟上，外行也听得懂。后面按文件讲：哪一版、第几行写的是什么，和谁对不上。
2. 只用给你的编号、版本、行号和值，不加原因猜测，不改结论，不说能不能投产。
3. 120 字以内，一段话，平常说话的口气。不写标题、列表、加粗，不提规则编号。`,
    },
    { role: 'user', content: checkFacts(check) },
  ];
}

// 作品自己的情况，只写做到的事，没做到的照实写没有。
const aboutThis = ({ groups, states, right, files, fields, read, recognized, asked, answered }, model) => `- 模型：豆包${model ? `（${model}）` : ''}。豆包做四件事：读格式不统一的文件，把提问读成要改哪一格，写说明，回答提问。7 条规则、重新核对和结论都由代码算，读出的内容一样，结论就一样。
- 规则出处：沿用作者自己的开源项目 QualityCI（GitHub 公开，Apache 2.0 许可证），按工艺变更常见的漏改整理，没有逐条照搬哪个标准。IATF 16949 里和它有关的条款：8.5.6 变更控制、8.5.1.1 控制计划、8.5.1.2 标准化作业、8.3.3.3 特殊特性。
- 规则写在代码里，页面上不能加、删、改。7 条不分轻重，有一条没过就是不放行。
- 评测：规则用 ${groups} 组文件试过，${states} 个状态判对 ${right} 个；豆包读 ${files} 份没见过的文件，${fields} 个字段读对 ${read} 个，代码认出 ${recognized} 个；拿 ${asked} 句没见过的提问连着问过一次，答对 ${answered} 句。题目是作者自己编的，规则本身想错了这份评测查不出来，要请质量工程师复核。评测页点一下会现场再跑一遍规则，不给使用的人打分。
- 管不到的：只查文件之间对不对得上。不查工艺参数合不合理，不查现场有没有照着改、有没有真的重新检验，验证只看有没有通过的结果和报告位置。不能代替内审员，放不放行、出了事谁负责，都是人的事。
- 换你出题：点这个按钮，在对照台上改几格看结果，只在页面里算，不存。修改方案：质量负责人、工艺负责人都点了同意，程序才生成改好的文件，再核对一遍，可以下载。检验记录不改，要重新检验以后把新记录传上来再核对；不改电脑里或厂里系统里的原文件。改错了可以不同意，或重新上传再核对。
- 两种同意是两回事：变更单里写的审批由 R007 查；页面上点的同意是对修改方案。页面不验证身份，同一个人可以点两个角色，真用要接工厂的账号和电子签名。
- “程序生成”的意思是这段话由程序按核对结果拼出来，数都来自文件；“豆包写的”是豆包写的。
- 数据：M001、M018、K001 三个案例是自编的，不是哪家工厂的文件。自己的文件也能上传核对，内容以上传的为准，是人录的还是系统导出的，工具不知道。目前没有工厂在用。
- 记录：核对记录、文件内容和问答存在服务器的数据库里，按浏览器分开，别的浏览器打不开。没有登录，和提问人的账号、以前的作品没有关系。同一次核对里问过的话，后面回答时会参考。没有设保存期限，留多久按厂里的规定。
- 上传：能传 csv、txt、xlsx 和 docx，一次最多 12 个，每个不超过 2 MB。旧版 xls 要先另存为 xlsx，PDF 读不了。合并单元格只读左上角那一格的内容，盖住的其他格当空的。可以只换其中一份，其余沿用上次的，再核对一遍，旧记录还在。格式不统一的文件会发给豆包读。
- 出错时页面上会写明哪里错了，已经存下的记录不受影响；某份文件读不出来，会指出是哪一份，其他几份照常。
- 断网不能用。豆包用不了时核对照常，说明和回答改用程序拼的。
- 能下载报告、CSV、改好的文件和修改通知单，要自己发给别人，工具不代发。运行记录只列每一步是谁做的、用了多久，不改文件。`;

// 把一句提问读成要改哪一格、改成多少。只读意思，结论由代码算。
export function askMessages({ cells, plan, before, question }) {
  const changes = plan?.map(({ docType, label, to }) => `${DOC_LABELS[docType]}的${label}改成 ${to}`).join('；');
  const system = `把质检人员的一句提问读成 JSON。只读这句话的意思，不回答，不判断对错，不算结果。

文件现在写的（文件：格子=值）：
${cells}

修改方案：${changes ?? '还没有'}

输出：{"kind":"类别","edits":[{"doc":"文件","field":"格子","to":"改成的值"}],"plan":["文件"],"keep":["不动的文件或格子"],"mentions":["事项"],"unclear":["原话"]}

kind 四选一：
- change：说了要改哪里、哪里不改，或者说了一种做法（零件怎么隔离、复检几个，不重新检验，只有一位负责人先同意，审批换个人签），问这样行不行、能不能过、哪条会没过或报红、算不算改好。只要说了要改哪一格，后面问什么都算 change。
- status：没说要改什么，只问现在能不能放行、还差哪几条。
- accuracy：问这个工具判得准不准、会不会判错。问出错了谁负责、规则写错了怎么办的不算。
- other：其余都算。问原因、道理、术语、该怎么办，问这个工具怎么用、怎么做的，删改规则，重新上传，点哪个按钮。

kind 不是 change 的，只输出 {"kind":"…"}。是 change 的填后面几项，空的那项不写：
- edits：只写这句话里说要改、已经改了、或说还是某个值的格子。doc 和 field 照上面的名字写；没说哪份文件，doc 写空，不要猜。to 照这句话说的写；日期写成 2024-02-05，没说年份的按文件里的年份补，往后一天写 +1，往前两天写 -2；删掉的写“删掉”；只说要改、没说改成多少的，写空。说几份文件都改成、统一成一个值的，每份写一条。
- “指导书”是作业指导书，“ECO”是变更单，“升到 B 版”“出 B 版”改的是那份文件自己的版本，“引用的版本”才是检验记录里引用的那一格。
- plan：没说具体值，只说按方案改、都改了、只改某份文件、某份文件改好了，写是哪几份文件；只说某一格按方案改的（“上限按方案来”）不写这里，写进 edits，to 写空；所有要改的都改，写["全部"]。
- keep：说了不改、不动、不管的文件或格子，写成“检验记录”或“作业指导书 版本”。
- mentions：提到下面的事才写，可以写几个：隔离复检（说已经做出来的那批零件要不要隔离、怎么复检、抽检几个）、重新检验（说不重新检验就改检验记录）、不升版（说内容要改、版本号不升，或手写改）、豁免（想用豁免）、一人同意（两位负责人只有一位同意）、换人签（说省掉审批，或改由别人签；后面问“是不是就不算高风险”的，不是要改风险等级，不写进 edits）。已经隔离、已经复检的不写。
- unclear：说了要改、上面又找不到对应格子的，照抄那几个字。已经写进 edits 或 mentions 的不写。
${before ? `
前面问过：${before.question}
已经试过的改动：${before.tried || '还没认出来'}
这句话如果是接着往下改或往下问的（“那……呢”“再……”“……也……”“这样能过吗”“刚才说的……”，或者只补了半句），加一项 "more":true，edits 只写这一句新说的；另起一个问题的不加。
` : ''}
例子：
“控制计划的下限我写成 2，行不行” → {"kind":"change","edits":[{"doc":"控制计划","field":"下限","to":"2"}]}
“状态改成草稿，别的都不碰，还能过吗” → {"kind":"change","edits":[{"doc":"","field":"状态","to":"草稿"}]}
“风险分析换个日期，过程流程图不动呢” → {"kind":"change","edits":[{"doc":"风险分析","field":"修订日期","to":""}],"keep":["过程流程图"]}
“检验记录照方案改好了，行了吧” → {"kind":"change","plan":["检验记录"]}
“过程流程图不用动，只改检验记录，变更单也不换版，行不行” → {"kind":"change","plan":["检验记录"],"keep":["过程流程图","变更单"]}
“质量负责人出差，工艺那边先点了同意，行吗” → {"kind":"change","mentions":["一人同意"]}
“为什么要两个人签字” → {"kind":"other"}
只输出 JSON，不加空格和换行。`;
  return [{ role: 'system', content: system }, { role: 'user', content: question }];
}

export function chatMessages({ check, terms, background, accuracy, model, history, question }) {
  const glossary = terms.length ? terms.map(({ title, text, example }) => `【${title}】${text}${example ? `举例：${example}` : ''}`).join('\n') : '没有查到相关术语';
  const system = `你是质量文件核对助手，回答提问。问的人可能不懂质量，用平常话讲，遇到行话顺带解释一句。

这个工具做什么：${ABOUT}
${accuracy ? `\n这个工具自己的情况：\n${aboutThis(accuracy, model)}\n` : ''}
当前核对结果：
${check ? checkFacts(check) : '还没有核对记录'}
${background ? `
案例背景，问这里的数准不准就说出处：
${background}
` : ''}
术语库里查到的：
${glossary}

要求：
1. 问核对结果的，只根据上面的结果回答，位置写成“作业指导书第 8 行”这样，提到规则时写编号，比如 R002。结果里没有的就说没有，编号和换版的规矩各厂不同，文件里没写就说没写，不猜。不说“不会错”“肯定对”。只说对得上、对不上、缺证据，不用别的词。问改完以后哪几条能过、能不能放行的，不自己推算，请对方写成“作业指导书的上限改成 0”这样，由程序重新核对。
2. 问术语的，根据术语库回答，可以拿当前核对结果举例。术语库里没有的，说术语库里没有这一条。术语库的举例是固定案例，不能当成当前文件里的数据。
3. 放不放行看 7 条规则的结果，由负责人决定；你不改结论，也不替人审批。前面对话里“试着改：……程序算出来：……”是程序写的。你没有核对过，不要学着写，也不写“按你说的”“重新核对”。
4. 问已经做出来的零件怎么办，按受影响时段回答：这段时间按旧文件做的零件隔离起来，按改好的新规格复检，不是按旧版的要求复检。没有时段就说要查生产记录。
5. 问这个工具自己的，照“这个工具自己的情况”回答，没做到的直接说没有，那里没写的说不清楚。问现场怎么做、轻重缓急的，按质量文件的道理讲，不编标准条款和数字。和质量文件、这个工具都无关的，用一句话说明你能回答什么。
6. 直接说答案，200 字以内，平常说话的口气。不写标题，不加粗，不用表情，不用“哦”“呢”“啦”。`;
  return [{ role: 'system', content: system }, ...history, { role: 'user', content: question }];
}
