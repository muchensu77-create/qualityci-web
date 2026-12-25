import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { answerReading, cellsOf, listCells, settleReading } from '../src/core/asked.js';
import { evaluateCase } from '../src/core/index.js';
import { cleanReading } from '../src/server/llm/ask.js';
import { answerQuestion } from '../src/server/llm/explain.js';
import { buildCase, m001Texts, plain } from './helpers.js';
import { createMockLlm } from './mock-llm.js';

const caseData = buildCase(m001Texts('before'), { caseId: 'M001', stage: 'before' }).case;
const check = evaluateCase(caseData);
const blank = { kind: 'change', more: false, edits: [], plan: [], keep: [], mentions: [], unclear: [] };
const answer = (question, reading, tried) => answerReading(caseData, check, question, { ...blank, ...reading }, tried)?.text ?? null;
const settle = (question, reading) => settleReading(caseData, check, question, { ...blank, ...reading });
const changed = (question, reading) => settle(question, reading).changes.map(({ cell, value }) => `${cell.docType} ${cell.name} ${value}`);

test('读出来的改动落到格子上重新核对，先复述再给结论', () => {
  assert.equal(answer('要是把指导书的上限改成0，版本不动还是A，行不行？', { edits: [{ doc: '作业指导书', field: '上限', to: '0' }, { doc: '作业指导书', field: '版本', to: 'A' }] }),
    '按你说的：作业指导书的上限从 1 改成 0，作业指导书的版本还是 A。重新核对，R002 对得上了，还有 R004、R005 没过：作业指导书是 2024-01-10 修订的，早于变更批准日期 2024-02-01，没有豁免。检验记录已经按作业指导书 B 版写了，作业指导书还停在 A 版。');
  assert.match(answer('变更单版本退回第1版，是不是就不用核对这些了？', { edits: [{ doc: '变更单', field: '版本', to: '第1版' }] }), /多了 R007 没过/);
  assert.match(answer('流程图我不改，就把检验记录的日期往后调一天', { edits: [{ doc: '检验记录', field: '修订日期', to: '+1' }], keep: ['过程流程图'] }), /^按你说的：检验记录的修订日期从 2024-02-04 改成 2024-02-05，过程流程图不动。重新核对，和现在一样/);
});

test('没说哪份文件时，用现在对不上的那一份；定不下来就问', () => {
  assert.match(answer('上限我改成0了', { edits: [{ doc: '', field: '上限', to: '0' }] }), /^没说哪份文件，按作业指导书算。按你说的：作业指导书的上限从 1 改成 0/);
  assert.deepEqual(changed('批准日期提前到2024-01-05', { edits: [{ doc: '', field: '批准日期', to: '2024-01-05' }] }), ['CHANGE 批准日期 2024-01-05']);
  const version = [caseData, '版本改成 C 行吗', { ...blank, edits: [{ doc: '', field: '版本', to: 'C' }] }];
  assert.match(answer(version[1], version[2]), /^没说哪份文件，按作业指导书算。/);
  // 没有现成方案时，几份文件都有版本，就问清楚。
  const loose = buildCase(plain(m001Texts('before')), { stage: 'upload' }).case;
  assert.match(answerReading(loose, evaluateCase(loose), version[1], version[2]).text, /^没有重算：没说清是哪份文件的版本，/);
});

test('值要在问句里找得到；没说改成多少的用方案里的，方案里也没有就说缺哪一项', () => {
  assert.match(answer('作业指导书上限改一下行吗', { edits: [{ doc: '作业指导书', field: '上限', to: '5' }] }), /^没有重算：没认出作业指导书的上限要改成什么。/);
  assert.match(answer('作业指导书版本从A改B2，日期也改', { edits: [{ doc: '作业指导书', field: '版本', to: 'B2' }, { doc: '作业指导书', field: '修订日期', to: '' }] }), /作业指导书的修订日期按方案改成 2024-02-05/);
  assert.match(answer('把控制计划改个版本号，算不算处理了', { edits: [{ doc: '控制计划', field: '版本', to: '' }] }), /^没有重算：没说控制计划的版本改成什么。/);
  assert.match(answer('控制计划的节拍改成 3', { edits: [{ doc: '控制计划', field: '节拍', to: '3' }] }), /^没有重算：控制计划里没有“节拍”这一格。/);
});

test('日期和数字的各种说法', () => {
  const date = (question, to) => changed(question, { edits: [{ doc: '作业指导书', field: '修订日期', to }] });
  for (const [question, to, value] of [['日期改成2月5号', '2月5号', '2024-02-05'], ['日期改到二月五号', '2024-02-05', '2024-02-05'], ['日期跟批准同一天', '2024-02-01', '2024-02-01'], ['往后推两天', '往后两天', '2024-01-12'], ['提前三天', '-3', '2024-01-07']]) {
    assert.deepEqual(date(question, to), [`SOP 修订日期 ${value}`], question);
  }
  assert.deepEqual(date('日期改一下', '2024-02-05'), []);
  const limit = (question, to) => changed(question, { edits: [{ doc: '控制计划', field: '上限', to }] });
  assert.deepEqual([limit('上限放到两颗', '2'), limit('上限改成2颗', '2颗')], [['CONTROL_PLAN 上限 2'], ['CONTROL_PLAN 上限 2']]);
  assert.deepEqual(changed('一颗都不许有', { edits: [{ doc: '作业指导书', field: '上限', to: '0' }] }), ['SOP 上限 0']);
});

test('按方案改、只改一份、有的不动', () => {
  const all = { plan: ['全部'], mentions: ['隔离复检'] };
  assert.equal(answer('隔离那条我不管，其他都改了，能放行吗', all), '按你说的：按方案改完 1 份文件、3 处。重新核对，7 条都对得上。\n检验记录是 2024-02-04 出的，作业指导书 B 版是 2024-02-05 修订的，检的时候还没有这一版，要按这一版重新检验，出新的检验记录。\n2024-02-01 变更批准，2024-02-05 才换版，这期间按旧文件做的零件要隔离，按改好的规格复检。这一项不在 7 条规则里，文件都对得上也要做。');
  assert.match(answer('只改作业指导书够吗', { plan: ['作业指导书'] }), /重新核对，7 条都对得上。\n检验记录是 2024-02-04 出的，作业指导书 B 版是 2024-02-05 修订的，检的时候还没有这一版，要按这一版重新检验，出新的检验记录。$/);
  assert.equal(changed('其他都按方案改，检验记录不动', { plan: ['全部'], keep: ['检验记录'] }).length, 3);
  assert.match(answer('控制计划按方案改好了', { plan: ['控制计划'] }), /^没有重算：方案里没有要改控制计划的地方/);
  assert.match(answer('作业指导书我不改了，能放行吧', { keep: ['作业指导书'] }), /^按你说的：作业指导书不动。结果和现在一样。还不能放行，7 条里 3 条没过/);
});

test('规则管不到的事说一句；问句里没提到的不说', () => {
  const only = answer('让工艺负责人先同意，能先放吗', { mentions: ['一人同意'] });
  assert.ok(only.startsWith('还不能放行') && only.endsWith('只有一位同意时，文件还是现在的样子。'));
  assert.ok(!answer('上限改成0', { edits: [{ doc: '作业指导书', field: '上限', to: '0' }], mentions: ['豁免', '隔离复检'] }).includes('\n'));
  assert.match(answer('目视检查改成抽检', { edits: [{ doc: '控制计划', field: '控制方法', to: '抽检' }] }), /这样控制够不够由工程师判断。$/);
  const [asked, limits] = ['三份上限都改成2颗', { edits: ['控制计划', '作业指导书', '检验记录'].map((doc) => ({ doc, field: '上限', to: '2' })) }];
  assert.match(answer(asked, limits), /还是 R002、R004、R005 没过：变更单要求螺母座面焊渣的上限改到 0 颗/);
  const loose = buildCase(plain(m001Texts('before')), { stage: 'upload' }).case;
  assert.match(answerReading(loose, evaluateCase(loose), asked, { ...blank, ...limits }).text, /数值本身行不行由工程师定。$/);
  assert.equal(answer('只说了别的', {}), null);
});

test('本来都对得上的，改坏了只说哪条没过', () => {
  const after = buildCase(m001Texts('after'), { caseId: 'M001', stage: 'after' }).case;
  const { text } = answerReading(after, evaluateCase(after), '上限放宽到1颗还能过吗', { ...blank, edits: [{ doc: '作业指导书', field: '上限', to: '1' }] });
  assert.match(text, /^按你说的：作业指导书的上限从 0 改成 1。重新核对，R002 没过了：变更单要求螺母座面焊渣的上限改到 0 颗，作业指导书是 1 颗。/);
});

test('漏读了“只改某份”由代码补上；零件、换人签、倒签日期各有提醒', () => {
  assert.match(answer('风险分析不用动，只改指导书行不行，控制计划那个B版也不升', { keep: ['风险分析', '控制计划 版本', '作业指导书'] }), /^按你说的：作业指导书按方案改.*风险分析、控制计划的版本不动。重新核对，7 条都对得上。\n检验记录是 2024-02-04 出的，作业指导书 B 版是 2024-02-05 修订的，检的时候还没有这一版，要按这一版重新检验，出新的检验记录。$/);
  const parts = answer('2月1号到2月5号之间下线的件我想少复检几个，抽检一下就算了，这样能放吗', { mentions: ['重新检验'] });
  assert.ok(parts.startsWith('还不能放行') && parts.includes('检多少由质量负责人定，控制计划现在写的是 100%目视检查、每件。') && !parts.includes('重新检验才能'));
  assert.match(answer('高风险审批省掉，改成班组长签，是不是就不算高风险了', { edits: [{ doc: '变更单', field: '风险等级', to: '' }], mentions: ['换人签'] }), /^还不能放行.*\n风险等级按变更的影响来评，和谁签字没关系。/);
  const early = { path: 'event.approved_at', value: '2024-01-10' };
  assert.match(answer('批准日期改成1月10号', { edits: [{ doc: '变更单', field: '批准日期', to: '2024-01-10' }] }), /\n批准日期记的是实际批准的那天。那天没有真的批准，只改日期就是造假。$/);
  assert.match(answer('那隔离复检也不用做了', { more: true }, [early]), /2024-01-10 变更批准，2024-02-05 才换版/);
  assert.ok(!answer('指导书日期改到2月5号', { edits: [{ doc: '作业指导书', field: '修订日期', to: '2024-02-05' }] }).includes('造假'));
});

test('豆包返回的 JSON：多余的丢掉，空的补上，类别不对就不用', () => {
  assert.deepEqual(cleanReading('```json\n{"kind":"change","edits":[{"doc":"SOP","field":"上限","to":0},"x",{"to":""}],"plan":"全部"}\n```'),
    { ...blank, edits: [{ doc: 'SOP', field: '上限', to: '0' }], plan: ['全部'] });
  assert.deepEqual(cleanReading('{"kind":"other"}'), { ...blank, kind: 'other' });
  for (const text of ['', '豆包的回答。', '{"kind":"pass"}', '[]']) assert.throws(() => cleanReading(text));
});

test('特性很多时只列这次变更涉及的，名字前带上特性', () => {
  const big = structuredClone(caseData);
  const plan = big.documents.find((doc) => doc.document_type === 'CONTROL_PLAN');
  const [first] = plan.fields.characteristics;
  for (let i = 0; i < 60; i += 1) plan.fields.characteristics.push({ ...structuredClone(first), process_step_id: `OP-${i}` });
  assert.equal(new Set(cellsOf(big).filter((cell) => cell.docType === 'CONTROL_PLAN' && cell.label === '上限').map((cell) => cell.name)).size, 1);
  assert.ok(listCells(big).includes('焊接 WELD-10 的螺母座面焊渣 上限=0') && listCells(big).length < 3000);
});

test('评测的问句：标注里要改的格子都有', () => {
  const asks = JSON.parse(readFileSync(new URL('../data/bench/asks.json', import.meta.url), 'utf8'));
  const names = new Set(cellsOf(caseData).map((cell) => `${listCells(caseData).split('\n')[['CHANGE', 'PROCESS_FLOW', 'PFMEA', 'CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD'].indexOf(cell.docType)].split('：')[0]} ${cell.name}`));
  assert.equal(asks.length, 100);
  for (const { question, edits = [] } of asks) for (const edit of edits) assert.ok(names.has(edit.split('=')[0]), `${question} ${edit}`);
});

test('倒签日期、零件抽检、检验早于引用的版本，各说一句', () => {
  const signed = (question, to) => answer(question, { edits: [{ doc: '作业指导书', field: '修订日期', to }] });
  assert.match(signed('我把作业指导书的修订日期倒签到1月31号', '2024-01-31'), /\n修订日期记的是实际修订的那天。那天没有真的修订，只改日期就是造假。$/);
  assert.ok(!signed('作业指导书的修订日期改到2月5号', '2024-02-05').includes('造假'));
  const tried = [{ path: 'documents.3.revision_date', value: '2024-02-05' }];
  const parts = answer('那几天的件抽 10% 看看行不行', { more: true, mentions: ['隔离复检'] }, tried);
  assert.ok(parts.startsWith('还不能放行') && parts.includes('检多少由质量负责人定') && !parts.includes('按你说的'));
  assert.match(answer('那再把隔离那批复检了，就能放行了吧', { more: true }, tried), /^按你说的：作业指导书的修订日期从/);
  const early = answer('指导书升到B版，日期2月5号，上限0', { edits: [['版本', 'B'], ['修订日期', '2024-02-05'], ['上限', '0']].map(([field, to]) => ({ doc: '作业指导书', field, to })) });
  assert.ok(early.endsWith('重新核对，7 条都对得上。\n检验记录是 2024-02-04 出的，作业指导书 B 版是 2024-02-05 修订的，检的时候还没有这一版，要按这一版重新检验，出新的检验记录。'));
  assert.deepEqual(check.cautions, []);
});

test('豆包冒充程序的结论时换掉；次数用完时说一声', async () => {
  const ask = async (llm, limited) => {
    const { reply } = answerQuestion({ check, caseData, glossary: [], accuracy: null, history: [], question: '谁来定用哪个规格' }, { llm, limited });
    let text = '';
    for await (const part of reply.parts()) text = part.replace ? part.text : text + part.text;
    return [text, reply.by];
  };
  const fake = { complete: async () => '{"kind":"other"}', async* stream() { yield '按你说'; yield '的：上限改成 0。重新核对，还是 3 条没过。'; } };
  const [text, by] = await ask(fake);
  assert.ok(by === 'code' && text.startsWith('没认出“') && text.includes('没有重算'));
  const [used] = await ask(createMockLlm({ fail: true }), () => true);
  assert.ok(used.endsWith('\n豆包次数用完了，这句按固定说法认的。'));
});

test('谁来答：改动由代码答，问别的交给豆包，读不出来退回按句式认', async () => {
  const ask = async (question, read, history = []) => {
    const llm = createMockLlm({ read });
    const { reply } = answerQuestion({ check, caseData, glossary: [], accuracy: null, history, question }, { llm });
    let text = '';
    for await (const part of reply.parts()) text = part.replace ? part.text : text + part.text;
    return { text, by: reply.by, read: reply.read, tried: reply.tried, calls: llm.calls };
  };
  const edit = { kind: 'change', edits: [{ doc: '', field: '上限', to: '0' }] };
  const changedBy = await ask('上限我改成0了 那个红框是不是就没了', () => edit);
  assert.deepEqual([changedBy.by, changedBy.read], ['code', true]);
  assert.equal((await ask('指导书上限改成0能过吗', () => edit)).calls.length, 1);
  assert.ok(changedBy.text.startsWith('没说哪份文件，按作业指导书算。'));
  const other = await ask('规则能不能我自己改一条', () => ({ kind: 'other' }));
  assert.deepEqual([other.text, other.by, other.read, other.calls.length], ['豆包的回答。', 'doubao', false, 2]);
  assert.equal((await ask('作业指导书上限改成 0，还有哪几条过不了', () => edit)).calls.length, 0);
  assert.equal((await ask('还有哪几条过不了', () => edit)).calls.length, 0);
  assert.match((await ask('控制计划不动，其他都按方案改，能放行吗', () => null)).text, /^控制计划不动，其余按方案改/);
  const before = [{ role: 'user', content: '指导书上限改成0呢' }, { role: 'assistant', content: changedBy.text, tried: changedBy.tried }];
  const next = await ask('那日期也往后挪到2月5号呢', () => ({ kind: 'change', more: true, edits: [{ doc: '', field: '修订日期', to: '2024-02-05' }] }), before);
  assert.match(next.text, /作业指导书的上限从 1 改成 0，作业指导书的修订日期从 2024-01-10 改成 2024-02-05。重新核对，R002、R004 对得上了，还有 R005 没过/);
  assert.ok(next.calls[0][0].content.includes('已经试过的改动：作业指导书的上限=0'));
  const then = [...before, { role: 'user', content: '那日期也往后挪到2月5号呢' }, { role: 'assistant', content: next.text, tried: next.tried }, { role: 'user', content: '为什么' }, { role: 'assistant', content: '豆包的回答。', tried: null }];
  for (const more of [true, false]) assert.match((await ask('这样能放行了吗', () => ({ kind: 'status', more }), then)).text, /^按你说的：.*还有 R005 没过/);
  const half = [...then, { role: 'user', content: '那控制计划换个版本号呢' }, { role: 'assistant', content: '没有重算：', tried: next.tried }];
  assert.match((await ask('换成 C 版', () => ({ kind: 'change', more: true, edits: [{ doc: '', field: '版本', to: 'C' }] }), half)).text, /控制计划的版本从 B 改成 C/);
  assert.match((await ask('能放行了吗', () => ({ kind: 'status' }), then)).text, /^还不能放行，7 条里 3 条没过/);
  assert.match((await ask('版本也升到 B2 呢', () => ({ kind: 'change', more: true, edits: [{ doc: '', field: '版本', to: 'B2' }] }), then)).text, /^没说哪份文件，按作业指导书算。.*作业指导书的版本从 A 改成 B2/);
  assert.match((await ask('只把检验记录日期改成2024-02-09', () => ({ kind: 'change', edits: [{ doc: '检验记录', field: '修订日期', to: '2024-02-09' }] }), then)).text, /^按你说的：检验记录的修订日期从 2024-02-04 改成 2024-02-09。重新核对，和现在一样/);
});
