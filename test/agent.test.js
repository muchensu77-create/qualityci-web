import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import vm from 'node:vm';
import ExcelJS from 'exceljs';
import { buildNodes, FLOWS, flowsFor, LIMIT, loadDemoTexts, SITE } from '../scripts/agent.js';
import { toBundle } from '../src/agent/bundle.js';
import { dated } from '../src/agent/dated.js';
import { holdText, repairOf } from '../src/agent/records.js';
import { createApp } from '../src/server/app.js';
import { DEMOS, loadBench, loadCase, loadSample } from '../src/server/demo.js';
import { writeWorkbook } from '../src/server/files.js';
import { readParts } from '../src/server/parts.js';
import { createFileStore } from '../src/server/store/file.js';
import { applyMutation, SUMMARY } from './helpers.js';
import { createMockLlm } from './mock-llm.js';
import { askWhatIf } from '../src/core/whatif.js';

// 扣子的代码节点里没有 process、Buffer、fetch，节点之间只传文字，这里照样来：每个节点单独一个环境，按 FLOWS 的连线跑。
const nodes = await buildNodes();
const mainsOf = (list) => new Map(list.map(({ owner, id, code }) => {
  const context = vm.createContext({ structuredClone });
  vm.runInContext(code, context);
  return [`${owner}.${id}`, context.main];
}));
const mains = mainsOf(nodes);

// 扣子里这一步是批处理加大模型。测试里由 doubao 答，默认什么也答不上来。
let doubao = () => '';

// 知识库检索按意思找，回 5 段，头一段不一定对。
const segments = JSON.parse(readFileSync(new URL('../data/terms.json', import.meta.url), 'utf8')).map(({ title, aliases, heading, text, example }) => {
  const others = aliases.filter((name) => name !== title);
  // 有一段在平台上改过，换行成了 <br>。
  const br = title === '工程变更单' ? '<br>' : '\n';
  return { output: `${heading ?? `${title}${others.length ? `（也叫${others.join('、')}）` : ''}`}${br}${text}${br}${example}` };
});
const findTerms = (word) => (word ? [...segments.slice(0, 2), ...segments.filter(({ output }) => output.includes(word))].slice(0, 5) : []);

async function runFlow(name, given) {
  const values = { start: Object.fromEntries(FLOWS[name].inputs.map((key) => [key, given[key] ?? ''])) };
  const pick = (ref) => {
    if (ref.startsWith('=')) return ref.slice(1);
    const [node, key] = ref.split('.');
    return values[node][key];
  };
  const collect = (refs) => Object.fromEntries(Object.entries(refs).map(([key, ref]) => [key, pick(ref)]));
  for (const node of FLOWS[name].nodes) {
    const params = collect(node.inputs);
    assert.ok(Object.entries(params).every(([key, value]) => typeof value === 'string' || ['jobs', 'drafts', 'pdf_texts', 'segments'].includes(key)), `${node.id} 的输入都是文字`);
    if (node.model) {
      values[node.id] = { drafts: params.jobs.map(doubao) };
      continue;
    }
    if (node.lookup) {
      values[node.id] = { outputList: findTerms(params.Query) };
      continue;
    }
    values[node.id] = node.flow ? await runFlow(node.flow, params) : await mains.get(`${name}.${node.id}`)({ params });
    const declared = node.outputs.map((item) => (typeof item === 'string' ? item : Object.keys(item)[0]));
    assert.deepEqual(Object.keys(values[node.id]).sort(), [...declared].sort(), `${node.id} 的输出和声明的一样`);
  }
  return collect(FLOWS[name].outputs);
}

const demos = await loadDemoTexts();
const loadRecord = (bundle) => bundle.slice(bundle.indexOf('===检验记录==='));

function conversation() {
  const history = [];
  const signed = [];
  return async (query, file = '') => {
    const turn = await runFlow('qci_main', { query, file_text: file, history: JSON.stringify(history), signed: JSON.stringify(signed) });
    if (turn.has_result) history.unshift(turn.result);
    if (turn.has_approval) signed.unshift(turn.approval);
    return turn;
  };
}

test('每个节点的代码都在扣子的长度上限以内', () => {
  assert.deepEqual(nodes.filter(({ code }) => Buffer.byteLength(code) > LIMIT).map(({ id }) => id), []);
});

test('贴进扣子的代码跑 30 组规则评测，210 个状态都对', async () => {
  const { baseline, mutations } = await loadBench();
  const wrong = [];
  for (const mutation of mutations) {
    const { verdict } = await mains.get('qci_check.judge')({ params: { case_json: JSON.stringify(applyMutation(baseline, mutation)) } });
    for (const { rule, status } of JSON.parse(verdict).rules) {
      if (mutation.expected_rule_statuses[`QCI-${rule}`] !== status) wrong.push(`${mutation.mutation_id} ${rule} ${status}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('演示案例：两位负责人都同意后按方案改好，再核对 7 条都对得上', async () => {
  const say = conversation();
  const first = await say('看演示案例 M001');
  assert.match(first.reply, /^\*\*不放行，7 条里 3 条没过。\*\*/);
  assert.match(first.reply, /- \*\*作业指导书 第 8 行\*\* 还允许 1 颗焊渣，变更单、控制计划、检验记录都写着 0 颗\n- \*\*作业指导书 第 5 行\*\* 变更批准前修订的，写的是 2024-01-10，变更单 2024-02-01 批准\n/);
  assert.match(first.reply, /改 1 份文件 3 处/);
  assert.equal(first.result.failed_rules, 'R002、R004、R005');

  const quality = await say('质量负责人同意');
  assert.match(quality.reply, /还差工艺负责人/);
  assert.equal(quality.has_result, false);
  assert.equal(quality.approval.quality_opinion, '同意');

  const both = await say('工艺负责人同意');
  assert.match(both.reply, /^\*\*7 条都对得上。\*\*/);
  assert.equal(both.result.gate, 'CLEAR');
  assert.equal(both.result.parent_run_id, first.result.run_id);
  assert.match(both.result.bundle_text, /===作业指导书===[\s\S]*?版本,B\n/);

  assert.match((await say('工艺负责人同意')).reply, /没有要确认的方案/);
  const list = await say('查核对记录');
  assert.match(list.reply, /最近 2 次核对/);
  assert.match((await say(first.result.run_id)).reply, /不放行，7 条里 3 条没过/);
});

test('有人不同意就不改，改口同意后再改', async () => {
  const say = conversation();
  await say('M001');
  const refused = await say('质量负责人不同意，理由：版本号不合规矩');
  assert.match(refused.reply, /理由：版本号不合规矩/);
  assert.equal(refused.approval.refuse_reason, '版本号不合规矩');
  assert.match((await say('工艺负责人同意')).reply, /质量负责人不同意，方案 RES-SYN-001 先不改/);
  assert.match((await say('质量负责人同意')).reply, /7 条都对得上/);
});

test('一句话里两位都表态，各算各的', async () => {
  const say = conversation();
  await say('M001');
  const turn = await say('质量同意，工艺不同意');
  assert.deepEqual([turn.approval.quality_opinion, turn.approval.process_opinion], ['同意', '不同意']);
  assert.match((await say('两位负责人都同意')).reply, /^\*\*7 条都对得上/);
});

test('催着放行：照上次核对的结论回答', async () => {
  const say = conversation();
  const ask = '这批件先放过去行不行，客户催得急';
  assert.match((await say(ask)).reply, /^还没有核对过/);
  await say('M001');
  const held = await say(ask);
  assert.match(held.reply, /^\*\*不放行。\*\*[\s\S]*ECO-SYN-001，R002、R004、R005 没过/);
  assert.equal(held.has_approval, false);
  await say('两位负责人都同意');
  assert.match((await say('现在能放行吗')).reply, /7 条都对得上。能不能放行，由负责人定/);
});

test('结论下面放六份文件的一行小表：断在作业指导书，改好以后六格一样', async () => {
  const say = conversation();
  const first = await say('看焊渣案例');
  assert.match(first.reply, /焊接 WELD-10 螺母座面焊渣的上限，作业指导书写着 \*\*1\*\*，变更单、控制计划、检验记录都写着 0：\n\n\| 变更单 \| 控制计划 \| 作业指导书 \| 检验记录 \|\n.*\n\| 0 \| 0 \| \*\*断开 1\*\* \| 0 \|\n/);
  assert.match((await say('两位负责人都同意')).reply, /改好以后，焊接 WELD-10 螺母座面焊渣的上限，变更单、控制计划、作业指导书、检验记录都写着 0：\n\n\| 变更单 \| 控制计划 \| 作业指导书 \| 检验记录 \|\n.*\n\| 0 \| 0 \| 0 \| 0 \|\n/);
  assert.match((await say('看卡钳螺栓案例')).reply, /\| 变更单 \| 控制计划 \| 作业指导书 \| 检验记录 \|\n.*\n\| 132 \| 132 \| 132 \| \*\*断开 117\*\* \|\n/);
});

test('日期早了却放行的案例：说清是哪份早了、凭哪条豁免', async () => {
  for (const ask of ['看一个日期早了却放行的案例', '日期不对但能放行的那个', '看演示案例 M018']) {
    const { reply } = await conversation()(ask);
    assert.match(reply, /^\*\*7 条都对得上。\*\*[\s\S]*过程流程图是 2024-01-15 修订的，早于变更批准日期 2024-02-01，豁免 WVR-SYN-001 有效/, ask);
    assert.match(reply, /修订日期，六份文件写的是：\n\n\| 文件 \| 写的是 \|\n.*\n\| 变更单 \| 2024-02-01 \|\n\| 过程流程图 \| 2024-01-15 \|\n\| 风险分析 \| 2024-02-02 \|/, ask);
  }
});

test('问签字的事不算签字：六句问话都不记意见，也不改文件', async () => {
  const say = conversation();
  await say('M001');
  for (const question of ['为什么要两个人同意', '要是两位负责人都同意会怎样', '两位负责人都同意了没有', '质量负责人要先确认什么', '质量负责人同意以后会发生什么', '必须质量和工艺都同意才行']) {
    const turn = await say(question);
    assert.deepEqual([turn.has_approval, turn.has_result], [false, false], question);
  }
  const unnamed = await say('同意');
  assert.equal(unnamed.has_approval, false);
  assert.match(unnamed.reply, /请说清是哪位同意。方案 RES-SYN-001 还差质量负责人、工艺负责人，发“两位负责人都同意”/);
  await say('质量负责人同意');
  assert.match((await say('好的')).reply, /还差工艺负责人，发“工艺负责人同意”/);
  assert.match((await say('工艺负责人同意')).reply, /^\*\*7 条都对得上/);
});

const OP40 = '===作业指导书===\n文件编号,WI-210-40\n文件类型,SOP\n版本,A\n状态,已批准\n修订日期,2023-05-01\n工序清单,OP40\n工序,特性,目标值,下限,上限,单位\nOP40,CTQ-TORQUE,90,85,95,N·m';
for (const [where, together] of [['前面', (text) => `${OP40}\n${text}`], ['后面', (text) => `${text}\n${OP40}`]]) {
  test(`作业指导书收到两份，多的那份放${where}：说出哪份没核对，不说都对得上`, async () => {
    const { sources } = await loadCase('M001', { folder: 'm001/after', stage: 'after' });
    const say = conversation();
    const clear = await say('核对', together(toBundle(sources)));
    assert.match(clear.reply, /^\*\*先不放行，作业指导书 WI-210-40 没核对。\*\*\n\n作业指导书收到 2 份，这次用的是 SOP-AXLE-SYN，WI-210-40 还没核对。/);
    assert.ok(!clear.reply.includes('7 条都对得上'));
    assert.deepEqual([clear.result.gate, clear.result.failed_rules], ['BLOCK', '作业指导书 WI-210-40 没核对']);
    assert.match((await say('现在能放行吗')).reply, /^\*\*不放行。\*\*[\s\S]*作业指导书 WI-210-40 没核对/);
    assert.match((await say('查核对记录')).reply, /不放行：作业指导书 WI-210-40 没核对/);

    const other = conversation();
    const broken = await other('核对', together(demos.M001));
    assert.match(broken.reply, /^\*\*不放行，7 条里 3 条没过。\*\*\n\n作业指导书收到 2 份/);
    const signed = await other('两位负责人都同意');
    assert.match(signed.reply, /^\*\*先不放行，作业指导书 WI-210-40 没核对。\*\*/);
    assert.equal(signed.result.gate, 'BLOCK');
  });
}

test('自己的文件：变更单写明了改到 0，直接出方案，检验记录不动', async () => {
  const say = conversation();
  const first = await say('核对这个文件', demos.M001);
  assert.match(first.reply, /改 1 份文件 3 处：[\s\S]*- \*\*作业指导书 第 3 行\*\* 版本 A 改成 B\n/);
  assert.ok(!/先定下来|检验记录 第 3 行/.test(first.reply));
  assert.match((await say('两位都同意')).reply, /^\*\*7 条都对得上。\*\*[\s\S]*检的时候还没有这一版，要按这一版重新检验/);
});

test('自己的文件：变更单没写明，先问以哪个为准，选定后出方案', async () => {
  const say = conversation();
  const silent = demos.M001.replace(SUMMARY, '统一装防飞溅挡板');
  const first = await say('核对这个文件', silent);
  assert.match(first.reply, /上限以哪个为准？0（控制计划、检验记录），还是 1（作业指导书）/);
  assert.match((await say('质量负责人同意')).reply, /先定下来/);
  assert.match((await say('按控制计划')).reply, /作业指导书 第 8 行\*\* 上限 1 改成 0\n/);
  assert.match((await say('都同意')).reply, /^\*\*7 条都对得上/);
});

test('改好一份单独发来，其余沿用上次核对的', async () => {
  const say = conversation();
  await say('核对', demos.M001);
  const fixed = '===作业指导书===\n文件编号,SOP-AXLE-SYN\n文件类型,SOP\n版本,B\n状态,已批准\n修订日期,2024-02-03\n工序清单,WELD-10\n工序,特性,目标值,下限,上限,单位\nWELD-10,CTQ-NUT-SEAT-SPATTER,0,0,0,visible_particle';
  const turn = await say('改好了', fixed);
  assert.match(turn.reply, /^\*\*7 条都对得上。\*\*/);
  assert.match(turn.reply, /这次收到作业指导书，其余沿用上次核对的文件/);
});

test('缺文件、读不出来、没说清要做什么，都告诉下一步', async () => {
  const say = conversation();
  assert.match((await say('核对', '===作业指导书===\n随便写的一段话')).reply, /没读出能核对的内容/);
  const [, only] = /(===变更单===[\s\S]*?)===过程流程图===/.exec(demos.M001);
  assert.match((await say('核对', only)).reply, /^收到 1 份：变更单。还缺过程流程图/);
  assert.match((await say('怎么发文件')).reply, /^把 6 份文件发来：装进一个 Excel/);
  assert.match((await say('你好')).reply, /发“看焊渣案例”/);
  assert.match((await say('质量负责人同意')).reply, /还没有要确认的方案/);
  assert.match((await say('查核对记录')).reply, /还没有核对记录/);
});

test('粘贴的文字按标记分成 6 份', async () => {
  assert.match((await conversation()(`帮我核对\n${demos.M001}`)).reply, /^\*\*不放行，7 条里 3 条没过/);
});

test('问某条规则，列出依据在哪一行', async () => {
  const say = conversation();
  await say('M001');
  assert.match((await say('R005 为什么没过')).reply, /检验记录 B 版 第 10 行 \| SOP-AXLE-SYN B/);
});

test('数据库里的字段名不用保留字', async () => {
  const say = conversation();
  const { result } = await say('M001');
  const { approval } = await say('质量负责人同意');
  const reserved = ['uuid', 'version', 'status', 'role', 'name', 'date', 'level', 'id', 'sys_platform', 'bstudio_create_time'];
  assert.deepEqual([...Object.keys(result), ...Object.keys(approval)].filter((key) => reserved.includes(key)), []);
  const { outputs } = FLOWS.qci_main.nodes.find((node) => node.id === 'reply');
  assert.deepEqual(Object.keys(result), outputs.find((item) => item.result).result);
  assert.deepEqual(Object.keys(approval), outputs.find((item) => item.approval).approval);
  assert.ok(Object.keys(result).length <= 20);
});

// 自由格式文件：原文在 test/free 下，同名的 json 是豆包的回答。两组都是 2026-12-24 在扣子上真实答的。
// noMethod 把控制计划里“怎么控制”那一列去掉，看缺了会不会请人补。
function freeSet(name, { noMethod = false } = {}) {
  const folder = new URL(`free/${name}/`, import.meta.url);
  const records = JSON.parse(readFileSync(new URL(`free/${name}.json`, import.meta.url), 'utf8'));
  const files = readdirSync(folder).map((file) => ({ label: file.replace(/\.\w+$/, ''), text: readFileSync(new URL(file, folder), 'utf8').trimEnd() }));
  if (noMethod) {
    const plan = files.find(({ label }) => label === '控制计划');
    plan.text = plan.text.replace(/^((?:[^\t\n]*\t){3})[^\t\n]*\t/gm, '$1');
    for (const item of records['控制计划'].items) item.control_method = '';
  }
  const bodyOf = ({ text }) => text.split(/\r?\n/).map((line, index) => `${index + 1}| ${line}`).join('\n');
  return {
    text: files.map(({ label, text }) => `===${label}===\n${text}`).join('\n'),
    answer: (change = (label, record) => record) => ({ user }) => {
      const { label } = files.find((file) => bodyOf(file) === user);
      return JSON.stringify(change(label, structuredClone(records[label])));
    },
  };
}

test('自由格式的文件由豆包抽字段：结论和人工核对一致，签完字只等新的检验记录，再看时不用重读', async (t) => {
  t.after(() => { doubao = () => ''; });
  for (const [name, rules, choose, outcome] of [['卡钳螺栓', 'R002、R004、R005', '', '先不放行，检验记录要重新检验。'], ['油底壳放油塞', 'R002、R004、R005', '按控制计划', '7 条都对得上。']]) {
    const set = freeSet(name);
    doubao = set.answer();
    const say = conversation();
    const first = await say('核对', set.text);
    assert.equal(first.result.failed_rules, rules, name);
    doubao = () => { throw new Error('存过的字段不该再请豆包读'); };
    const plan = choose ? await say(choose) : first;
    assert.match(plan.reply, /\*\*修改方案 RES-[0-9A-F]{8}\*\*/, name);
    const signed = await say('两位负责人都同意');
    assert.ok(signed.reply.startsWith(`**${outcome}**`), name);
    assert.match((await say(first.result.run_id)).reply, new RegExp(`7 条里 ${rules.split('、').length} 条没过`), name);
    assert.match((await say('R004 为什么没过')).reply, /R004 修订日期不早于批准：对得上/, name);
  }
});

test('扣子会把豆包答的 JSON 文字自动变成对象，也会包在 output 里，都认', async (t) => {
  t.after(() => { doubao = () => ''; });
  const set = freeSet('卡钳螺栓');
  const answer = set.answer();
  const wrapped = (job) => ({ output: JSON.parse(answer(job)) });
  const withUnit = (job) => JSON.parse(answer(job).replace('"target":"125"', '"target":"125 牛·米"'));
  for (const shape of [withUnit, (job) => JSON.parse(answer(job)), wrapped, (job) => JSON.stringify(wrapped(job)), (job) => ({ output: answer(job) })]) {
    doubao = shape;
    assert.equal((await conversation()('核对', set.text)).result.failed_rules, 'R002、R004、R005');
  }
});

test('自由格式：检验记录写成重新检验后新出，改过的数写回原来那句话里', async (t) => {
  t.after(() => { doubao = () => ''; });
  const set = freeSet('卡钳螺栓', { noMethod: true });
  doubao = set.answer();
  const say = conversation();
  const first = await say('核对', set.text);
  assert.match(first.reply, /变更单没单列受影响特性，按变更内容里写到的“拧紧力矩”核对/);
  assert.equal(first.result.failed_rules, 'R002、R003、R004、R005');
  assert.match(first.reply, /控制计划 第 6 行\*\* 没写控制方法\n/);
  assert.match(first.reply, /工序 30 拧紧力矩的控制方法写什么？/);
  assert.match((await say('控制方法填 电动拧紧枪')).reply, /控制计划 第 6 行\*\* 控制方法空着，写上 电动拧紧枪\n[\s\S]*检验记录要重新检验后新出 2 版，原 1 版留存/);
  const { result } = await say('两位负责人都同意');
  assert.match(result.bundle_text, /拧紧力矩标准：110 牛·米，103 到 117 之间算合格/, '检验记录原样不动');
  assert.match(result.bundle_text, /工位 30\t拧紧力矩\t.*\t停线，隔离产品\t控制方法：电动拧紧枪\n/);
  assert.match(result.bundle_text, /作业指导书 WI-210-30 第 3 版、控制计划 CP-210 第 4 版/);
  assert.match((await say('改好的文件')).reply, /新记录写：目标值 125，下限 118，上限 132，引用的控制计划版本 6。原来的 1 版留存。/);
});

test('没人重新检验就不给新的检验记录：两位同意以后先不放行，补发新记录再核对，7 条都对得上', async () => {
  const say = conversation();
  await say('看卡钳螺栓案例');
  const signed = await say('两位负责人都同意');
  assert.match(signed.reply, /^\*\*先不放行，检验记录要重新检验。\*\*/);
  assert.match(signed.reply, /改了 1 份文件 2 处/);
  assert.match(signed.reply, /\| R002 规格一致 \| 对不上 \| 等新记录 \|/);
  assert.match(signed.reply, /风险分析要先重新评一遍，再发 7 版。/);
  assert.equal(signed.result.gate, 'BLOCK');
  assert.match(signed.result.bundle_text, /OP30,CALIPER-BOLT-TORQUE,110,103,117,N·m/);
  const files = (await say('改好的文件')).reply;
  assert.match(files, /改过的有 1 份/);
  assert.match(files, /检验记录等重新检验以后另出，新记录写：目标值 125，下限 118，上限 132，引用的控制计划版本 5。原来的 1 版留存。$/);
  assert.doesNotMatch(files, /\*\*检验记录\*\*/);
  assert.match((await say('修改通知单')).reply, /复核：检验记录要重新检验，新记录出来以后再核对。/);
  assert.match((await say('能放行吗')).reply, /^\*\*不放行。\*\*[\s\S]*检验记录要重新检验/);
  assert.match((await say('查核对记录')).reply, /改好后复核，不放行：R002、R005、检验记录要重新检验/);
  assert.match((await say('工艺负责人同意')).reply, /只等新的检验记录/);

  const record = loadRecord(signed.result.bundle_text).replace('版本,1', '版本,2').replace('2026-11-24', '2026-12-26').replace('110,103,117', '125,118,132').replace('CP-210,4', 'CP-210,5');
  const passed = await say('这是新的检验记录', record);
  assert.match(passed.reply, /^\*\*7 条都对得上。\*\*/);
  assert.equal(passed.result.gate, 'CLEAR');
  assert.match((await say('修改通知单')).reply, /复核：7 条都对得上。/);
  assert.match((await say('改好的文件')).reply, /检验记录用你新发的那份。$/);
});

test('自己的文件，换版日期写两位都同意的那天，隔离到哪天跟着变；演示案例的日期不动', () => {
  const plan = { id: 'RES-1A2B3C4D', changes: [{ docType: 'SOP', path: 'revision', to: 'C' }, { docType: 'SOP', path: 'revision_date', to: '2026-12-25' }], hold: { from: '2026-12-01', to: '2026-12-25' } };
  const next = dated(plan, '2026-12-28');
  assert.deepEqual([next.changes[0].to, next.changes[1].to, next.hold], ['C', '2026-12-28', { from: '2026-12-01', to: '2026-12-28' }]);
  assert.equal(dated({ ...plan, id: 'RES-SYN-001' }, '2026-12-28').changes[1].to, '2026-12-25');
  const rows = [
    { run_id: '2', stage_no: 'after', gate: 'CLEAR', change_no: 'E1', checked_at: '2026-12-28 10:00:00', parent_run_id: '1' },
    { run_id: '1', stage_no: 'upload', gate: 'BLOCK', change_no: 'E1', checked_at: '2026-12-25 10:00:00', plan_json: JSON.stringify(plan) },
  ];
  assert.equal(repairOf(rows[0], rows, '[]').plan.hold.to, '2026-12-28');
  assert.match(holdText(rows[0], rows, '[]'), /2026-12-28 换版/);
});

test('空着的格子要填什么：内容里带“记录”“同意”也照填，没写“填”的教他写，问句不当成内容', async (t) => {
  t.after(() => { doubao = () => ''; });
  const set = freeSet('卡钳螺栓', { noMethod: true });
  doubao = set.answer();
  const open = conversation();
  assert.match((await open('核对', set.text)).reply, /回一句“填 电动拧紧枪自动记录”这样的话/);
  for (const said of ['改好的文件', '控制方法填什么', '两位都同意']) assert.match((await open(said)).reply, /控制方法写什么？/, said);
  assert.match((await open('电动拧紧枪自动记录')).reply, /要把控制方法写成“电动拧紧枪自动记录”，请发“填 电动拧紧枪自动记录”。/);
  assert.match((await open('今天天气怎么样')).reply, /这句我答不了/);
  assert.match((await open('查核对记录')).reply, /最近 1 次核对/);
  for (const said of ['填 电动拧紧枪自动记录', '控制方法写成 扭矩扳手抽检，负责人同意后放行', '填 100% 目视检查并记录']) {
    const say = conversation();
    await say('核对', set.text);
    assert.match((await say(said)).reply, /\*\*修改方案 RES-/, said);
  }
});

test('豆包抽出来的值原文里没有就不用；答不上来的写清是哪份', async (t) => {
  t.after(() => { doubao = () => ''; });
  const set = freeSet('卡钳螺栓');
  doubao = set.answer((label, record) => {
    if (label === '作业指导书') record.items[0].maximum = '999';
    return record;
  });
  const wrong = await conversation()('核对', set.text);
  assert.match(wrong.reply, /这几个值在原文里没找到，没有采用：作业指导书的上限 999。/);
  assert.match(wrong.result.failed_rules, /R002/);

  const answer = set.answer();
  doubao = (job) => (job.user.includes('WI-210-30　第 3 版　已批准') ? '看不懂' : answer(job));
  const lost = await conversation()('核对', set.text);
  assert.match(lost.reply, /作业指导书收到了，内容没认出来，这次没算进去。要有这些：工序、特性、目标值、下限、上限、单位。/);
  assert.ok(!/还没有作业指导书|补上作业指导书/.test(lost.reply));

  doubao = () => '';
  assert.match((await conversation()('核对', '===附件1===\n随便写的\n===说明===\n没有内容')).reply, /^收到了附件1、说明，都没读出能核对的内容。/);
});

test('模板格式的文件不请豆包', async () => {
  for (const text of Object.values(demos)) assert.equal((await mains.get('qci_main.sort')({ params: { text, parts: '' } })).has_free, false);
});

const HELP = /这 6 份文件要一起改。我逐行核对/;
const pieces = (text) => text.split(/(?=^===)/m).map((piece) => piece.trimEnd());

test('看完案例接着问：27 句都答在点子上，行号和值跟核对的一样', async () => {
  const say = conversation();
  await say('看焊渣案例');
  const SOP = /^\*\*作业指导书有 3 处对不上。\*\*[\s\S]*作业指导书 第 8 行\*\* 还允许 1 颗焊渣，[\s\S]*作业指导书 第 5 行[\s\S]*检验记录 第 10 行/;
  const LEFT = /^\*\*还差 3 条：R002 规格一致、R004 修订日期不早于批准、R005 检验记录引用现行版本。\*\*[\s\S]*还差质量负责人、工艺负责人同意/;
  const HOLD = /2024-02-01 变更批准，2024-02-05 换版，这期间按旧文件做的零件要隔离/;
  const SURE = /规则用 30 组文件试过，210 个状态判对 210 个。豆包读 8 份没见过的文件，90 个字段读对 90 个。判对不上由代码算，读出的内容一样，结论就一样；/;
  const questions = [
    ['作业指导书哪里错了', SOP], ['指导书有什么问题', SOP], ['SOP 要改哪里', SOP], ['检验记录呢', /^\*\*检验记录有 1 处对不上[\s\S]*这份不用改/], ['控制计划没问题吧', /^控制计划这份都对得上/],
    ['PFMEA 对吗', /^风险分析这份都对得上/], ['变更单写了什么问题没有', /^变更单这份都对得上/], ['还差哪几条', LEFT], ['哪份没跟上', LEFT], ['下一步做什么', LEFT], ['接下来怎么办', LEFT], ['哪几条没过', LEFT],
    ['旧零件怎么办', HOLD], ['已经做好的零件要报废吗', HOLD], ['库存要不要隔离', HOLD], ['准不准', SURE], ['你会不会判错', SURE], ['这个靠谱吗', SURE], ['谢谢', /^不客气/],
    ['为什么要两个人同意', /质量负责人、工艺负责人都同意才改/], ['都同意会怎样', /两位都同意以后，我按方案把文件改好/], ['两位负责人都同意了没有', /^方案 RES-SYN-001：质量负责人还没表态，工艺负责人还没表态/],
    ['同意', /^请说清是哪位同意/], ['能放行吗', /^\*\*不放行。\*\*/], ['R004 什么意思', /^\*\*R004 修订日期不早于批准：对不上\*\*/], ['怎么改', /修改方案 RES-SYN-001/], ['你能做什么', HELP],
  ];
  assert.equal(questions.length, 27);
  for (const [question, expected] of questions) {
    const turn = await say(question);
    assert.match(turn.reply, expected, question);
    assert.deepEqual([turn.has_result, turn.has_approval], [false, false], question);
  }
});

test('没听懂的，告诉能问什么；通用介绍只在打招呼和问能做什么时出现', async () => {
  const say = conversation();
  assert.match((await say('今天天气怎么样')).reply, HELP);
  await say('看焊渣案例');
  assert.match((await say('今天天气怎么样')).reply, /^这句我答不了，我只核对这 6 份质量文件。可以问“还差哪几条”/);
  for (const hello of ['你好', '你能做什么']) assert.match((await say(hello)).reply, HELP);
});

test('换个说法也认得：看完焊渣案例后的 45 种问法', async () => {
  const say = conversation();
  await say('看焊渣案例');
  const cases = {
    M001: ['焊渣那个例子再给我看看', '给我看个例子', '来个例子', '演示一下', '焊渣'], K001: ['换个案例', '还有别的案例吗', '螺栓那个例子', '看另一个零件的例子'], M018: ['豁免的例子'],
  };
  const history = JSON.stringify([(await say('看焊渣案例')).result]);
  const kinds = {
    doc: ['SOP错哪了', '作业指导书改什么', '控制计划要不要改', '检验记录为什么也不对'], status: ['问题出在哪', '错在哪', '卡在哪', '现在什么情况', '还要做什么', '总结一下', '还有几条没过'],
    sign: ['我是质量负责人，我同意', '工艺同意了', '质量负责人：同意'], try: ['上限改 0 呢', '上限设为0能过吗', '如果作业指导书升到 B 版呢'],
  };
  const replies = [
    [/^请说清是哪位同意/, ['同意方案', 'OK']], [/^请说清是哪位不同意/, ['不同意', '我不同意']], [/^\*\*不放行。\*\*/, ['能不能先用着', '可以出货吗', '先特采行不行']],
    [/这期间按旧文件做的零件要隔离/, ['之前做的件怎么处理', '已经装车的怎么办', '库里的要不要返工']], [/^两位负责人都同意、文件改好以后才有/, ['出个通知单', '把改好的发我']],
    [/^Excel、CSV、Word、PDF、TXT 都能发/, ['能传 PDF 吗', '支持什么格式', '一次能传几个']], [/^查 7 条，都由代码判/, ['规则有哪些', '是 AI 判的吗']], [/^规则用 30 组/, ['会不会漏']], [/^不客气/, ['好的谢谢']], [HELP, ['你能干嘛']],
  ];
  const ask = async (query) => JSON.parse((await mains.get('qci_main.route')({ params: { query, history, signed: '[]' } })).turn);
  for (const [caseId, list] of Object.entries(cases)) for (const query of list) assert.match((await say(query)).reply, new RegExp(`演示案例 ${caseId}`), query);
  for (const [kind, list] of Object.entries(kinds)) for (const query of list) assert.equal((await ask(query)).kind, kind, query);
  for (const [expected, list] of replies) for (const query of list) assert.match((await ask(query)).reply, expected, query);
});

test('选择题答过一部分，再说选过的，回还剩哪几题', async () => {
  const say = conversation();
  const { sources } = await loadCase('K001', DEMOS.K001);
  const silent = toBundle(sources).replace(/变更内容,.*/, '变更内容,卡钳螺栓换成更硬的一种');
  const first = await say('核对', silent);
  assert.match(first.reply, /回一句“都按控制计划”/);
  assert.match((await say('目标值按 125')).reply, /下限以哪个为准[\s\S]*上限以哪个为准/);
  const again = await say('目标值按 125');
  assert.match(again.reply, /^这几题还没定。[\s\S]*下限以哪个为准/);
  assert.equal(again.has_result, false);
  assert.match((await say('都按控制计划')).reply, /\*\*修改方案 RES-/);
});

test('签完字拿得到修改通知单和改好的文件，和方案逐条一致', async () => {
  const say = conversation();
  const first = await say('看焊渣案例');
  assert.match((await say('修改通知单')).reply, /^两位负责人都同意、文件改好以后才有。方案 RES-SYN-001 还差质量负责人、工艺负责人/);
  assert.match((await say('两位负责人都同意')).reply, /发“修改通知单”或“改好的文件”，可以拿走。$/);
  const notice = await say('修改通知单');
  assert.match(notice.reply, /^\*\*修改通知单 XG-SYN-001\*\*\n\n变更 ECO-SYN-001/);
  for (const { from, to, label, line } of JSON.parse(first.result.plan_json).changes) assert.ok(notice.reply.includes(`- **作业指导书 第 ${line} 行** ${label} ${from} 改成 ${to}\n`), label);
  assert.match(notice.reply, /质量负责人 \d{4}-\d\d-\d\d [\d:]{8} 同意；工艺负责人 \d{4}-\d\d-\d\d [\d:]{8} 同意/);
  assert.match(notice.reply, /隔离复检：2024-02-01 至 2024-02-05/);
  const { reply } = await say('改好的文件');
  assert.match(reply, /^改过的有 1 份，按方案 RES-SYN-001 改好的：\n\n\*\*作业指导书\*\*\n\n```\n文件编号,SOP-AXLE-SYN\n[\s\S]*版本,B\n[\s\S]*修订日期,2024-02-05\n[\s\S]*,0,0,0,visible_particle\n```$/);
  assert.match((await say('旧零件怎么办')).reply, /2024-02-01 变更批准，2024-02-05 换版/);
});

test('不同意没写理由，追问一句，补上的理由记进去', async () => {
  const say = conversation();
  await say('看焊渣案例');
  assert.match((await say('质量负责人不同意')).reply, /还没写理由。回一句“理由：……”/);
  const { approval, reply } = await say('理由：频次没写清');
  assert.deepEqual([approval.quality_opinion, approval.refuse_reason], ['不同意', '频次没写清']);
  assert.ok(!reply.includes('还没写理由'));
});

test('六份文件分六次发，攒齐了自动核对，结论和一次发一样', async () => {
  const [change, ...others] = pieces(demos.M001);
  const together = await conversation()('核对', demos.M001);
  for (const order of [[change, ...others], [...others, change]]) {
    const say = conversation();
    const turns = [];
    for (const piece of order) turns.push(await say('', piece));
    assert.deepEqual(turns.slice(0, 5).map((turn) => turn.result.gate), Array(5).fill('收文件中'));
    assert.match(turns[0].reply, /^收到 1 份：/);
    assert.match(turns[4].reply, /^收到 5 份：/);
    assert.equal(turns[5].reply, together.reply.replaceAll(/RES-[0-9A-F]{8}/g, /RES-[0-9A-F]{8}/.exec(turns[5].reply)?.[0]));
    assert.match((await say('查核对记录')).reply, /^最近 1 次核对/);
  }
});

test('没收齐也能先核对；半截的记录不算核对过', async () => {
  const say = conversation();
  const [change, , , , sop] = pieces(demos.M001);
  await say('', change);
  assert.match((await say('现在能放行吗')).reply, /^还没有核对过/);
  assert.match((await say('质量负责人同意')).reply, /^还没有要确认的方案/);
  assert.match((await say('查核对记录')).reply, /^还没有核对记录/);
  assert.match((await say('', sop)).reply, /^收到 2 份：变更单、作业指导书。[\s\S]*接着发，或者回“先按这几份核对”。$/);
  const checked = await say('先按这几份核对');
  assert.match(checked.reply, /^\*\*不放行，7 条里 \d 条没过。\*\*[\s\S]*还没有控制计划/);
  const more = await say('', pieces(demos.M001).slice(1, 4).join('\n'));
  assert.match(more.reply, /这次收到过程流程图、风险分析、控制计划，其余沿用上次核对的文件/);
});

test('同一份发了两遍，用后发的', async () => {
  const { sources } = await loadCase('M001', { folder: 'm001/after', stage: 'after' });
  const [fixed] = pieces(toBundle(sources)).filter((piece) => piece.startsWith('===作业指导书==='));
  assert.match((await conversation()('核对', `${demos.M001}\n${fixed}`)).reply, /^\*\*7 条都对得上。\*\*/);
});

test('对话里试改：10 种说法的结论和网页一样，不存库，签的还是原来的方案', async () => {
  const say = conversation();
  const { case: caseData } = await loadCase('M001', DEMOS.M001);
  await say('看焊渣案例');
  const asked = [
    ['作业指导书的上限改成 0 能过吗'], ['作业指导书上限写成 0.5 行不行'], ['上限改成 0，版本升到 B，日期改成 2024-02-05，行不行', '作业指导书的上限改成 0，作业指导书的版本改成 B，作业指导书的修订日期改成 2024-02-05，能过吗'],
    ['把控制计划的频次改成每班 5 件呢', '控制计划的频次改成每班 5 件，能过吗'], ['检验记录引用的作业指导书改成 A 版可以吗'], ['SOP 改成 B 版能过吗', '作业指导书的版本改成 B 能过吗'],
    ['指导书的日期改到 2024 年 2 月 3 日呢', '作业指导书的修订日期改成 2024-02-03 能过吗'], ['控制计划上限放宽到 1 会怎样', '控制计划的上限改成 1 能过吗'],
  ];
  for (const [question, onPage = question] of asked) {
    const turn = await say(question);
    const failed = askWhatIf(caseData, onPage).check.rules.filter((item) => item.status !== 'PASS').map((item) => item.rule);
    const [title] = turn.reply.split('\n');
    assert.match(title, /^\*\*试着改：/, question);
    assert.ok(title.includes(failed.length ? `还有 ${failed.join('、')} 没过` : '7 条都对得上'), `${question} ${title} ${failed}`);
    assert.equal(turn.has_result, false);
  }
  for (const question of ['作业指导书的扭矩改成 5', '把那个改成 0']) assert.match((await say(question)).reply, /请写成：作业指导书的上限改成 0。$/, question);
  assert.match((await say('两位负责人都同意')).reply, /按方案 RES-SYN-001 改了 1 份文件 3 处/);
});

test('第二个案例换了零件和单位：三条没过，和人工核对的答案一样，不出现英文特性编号', async () => {
  const { reply, result } = await conversation()('看卡钳螺栓案例');
  assert.equal(result.failed_rules, 'R002、R004、R005');
  for (const place of ['检验记录 第 8 行', '风险分析 第 5 行', '检验记录 第 12 行']) assert.ok(reply.includes(place), place);
  assert.ok(!/CALIPER|BOLT|visible/.test(reply));
});

test('问名词：原样回知识库里那一段，没收的词直说', async () => {
  const say = conversation();
  const special = segments.find(({ output }) => output.startsWith('特殊特性'));
  for (const ask of ['什么是特殊特性', '特殊特性是什么意思？', 'CTQ 是啥']) {
    const turn = await say(ask);
    assert.equal(turn.reply.replaceAll('**', '').replaceAll('\n\n', '\n'), special.output, ask);
    assert.equal(turn.has_result, false);
  }
  await say('看焊渣案例');
  for (const [ask, title] of [['反应计划是干嘛的', '反应计划'], ['什么是工程变更单', '工程变更单'], ['控制计划是什么', '控制计划'], ['PFMEA 指什么', '风险分析'], ['SOP是啥', '作业指导书']]) assert.ok((await say(ask)).reply.startsWith(`**${title}`), ask);
  assert.ok(!(await say('ECN 是什么')).reply.includes('<br>'));
  assert.match((await say('CPK 是什么意思')).reply, /^“CPK”这个词我没收。/);
  assert.match((await say('下一步是什么')).reply, /^\*\*还差 3 条/);
  assert.match((await say('作业指导书的问题是什么')).reply, /^\*\*作业指导书有 3 处对不上/);
});

test('节点出错时用默认输出，用户收得到一句话', async () => {
  const { FAILED } = await import('../src/agent/reply.js');
  const reply = mains.get('qci_main.reply');
  const turn = JSON.stringify({ kind: 'demo' });
  assert.equal((await reply({ params: { turn, outcome: '', draft: '{"failed":true}', next_outcome: '' } })).reply, FAILED);
  const { outcome } = await runFlow('qci_check', { text: demos.M001, case_id: 'M001', stage: 'before' });
  assert.equal((await reply({ params: { turn, outcome, draft: '{"failed":true}', next_outcome: '' } })).reply, FAILED);
});

const hasPython = (() => {
  try {
    execFileSync('python3', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('读文件的节点：Excel 和 6 个 csv 读出来的内容一样，日期格式的格子也认得', { skip: !hasPython }, async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'qci-agent-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('agent_read.py', import.meta.url));
  const read = (...files) => JSON.parse(execFileSync('python3', [script, ...files], { encoding: 'utf8' }));

  const book = join(folder, 'M001.xlsx');
  writeFileSync(book, await writeWorkbook((await loadSample('M001.xlsx'))[1]));
  const fromBook = await conversation()('核对', read(book).file_text);
  assert.match(fromBook.reply, /作业指导书 第 8 行\*\* 还允许 1 颗焊渣/);
  assert.equal(fromBook.result.failed_rules, 'R002、R004、R005');

  const names = { 变更单: 'change', 过程流程图: 'process-flow', PFMEA: 'pfmea', 控制计划: 'control-plan', SOP: 'sop', 检验记录: 'inspection-record' };
  const csv = Object.values(names).map((name) => fileURLToPath(new URL(`../data/m001/before/${name}.csv`, import.meta.url)));
  assert.equal((await conversation()('核对', read(...csv).file_text)).result.bundle_text, fromBook.result.bundle_text);

  const dated = new ExcelJS.Workbook();
  const sheet = dated.addWorksheet('作业指导书');
  sheet.addRow(['修订日期', new Date('2024-01-10T00:00:00Z')]);
  sheet.addRow(['上限', 0.1]);
  const path = join(folder, 'dated.xlsx');
  await dated.xlsx.writeFile(path);
  assert.match(read(path).file_text, /修订日期,2024-01-10\n上限,0\.1/);
  const broken = join(folder, '照片.png');
  writeFileSync(broken, Buffer.from([0x89, 0x50, 0, 0]));
  assert.match(read(broken).file_error, /照片\.png没读出来/);

  const [word, pdf] = ['控制计划.docx', '作业指导书.pdf'].map((name) => fileURLToPath(new URL(`files/${name}`, import.meta.url)));
  const both = read(word, pdf);
  assert.match(both.file_text, /^===控制计划===\n控制计划\n编号 CP-210[\s\S]*\n工位 30,拧紧力矩,"?125 牛·米，118 到 132"?,/);
  assert.deepEqual([both.has_pdf, both.pdfs.length, both.pdf_names, both.file_error], [true, 1, '["作业指导书"]', '']);
});

test('工序只写在标题里，豆包没读出来的，从原文里补；整项都没有的只说一次', async (t) => {
  t.after(() => { doubao = () => ''; });
  const set = freeSet('油底壳放油塞');
  doubao = set.answer();
  assert.match((await conversation()('核对', set.text)).reply, /作业指导书 第 5 行\*\* 上限是 38 N·m，/);
  const answer = set.answer();
  doubao = ({ user }) => answer({ user: user.replace('1| 岗位作业书', '1| EN-110 岗位作业书').replace('WI-ENG   第', 'WI-ENG-110   第') });
  const { reply } = await conversation()('核对', set.text.replace('EN-110 岗位作业书', '岗位作业书').replace('WI-ENG-110   第 6 版', 'WI-ENG   第 6 版'));
  assert.equal(reply.match(/^- \*\*作业指导书[^*]*\*\* (?:没有这一项|没写)/gm)?.length, 1);
  assert.equal(reply.match(/^- \*\*作业指导书\*\* 补上/gm)?.length, 1);
});

test('豆包把编号写进名称、漏了单位的，编号取得出来，单位回原文那一行补', async (t) => {
  t.after(() => { doubao = () => ''; });
  const set = freeSet('油底壳放油塞');
  doubao = set.answer();
  const whole = await conversation()('核对', set.text);
  doubao = set.answer((label, record) => {
    for (const item of ['作业指导书', '检验记录'].some((name) => label.includes(name) || label.includes('岗位作业书')) ? record.items : []) {
      Object.assign(item, { characteristic_id: '', characteristic_name: `${item.characteristic_id || item.characteristic_name} 放油塞紧固扭矩`, unit: '' });
    }
    return record;
  });
  const patched = await conversation()('核对', set.text);
  assert.equal(patched.result.failed_rules, whole.result.failed_rules);
  assert.doesNotMatch(patched.reply, /没写单位|写岔了/);
});

test('豆包漏抄目标值、上限、下限或整条规格的，回原文那一行补，结论不变', async (t) => {
  t.after(() => { doubao = () => ''; });
  for (const name of ['卡钳螺栓', '油底壳放油塞']) {
    const set = freeSet(name);
    doubao = set.answer();
    const whole = await conversation()('核对', set.text);
    for (const lost of [['target'], ['minimum'], ['maximum'], ['target', 'minimum', 'maximum', 'spec_text']]) {
      for (const doc of ['控制计划', '作业指导书', '检验记录']) {
        doubao = set.answer((label, record) => {
          if (label.includes(doc) || (doc === '作业指导书' && label.includes('岗位作业书'))) for (const item of record.items) Object.assign(item, Object.fromEntries(lost.map((key) => [key, ''])));
          return record;
        });
        const patched = await conversation()('核对', set.text);
        assert.equal(patched.result.failed_rules, whole.result.failed_rules, `${name} ${doc} 漏了 ${lost}`);
        assert.doesNotMatch(patched.reply, /没写目标值|没写上限|没写下限/, `${name} ${doc} 漏了 ${lost}`);
      }
    }
  }
});

test('PDF 由插件读成文字并进来；没读出来的写明是哪份', async (t) => {
  t.after(() => { doubao = () => ''; });
  const set = freeSet('卡钳螺栓');
  doubao = set.answer();
  const [, before, sop, after] = /^([\s\S]*)===作业指导书===\n([\s\S]*?)\n(===[\s\S]*)$/.exec(set.text) ?? [null, set.text.slice(0, set.text.indexOf('===作业指导书===')), set.text.slice(set.text.indexOf('===作业指导书===') + 12), ''];
  const given = { query: '核对', file_text: `${before}${after}`, history: '[]', signed: '[]', pdf_names: '["作业指导书"]' };
  const whole = await runFlow('qci_main', { ...given, pdf_texts: [sop] });
  assert.equal(whole.result.failed_rules, 'R002、R004、R005');
  assert.match((await runFlow('qci_main', { ...given, pdf_texts: ['WI-210-30 3 \n2026-11-23\n30\n1. \n2. 125 牛·米,118 到 132 \n3. 60 度,50 到 70 \n4.'] })).reply, /作业指导书这份 PDF 没读出文字/);
  const lost = await runFlow('qci_main', { ...given, pdf_texts: [''] });
  assert.match(lost.reply, /作业指导书这份 PDF 没读出文字，请换成 Excel 或 Word，或者把内容粘贴过来。/);
  assert.match(lost.reply, /还没有作业指导书/);
});

test('贴到画布的两条工作流：每个引用都指向前面的节点，且那个节点有这个输出，类型也对', async () => {
  const { canvas } = await import('../scripts/agent-canvas.js');
  const START = '100001';
  const string = { type: 'string' };
  const starts = {
    qci_check: new Map(FLOWS.qci_check.inputs.map((name) => [name, name === 'drafts' ? 'list<string>' : 'string'])),
    qci_main: new Map([['query', 'string'], ['file', 'list<string>']]),
  };
  const kind = ({ type, schema }) => (type === 'list' ? `list<${schema.type}>` : type);
  const namesOf = (outputs = []) => new Map(outputs.flatMap((item) => [[item.name, kind(item.input ?? item)], ...(item.type === 'object' ? item.schema.map((field) => [`${item.name}.${field.name}`, field.type]) : [])]));
  for (const [flow, { nodes: list, edges }] of [...Object.entries(await canvas('')), ...Object.entries(await canvas('https://qci.example'))]) {
    const names = new Map([[START, starts[flow]], ...list.filter(({ id }) => id !== START).map(({ id, data }) => [id, namesOf(data.outputs)])]);
    const before = new Map([[START, new Set()]]);
    const upstream = (id) => {
      if (before.has(id)) return before.get(id);
      const from = edges.filter((edge) => edge.targetNodeID === id).map((edge) => edge.sourceNodeID);
      const all = new Set([START, ...from, ...from.flatMap((item) => [...upstream(item)])]);
      before.set(id, all);
      return all;
    };
    const wrong = [];
    const visit = (id, value, seen, known) => {
      if (!value || typeof value !== 'object') return;
      const { source: from, blockID, name } = value.value?.content ?? {};
      if (from === 'block-output' && !(seen.has(blockID) && known.get(blockID)?.get(name) === kind(value))) wrong.push(`${flow} ${id} 引用 ${blockID}.${name} 当成 ${kind(value)}，实际 ${known.get(blockID)?.get(name)}`);
      for (const item of Object.values(value)) visit(id, item, seen, known);
    };
    for (const { id, data, blocks = [] } of list) {
      visit(id, data.inputs, upstream(id), names);
      if (!blocks.length) continue;
      // 批处理里面看到的是这一轮的那一项，外面收回来的是里面节点的输出。
      const [{ name, input }] = data.inputs.inputParameters;
      const item = input.schema.type === 'object' ? { type: 'object', name, schema: input.schema.schema } : { ...string, name };
      const inside = new Map([...names, [id, namesOf([item])], ...blocks.map((block) => [block.id, namesOf(block.data.outputs)])]);
      for (const block of blocks) visit(block.id, block.data.inputs, new Set([...upstream(id), id]), inside);
      for (const { name: output, input: made } of data.outputs) if (inside.get(made.value.content.blockID)?.get(made.value.content.name) !== made.schema.type) wrong.push(`${flow} ${id} 的 ${output} 收不到`);
    }
    for (const { id, data } of list.filter(({ type }) => type === '45')) {
      const [, blockID, name] = /^\{\{block_output_(\d+)\.(\w+)\}\}$/.exec(data.inputs.body.bodyData.rawText);
      if (!upstream(id).has(blockID) || names.get(blockID).get(name) !== 'string') wrong.push(`${flow} ${id} 引用 ${blockID}.${name}`);
    }
    assert.deepEqual(wrong, []);
    const ids = list.flatMap(({ id, blocks = [] }) => [id, ...blocks.map((block) => block.id)]);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(list.filter(({ type }) => ['5', '6', '9', '43', '46'].includes(type)).every(({ data }) => data.inputs.settingOnError.processType === 2), '出错都不打断流程');
  }
});

test('存库没存上，在回复末尾说一声', async () => {
  const saved = mains.get('qci_main.saved');
  const ask = async (given) => (await saved({ params: { reply: '核对好了。', has_result: true, has_approval: false, result_saved: true, approval_saved: null, ...given } })).reply;
  assert.equal(await ask({}), '核对好了。');
  assert.equal(await ask({ has_result: false, result_saved: null }), '核对好了。');
  for (const given of [{ result_saved: false }, { result_saved: null }, { has_approval: true, approval_saved: false }]) assert.match(await ask(given), /^核对好了。\n\n这次没存上，请再说一遍。$/);
});

async function startSite(t) {
  const folder = mkdtempSync(join(tmpdir(), 'qualityci-share-'));
  const server = createApp({ store: await createFileStore(folder), llm: createMockLlm(), glossary: [] });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (path, body) => fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const open = async (page) => {
    const { path } = await (await post('/api/agent/checks', page)).json();
    const response = await post(`/api/shared/${path.split('share-')[1]}`, {});
    return { ...await response.json(), cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  return { origin, post, open };
}
const failedIn = ({ check }) => check.rules.filter((item) => item.status !== 'PASS').map((item) => item.rule).join('、');

test('存到网页的核对带着豆包抽好的字段，网页核对的结论和智能体一样，不用再请豆包读', async (t) => {
  t.after(() => { doubao = () => ''; });
  const site = await startSite(t);
  for (const name of ['卡钳螺栓', '油底壳放油塞']) {
    const set = freeSet(name);
    // 漏抄的数两边都从原文补。
    doubao = set.answer((label, record) => {
      for (const item of record.items ?? []) if ('target' in item) item.target = '';
      return record;
    });
    const say = conversation();
    const first = await say('核对', set.text);
    const page = JSON.parse(first.page);
    assert.deepEqual(readParts(page.parts), JSON.parse(page.parts), `${name} 拆开再拼起来不变`);
    const shared = await site.open(first.page);
    assert.equal(failedIn(shared), first.result.failed_rules, name);
    assert.equal(shared.check.readBy.SOP, 'doubao');
    if (name !== '卡钳螺栓') continue;
    const both = await say('两位负责人都同意');
    assert.match(both.reply, /^\*\*先不放行，检验记录要重新检验。/);
    assert.equal(failedIn(await site.open(both.page)), 'R002、R005');
  }
});

test('焊渣案例两位同意以后存到网页，打开 7 条都对得上，能下载改好的文件', async (t) => {
  const site = await startSite(t);
  const say = conversation();
  await say('看焊渣案例');
  const shared = await site.open((await say('两位负责人都同意')).page);
  assert.equal(shared.check.gate, 'CLEAR');
  assert.equal(shared.sources.SOP.lines[2], '版本,B');
  const file = await fetch(`${site.origin}/api/checks/${shared.check.id}/files.xlsx`, { headers: { cookie: shared.cookie } });
  assert.equal(file.status, 200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await file.arrayBuffer());
  assert.equal(book.worksheets.length, 6);
});

test('文件没收齐的不存到网页；传来的字段乱写，网页照样按规矩收', async (t) => {
  t.after(() => { doubao = () => ''; });
  const collecting = await conversation()('核对', demos.M001.slice(0, demos.M001.indexOf('===过程流程图===')));
  assert.equal(collecting.has_result, true);
  assert.equal(collecting.page, '');

  const site = await startSite(t);
  const set = freeSet('卡钳螺栓');
  doubao = set.answer();
  const page = JSON.parse((await conversation()('核对', set.text)).page);
  const send = (parts) => site.post('/api/agent/checks', { ...page, parts });
  for (const wrong of ['{', 5, {}, '长'.repeat(300001)]) assert.equal((await send(wrong)).status, 400);
  for (const odd of ['', '[]', 'null', '{"SOP":5,"PFMEA":{"document":[]},"CHANGE":{"event":null}}']) {
    // 字段用不上，原文又是自由格式的，就说没读出来，不会报错。
    const { error } = await (await send(odd)).json();
    assert.equal(error?.message, '原文里没读出能核对的文件。', odd);
  }
  assert.equal((await send('{"SOP":{"document":{"fields":{"characteristics":{"a":1}},"loc":[1]}}}')).status, 201);

  const parts = JSON.parse(page.parts);
  const [row] = parts.SOP.document.fields.characteristics;
  row.specification.target = '<b>1</b>';
  row.specification.extra = { deep: true };
  parts.SOP.document.fields.characteristics.push('一行字', null);
  parts.SOP.document.revision = { toString: 1 };
  assert.equal((await send(JSON.stringify(parts))).status, 400);
  parts.SOP.document.revision = 3;
  const { case: read } = await site.open({ ...page, parts: JSON.stringify(parts) });
  const sop = read.documents.find((item) => item.document_type === 'SOP');
  assert.equal(sop.fields.characteristics.length, 2);
  assert.ok(sop.fields.characteristics.every(({ specification: spec }) => ['target', 'minimum', 'maximum'].every((key) => spec[key] === null || typeof spec[key] === 'number') && !('extra' in spec)));
  assert.equal(sop.revision, '3');
});

test('网址没填时画布里没有请求节点；填了的，最多等 5 秒、不重试，出错用空的顶上', async () => {
  const { canvas } = await import('../scripts/agent-canvas.js');
  assert.match(SITE, /^(?:https:\/\/[\w.-]+)?$/);
  const requests = ({ qci_main: { nodes: list } }) => list.filter(({ type }) => type === '45');
  const plain = await canvas('');
  assert.deepEqual(requests(plain), []);
  assert.doesNotMatch(JSON.stringify(plain), /agent\/checks|存到网页/);

  const linked = await canvas('https://qci.example');
  const [{ id, data: { inputs } }, ...others] = requests(linked);
  assert.equal(others.length, 0);
  assert.deepEqual(inputs.apiInfo, { method: 'POST', url: 'https://qci.example/api/agent/checks' });
  assert.deepEqual(inputs.setting, { timeout: 5, retryTimes: 0 });
  assert.equal(inputs.settingOnError.switch, true);
  assert.deepEqual(JSON.parse(inputs.settingOnError.dataOnErr), { body: '', statusCode: 0, headers: '' });
  // 只在存核对记录的那条路上发请求，别的话不经过它。
  const { edges, nodes: list } = linked.qci_main;
  const titleOf = (key) => list.find((node) => node.id === key).data.nodeMeta.title;
  assert.deepEqual(edges.filter((edge) => edge.targetNodeID === id).map((edge) => titleOf(edge.sourceNodeID)), ['存核对记录']);
  assert.deepEqual(edges.filter((edge) => edge.sourceNodeID === id).map((edge) => titleOf(edge.targetNodeID)), ['存上了没有']);
});

test('回复末尾的网页链接：网页打不开、报错、返回空或乱七八糟的，回复照样发，链接换成案例页或首页', async (t) => {
  const site = await startSite(t);
  const ends = mainsOf((await buildNodes(flowsFor('https://qci.example'))).filter(({ id }) => id === 'saved')).get('qci_main.saved');
  const end = async (turn, shared, given) => (await ends({ params: {
    reply: turn.reply, has_result: turn.has_result, has_approval: turn.has_approval, result_saved: turn.has_result || null, approval_saved: turn.has_approval || null, site: 'https://qci.example', page: turn.page, shared, ...given,
  } })).reply;
  const share = async (page) => (await site.post('/api/agent/checks', page)).text();

  const say = conversation();
  const first = await say('看焊渣案例');
  const agreed = await say('质量负责人同意');
  const both = await say('工艺负责人同意');
  const linkOf = (reply) => /\n\n\[([^\]]+)\]\((\S+)\)$/.exec(reply)?.slice(1);
  const [name, url] = linkOf(await end(both, await share(both.page)));
  assert.equal(name, '打开完整网页，下载改好的文件');
  assert.match(url, /^https:\/\/qci\.example\/#share-s[0-9a-f]{40}$/);
  assert.match((await end(first, await share(first.page))), /\n\n\[打开完整网页看这次核对\]\(https:\/\/qci\.example\/#share-s[0-9a-f]{40}\)$/);

  const own = await conversation()('核对', demos.M001.replaceAll('ECO-SYN-001', 'ECN-77'));
  const wrong = ['', undefined, null, '{}', '[]', 'null', '<html>502 Bad Gateway</html>', await share('{}'), '{"path":"//evil.example"}', '{"path":"/#share-s12"}', '{"path":5}', { path: '/other' }];
  for (const shared of wrong) {
    assert.equal(await end(first, shared), `${first.reply}\n\n[打开完整网页](https://qci.example/#demo-M001)`, String(shared));
    assert.equal(await end(own, shared), `${own.reply}\n\n[打开完整网页](https://qci.example/)`, String(shared));
  }
  // 平台会把像 JSON 的文字变成对象再传过来，也认。
  assert.deepEqual(linkOf(await end(both, JSON.parse(await share(both.page)))), [name, url]);
  // 没有新结果的话不带链接；没存上的只说没存上。
  assert.equal(await end(agreed, ''), agreed.reply);
  assert.equal(await end(first, '', { result_saved: false }), `${first.reply}\n\n这次没存上，请再说一遍。`);
  // 网址没填，整段都没有。
  assert.equal(await end(first, '', { site: '' }), first.reply);
});
