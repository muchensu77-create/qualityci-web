import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyResolution, evaluateCase, toCsvReport, toHtmlReport, verifyAgainstSource } from '../src/core/index.js';
import { describeCheck } from '../src/core/describe.js';
import { askPartOfPlan, askWhatIf, describeWhatIf, triesChange } from '../src/core/whatif.js';
import { buildCase, editLine, m001Text, m001Texts, mutations, applyMutation, plain, readJson } from './helpers.js';

const baselineTexts = () => ({
  ...m001Texts('before'),
  SOP: editLine(editLine(editLine(m001Text('before', 'SOP'), 3, () => '版本,B'), 5, () => '修订日期,2024-02-03'), 8, (line) => line.replace('0,0,1', '0,0,0')),
});
const actions = (check) => check.resolution.items.map((item) => item.action);

test('M001 的方案只改 SOP，改完和改之后的文件一字不差', () => {
  const { case: caseData, sources } = buildCase(m001Texts('before'));
  const { resolution } = evaluateCase(caseData);
  assert.equal(resolution.id, 'RES-SYN-001');
  assert.deepEqual(resolution.hold, { from: '2024-02-01', to: '2024-02-05', documents: ['SOP'] });

  assert.deepEqual(resolution.changes.map(({ docType, label, from, to }) => [docType, label, from, to]), [['SOP', '版本', 'A', 'B'], ['SOP', '修订日期', '2024-01-10', '2024-02-05'], ['SOP', '上限', 1, 0]]);

  const next = applyResolution(caseData, sources, resolution);
  const expected = buildCase(m001Texts('after'), { caseId: 'M001', stage: 'after' });
  assert.deepEqual(next.sources, expected.sources);
  assert.deepEqual(next.case, expected.case);
  assert.equal(evaluateCase(next.case).gate, 'CLEAR');
  assert.equal(caseData.stage_no, 'before');
});

test('自己上传的文件给逐条修改建议：变更单写明的照它改，没写明的只列选项', () => {
  const stated = actions(evaluateCase(buildCase(m001Texts('before'), { stage: 'upload' }).case));
  assert.deepEqual(stated, ['重新修订，日期不早于 2024-02-01', '焊接 WELD-10 螺母座面焊渣的上限改成 0，变更单写明了', '作业指导书换成 B 版以后就对得上，记录不用改']);

  const check = evaluateCase(buildCase(plain(m001Texts('before')), { stage: 'upload' }).case);
  assert.equal(check.resolution.kind, 'advice');
  const spec = check.resolution.items.find((item) => item.rule === 'R002');
  assert.deepEqual(spec.options, [{ value: '0', text: '0', docs: ['控制计划', '检验记录'] }, { value: '1', text: '1', docs: ['作业指导书'] }]);
  assert.ok(actions(check).includes('重新修订，日期不早于 2024-02-01'));

  const texts = baselineTexts();
  texts.INSPECTION_RECORD = editLine(texts.INSPECTION_RECORD, 10, () => 'SOP,SOP-AXLE-SYN,A');
  assert.deepEqual(actions(evaluateCase(buildCase(texts, { stage: 'upload' }).case)), ['按现行的 B 版重新检验，出新的检验记录']);
});

test('每个没过的变异件都有修改建议', () => {
  const baseline = readJson('bench/baseline.json');
  for (const mutation of mutations()) {
    const check = evaluateCase(applyMutation(baseline, mutation));
    if (check.gate === 'CLEAR') assert.equal(check.resolution, null);
    else {
      const covered = new Set(check.resolution.items.map((item) => item.rule));
      assert.ok(check.resolution.items.length > 0 && covered.size > 0, mutation.mutation_id);
    }
  }
});

test('带豁免的旧流程图可以过，去掉豁免就不过', () => {
  const texts = baselineTexts();
  texts.PROCESS_FLOW = editLine(texts.PROCESS_FLOW, 5, () => '修订日期,2024-01-15');
  assert.equal(evaluateCase(buildCase(texts).case).rules[3].status, 'CONTRADICTED');
  texts.CHANGE += 'WVR-SYN-001,PF-AXLE-SYN,2,修订日期例外,质量负责人;工艺负责人,2024-01-15,2024-02-15,WaiverRegister#WVR-SYN-001\n';
  const check = evaluateCase(buildCase(texts).case);
  assert.equal(check.gate, 'CLEAR');
});

test('编号、版本、日期、数值要在原文那一行找得到', () => {
  const { case: caseData, sources } = buildCase(m001Texts('before'));
  assert.ok(verifyAgainstSource(caseData, sources).every((item) => item.found));
  caseData.documents[3].fields.characteristics[0].specification.maximum = 5;
  const lost = verifyAgainstSource(caseData, sources).filter((item) => !item.found);
  assert.deepEqual(lost.map(({ docType, value, line }) => [docType, value, line]), [['SOP', 5, 8]]);
});

test('导出的报告带结论、行号，并转义文件里的尖括号和公式', () => {
  const texts = m001Texts('before');
  texts.CHANGE = editLine(texts.CHANGE, 8, () => '变更内容,=1+1<img src=x onerror=alert(1)>');
  const { case: caseData, sources } = buildCase(texts);
  const check = { ...evaluateCase(caseData), id: 'T1', approvals: [], createdAt: '2026-12-19T01:00:00.000Z' };
  const html = toHtmlReport(check, sources);
  assert.ok(html.includes('不放行，7 条里 3 条没过') && html.includes('第 8 行'));
  assert.ok(!html.includes('<img'));
  const csv = toCsvReport(check);
  assert.ok(csv.startsWith('\uFEFF') && csv.includes('1（对不上）'));
});

test('写了但读不懂的值，说出原来写的是什么', () => {
  const texts = m001Texts('after');
  texts.SOP = editLine(editLine(texts.SOP, 5, () => '修订日期,下周三'), 8, (line) => line.replace('0,0,0', '0,0,不超过一个'));
  const { case: caseData } = buildCase(texts, { stage: 'upload' });
  const check = evaluateCase(caseData);
  assert.equal(check.rules[1].summary, '作业指导书的上限写的是“不超过一个”，不是数字。');
  assert.equal(check.rules[3].summary, '作业指导书的修订日期写的是“下周三”，认不出日期。');
  assert.equal(check.matrix.rows.find((row) => row.key === 'revision_date').cells.SOP.text, '下周三');
});

test('整份没有、没批准、没写版本时，建议只说要紧的那一条', () => {
  const advise = (edit) => {
    const { case: caseData } = buildCase(m001Texts('after'), { stage: 'upload' });
    edit(caseData.documents);
    return actions(evaluateCase(caseData));
  };
  assert.deepEqual(advise((documents) => documents.splice(3, 1)), ['补上作业指导书']);
  assert.deepEqual(advise((documents) => { documents[3].status = '草稿'; }), ['换成已批准的作业指导书']);
  assert.deepEqual(advise((documents) => { documents[3].revision = null; }), ['先补上作业指导书的版本，再核对引用']);
  const flipped = buildCase(m001Texts('after'), { stage: 'upload' }).case;
  flipped.documents[3].fields.characteristics[0].specification.minimum = 1;
  assert.equal(evaluateCase(flipped).rules[1].summary, '作业指导书的下限 1 高于目标值 0。');
});

test('SOP 还是草稿时说没批准，同一句话只说一遍', () => {
  const texts = m001Texts('after');
  texts.SOP = editLine(texts.SOP, 4, () => '状态,草稿');
  const text = describeCheck(evaluateCase(buildCase(texts, { stage: 'upload' }).case));
  assert.equal(text, '作业指导书还没批准，没法核对。');
  texts.CONTROL_PLAN = editLine(texts.CONTROL_PLAN, 4, () => '状态,草稿');
  assert.equal(describeCheck(evaluateCase(buildCase(texts, { stage: 'upload' }).case)), '控制计划、作业指导书还没批准，没法核对。');
  const cited = m001Texts('after');
  cited.SOP = editLine(cited.SOP, 4, () => '状态,草稿');
  cited.INSPECTION_RECORD = cited.INSPECTION_RECORD.replace('CP-AXLE-SYN,B', 'CP-AXLE-SYN,A');
  assert.equal(describeCheck(evaluateCase(buildCase(cited, { stage: 'upload' }).case)), '作业指导书还没批准，没法核对。');
});

test('只说频次也知道改的是控制计划，问句的尾巴不算值', () => {
  const { edits } = askWhatIf(buildCase(m001Texts('before'), { stage: 'upload' }).case, '频次改成每月一次会怎样');
  assert.deepEqual(edits, [{ docType: 'CONTROL_PLAN', label: '频次', from: '每件', to: '每月一次' }]);
});

const asked = (question, stage = 'before') => askWhatIf(buildCase(m001Texts(stage), { stage: 'upload' }).case, question);
const said = ({ edits }) => edits.map(({ docType, label, to }) => `${docType} ${label} ${to}`);

test('试问不靠动词表：降到、设为、升级到、推迟到都认', () => {
  for (const question of ['SOP 上限降到 0，还有哪几条过不了', 'SOP 上限设为 0 会怎样', '如果 SOP 上限是 0 呢', 'SOP 上限从 1 减到 0', 'SOP 的最大值调成 0，7 条能过几条']) assert.deepEqual(said(asked(question)), ['SOP 上限 0'], question);
  const all = asked('SOP 上限降到 0，版本升级到 B，日期推迟到 2024-02-05，还有哪几条过不了');
  assert.deepEqual(said(all), ['SOP 上限 0', 'SOP 版本 B', 'SOP 修订日期 2024-02-05']);
  assert.equal(all.check.gate, 'CLEAR');
  assert.deepEqual(said(asked('控制计划和检验记录的上限都改成 1 会怎样')), ['CONTROL_PLAN 上限 1', 'INSPECTION_RECORD 上限 1']);
  assert.deepEqual(said(asked('把控制计划的反应计划删掉会怎样')), ['CONTROL_PLAN 反应计划 空']);
  assert.deepEqual(said(asked('SOP 的上限和目标值都改成 2 会怎样')), ['SOP 目标值 2', 'SOP 上限 2']);
  for (const question of ['SOP 的上下限改成 1 到 3 会怎样', 'SOP 的上下限分别改成 1、3 会怎样', 'SOP 的范围放宽到 1~3 会怎样']) assert.deepEqual(said(asked(question)), ['SOP 下限 1', 'SOP 上限 3'], question);
  assert.deepEqual(said(asked('SOP 的上下限都改成 2 会怎样')), ['SOP 下限 2', 'SOP 上限 2']);
  assert.deepEqual(said(asked('检验记录引用的 SOP 换成 A 版会怎样')), ['INSPECTION_RECORD 引用的作业指导书版本 A']);
});

test('试问有没认出来的，说清是哪半句，不给结论', () => {
  const part = asked('SOP 上限降到 0，日期推迟到下周三，还有哪几条过不了');
  assert.deepEqual([said(part), part.missed], [['SOP 上限 0'], ['日期推迟到下周三']]);
  const text = describeWhatIf(part);
  assert.ok(text.startsWith('没认出“日期推迟到下周三”') && text.includes('作业指导书的上限从 1 改成 0') && !text.includes('没过'));
  assert.equal(asked('SOP 的上限和下限改成 3 和 1 会怎样').missed.length, 1);
  assert.deepEqual(asked('上限改成 0 会怎样').missed, ['上限改成 0 会怎样']);
  assert.deepEqual(asked('把 SOP 的版本升到最新').missed, ['把 SOP 的版本升到最新']);
});

test('问原因、问现状、问别的，不当成试问', () => {
  for (const question of ['SOP 上限是多少', 'SOP 为什么要改成 B2 版', '检验记录引用的是哪一版 SOP', '什么是特殊特性', '哪份文件没跟上', 'SOP 怎么改才能放行', '这批零件怎么办', '控制计划的上限是 0，SOP 呢', '谁批准了第 2 版', '因为什么不放行']) assert.equal(asked(question), null, question);
});

test('平常的提问里有数字，也不当成试问', () => {
  for (const question of ['M001 能放行了吗', '还有哪几条过不了', 'ECO-SYN-001 第 2 版有没有问题', '2024-02-01 批准的这次变更能放行吗', '1 颗焊渣会怎样', '留 1 颗焊渣会怎么样', '38 万辆召回，如果再发生怎么办', '这 6 份文件还差什么', '7 条都能过吗', 'SOP 第 8 行有问题吗', '如果 SOP 一直不改会怎样', 'A 版 SOP 还能用吗', 'SOP 要换成第几版', '要改几份文件', '3 条没过是哪 3 条']) assert.equal(asked(question), null, question);
});

test('“别改成 0，改成 2”按后半句算；本来就是这个值的说出来；只说修订的也认日期', () => {
  assert.deepEqual(said(asked('SOP 上限别改成 0，改成 2 会怎样')), ['SOP 上限 2']);
  assert.ok(describeWhatIf(asked('把控制计划和 SOP 的上限都改成 1')).startsWith('作业指导书的上限本来就是 1。控制计划的上限从 0 改成 1 以后'));
  assert.deepEqual(said(asked('SOP 出 C 版，2024-02-06 修订，上限 0，能过吗')), ['SOP 版本 C', 'SOP 修订日期 2024-02-06', 'SOP 上限 0']);
});

test('说了要动、没说清哪一项的，由代码说没重算，不交给豆包', () => {
  for (const question of ['上限给它压到 0 呢', '把日期填成 2 月 5 日就能过了吗', '检验记录重做一份还差什么', '补个豁免能过吗', '都按控制计划来，还剩几条']) {
    const result = asked(question);
    assert.deepEqual([result.edits.length, result.missed.length], [0, 1], question);
    assert.match(describeWhatIf(result), /^没认出“.+没有重算。按现在的内容，7 条里 3 条没过。/);
  }
  for (const question of ['能不能先放行，后面再补', '检验记录要不要重做', '为什么要 0 颗，1 颗不行吗', '检验记录为什么也要改', '你能帮我改文件吗']) assert.equal(asked(question), null, question);
});

test('没说哪一格、单位和旧值只对得上一格的，就是那一格', () => {
  assert.deepEqual(said(asked('作业指导书 1 颗改 0 颗，能放行吗')), ['SOP 上限 0']);
  assert.deepEqual(said(asked('作业指导书改成 0 颗会怎样')), ['SOP 上限 0']);
  assert.equal(asked('如果控制计划放宽到 1 颗').missed.length, 1);
});

test('只改一份文件，单独套方案里的那几处重算，并说明检验记录引的是哪一版', () => {
  const { case: caseData } = buildCase(m001Texts('before'), { caseId: 'M001', stage: 'before' });
  const { changes } = evaluateCase(caseData).resolution;
  const ask = (question) => askPartOfPlan(caseData, question, changes);
  assert.equal(ask('只改作业指导书不动检验记录，能过吗'), '只按方案改作业指导书（版本改成 B，修订日期改成 2024-02-05，上限改成 0）以后，7 条都对得上。检验记录是 2024-02-04 出的，作业指导书 B 版是 2024-02-05 修订的，检的时候还没有这一版，要按这一版重新检验，出新的检验记录。');
  assert.ok(ask('检验记录不动行吗').startsWith('检验记录不动，其余按方案改（作业指导书版本改成 B，'));
  assert.ok(ask('如果只改 SOP 的上限，还剩几条没过').startsWith('只按方案改作业指导书（上限改成 0）以后，还有 R004、R005 没过'));
  assert.equal(ask('只改控制计划能过吗'), '方案里没有要改控制计划的地方，没有重算。');
  for (const question of ['为什么不能只改作业指导书', '作业指导书改到哪一版了', '检验记录要重做吗']) assert.equal(ask(question), null, question);
  assert.equal(asked('只改作业指导书不动检验记录，能过吗').missed.length, 1);
  assert.deepEqual(said(asked('作业指导书从 1 颗减到 0 颗，还差什么')), ['SOP 上限 0']);
});

test('既说要动文件又问过不过的，归代码答；只问其中一样的不归', () => {
  for (const question of ['两处都调一下能全过吗', '把日期补上就够了吧', '变更单提前批准是不是就行了', '作业指导书删掉上限能过吗']) assert.ok(triesChange(question), question);
  for (const question of ['改文件要谁同意', '检验记录为什么要重新出', '换版以后旧文件怎么处理', '能放行了吗', '还差什么', '重新检验要不要停线', '能帮我下载改好的文件吗']) assert.ok(!triesChange(question), question);
});
