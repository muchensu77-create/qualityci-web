import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyResolution, draftPlan, evaluateCase, parseDocument, partsOf, remainingAdvice } from '../src/core/index.js';
import { suggestRevision } from '../src/core/revision.js';
import { buildCase, editLine, m001Text, m001Texts, plain } from './helpers.js';

const today = '2026-12-19';
const MAXIMUM = 'maximum:weld-10\nctq-nut-seat-spatter';
const REACTION = 'reaction_plan:weld-10\nctq-nut-seat-spatter';
const uploaded = (texts) => buildCase(texts, { stage: 'upload' });
const shown = ({ changes }) => changes.map(({ docType, label, from, to }) => [docType, label, from, to]);

function repairAndReparse({ case: caseData, sources }, plan) {
  const next = applyResolution(caseData, sources, plan);
  const parts = partsOf(next.case);
  for (const [type, { lines }] of Object.entries(next.sources)) assert.deepEqual(parseDocument(type, lines.join('\n')).partial, parts[type], type);
  return evaluateCase(next.case);
}

test('变更单写明了改到 0：不用再问，只改作业指导书，已批准的检验记录不动', () => {
  const draft = uploaded(m001Texts('before'));
  const plan = draftPlan(draft.case, draft.sources, { answers: { [MAXIMUM]: '1' }, today });
  assert.deepEqual([plan.questions, plan.open, plan.problem], [[], [], null]);
  assert.deepEqual(shown(plan), [['SOP', '版本', 'A', 'B'], ['SOP', '修订日期', '2024-01-10', today], ['SOP', '上限', 1, 0]]);
  const check = repairAndReparse(draft, plan);
  assert.equal(check.gate, 'CLEAR');
  assert.match(check.cautions[0].text, /检的时候还没有这一版，要按这一版重新检验/);
});

test('作业指导书换成别的版本号，检验记录就要按新版重做', () => {
  const draft = uploaded(m001Texts('before'));
  const plan = draftPlan(draft.case, draft.sources, { revisions: { SOP: { revision: 'C' } }, today });
  assert.deepEqual(shown(plan).filter(([type]) => type === 'INSPECTION_RECORD'), [
    ['INSPECTION_RECORD', '版本', 'B', 'C'], ['INSPECTION_RECORD', '修订日期', '2024-02-04', today], ['INSPECTION_RECORD', '引用的作业指导书版本', 'B', 'C'],
  ]);
  assert.equal(repairAndReparse(draft, plan).gate, 'CLEAR');
});

test('变更单没写明，选定上限 0：SOP 换成 B 版，控制计划和检验记录不动', () => {
  const draft = uploaded(plain(m001Texts('before')));
  const plan = draftPlan(draft.case, draft.sources, { answers: { [MAXIMUM]: '0' }, today });
  assert.deepEqual(plan.questions.map((item) => item.options.map((option) => option.value)), [['0', '1']]);
  assert.deepEqual(shown(plan), [['SOP', '版本', 'A', 'B'], ['SOP', '修订日期', '2024-01-10', today], ['SOP', '上限', 1, 0]]);
  assert.deepEqual(plan.hold, { from: '2024-02-01', to: today, documents: ['SOP'] });
  assert.equal(plan.problem, null);
  assert.deepEqual(remainingAdvice(draft.case, draft.sources, plan.changes), []);
  assert.equal(repairAndReparse(draft, plan).gate, 'CLEAR');
});

test('选定上限 1：控制计划和检验记录换版，引用跟着改', () => {
  const draft = uploaded(plain(m001Texts('before')));
  const plan = draftPlan(draft.case, draft.sources, { answers: { [MAXIMUM]: '1' }, today });
  assert.deepEqual(plan.revised.map((item) => [item.docType, item.revision]), [['CONTROL_PLAN', 'C'], ['SOP', 'B'], ['INSPECTION_RECORD', 'C']]);
  assert.ok(shown(plan).some((item) => item.join() === 'INSPECTION_RECORD,引用的控制计划版本,B,C'));
  assert.equal(repairAndReparse(draft, plan).gate, 'CLEAR');
});

test('不选以哪个为准时，规格冲突还留着，并指出还没选', () => {
  const draft = uploaded(plain(m001Texts('before')));
  const { changes, open } = draftPlan(draft.case, draft.sources, { today });
  assert.deepEqual(open.map((item) => item.title), ['焊接 WELD-10 螺母座面焊渣的上限以哪个为准']);
  const rest = remainingAdvice(draft.case, draft.sources, changes);
  assert.deepEqual(rest.map((item) => item.rule), ['R002']);
});

test('空着的反应计划可以直接填，带逗号也写得回原文', () => {
  const texts = m001Texts('after');
  texts.CONTROL_PLAN = editLine(texts.CONTROL_PLAN, 8, (line) => line.replace(/[^,]*$/, ''));
  const draft = uploaded(texts);
  const plan = draftPlan(draft.case, draft.sources, { answers: { [REACTION]: '隔离,返工,复检' }, today });
  assert.deepEqual(plan.questions.map((item) => item.key), [REACTION]);
  assert.equal(repairAndReparse(draft, plan).gate, 'CLEAR');
});

test('反应计划在格子里换了行，改同一行的别的格子不会把它截断', () => {
  const texts = m001Texts('after');
  texts.CONTROL_PLAN = texts.CONTROL_PLAN.replace('100%目视检查', '').replace('隔离、清除焊渣、复检；损伤时升级评审', '"隔离\n清除焊渣、复检"');
  const draft = uploaded(texts);
  const plan = draftPlan(draft.case, draft.sources, { answers: { 'control_method:weld-10\nctq-nut-seat-spatter': '目视' }, today });
  const check = repairAndReparse(draft, plan);
  assert.equal(check.gate, 'CLEAR');
  assert.equal(check.matrix.rows.find((row) => row.label === '反应计划').cells.CONTROL_PLAN.text, '隔离\n清除焊渣、复检');
});

test('换了表头的文件也改得到对应的格子', () => {
  const texts = m001Texts('before');
  texts.SOP = editLine(m001Text('before', 'SOP'), 7, () => 'Process,Characteristic,Target,LSL,USL,Unit');
  const draft = uploaded({ ...texts, SOP: m001Text('before', 'SOP') });
  draft.sources.SOP.lines = texts.SOP.trimEnd().split('\n');
  const plan = draftPlan(draft.case, draft.sources, { answers: { [MAXIMUM]: '0' }, today });
  assert.equal(applyResolution(draft.case, draft.sources, plan).sources.SOP.lines[7], 'WELD-10,CTQ-NUT-SEAT-SPATTER,0,0,0,visible_particle');
});

test('新版本和日期填得不对会说明', () => {
  const draft = uploaded(m001Texts('before'));
  const problem = (revision, date) => draftPlan(draft.case, draft.sources, { answers: { [MAXIMUM]: '0' }, revisions: { SOP: { revision, date } }, today }).problem;
  assert.equal(problem('A', today), '作业指导书的新版本不能还是 A。');
  const later = uploaded({ ...m001Texts('before'), SOP: editLine(m001Text('before', 'SOP'), 3, () => '版本,E') });
  const back = draftPlan(later.case, later.sources, { answers: { [MAXIMUM]: '0' }, revisions: { SOP: { revision: 'A' } }, today });
  assert.equal(back.problem, '作业指导书现行 E 版，新版本不能往回写成 A。');
  assert.equal(problem('B', '2024-01-31'), '作业指导书的修订日期不能早于批准日期 2024-02-01。');
  assert.equal(problem('B', '明天'), '作业指导书的修订日期要写成 2024-02-01 这样。');
  const early = { SOP: { revision: 'C', date: '2026-12-20' }, INSPECTION_RECORD: { date: '2026-12-19' } };
  assert.equal(draftPlan(draft.case, draft.sources, { answers: { [MAXIMUM]: '0' }, revisions: early, today }).problem, '检验记录要在作业指导书换版以后重新检验，日期不能早于 2026-12-20。');
});

test('建议的新版本号', () => {
  const cases = [['A'], ['A', 'B'], ['C', 'B'], ['B2'], ['3'], ['01'], ['A09'], ['Z'], [null]];
  assert.deepEqual(cases.map((args) => suggestRevision(...args)), ['B', 'B', 'D', 'B3', '4', '02', 'A10', 'Z2', 'A']);
});

test('只有 SOP 版本旧、检验记录引用新版时，先问哪边对', () => {
  const texts = m001Texts('after');
  texts.SOP = editLine(texts.SOP, 3, () => '版本,A');
  const draft = uploaded(texts);
  const ask = (answer) => draftPlan(draft.case, draft.sources, { answers: answer ? { 'reference:SOP': answer } : {}, today });
  assert.equal(ask().open[0].title, '检验记录引用作业指导书 B 版，现行是 A 版，哪边对');
  assert.deepEqual(ask().changes, []);
  assert.deepEqual(ask('document').revised.map((item) => [item.docType, item.revision]), [['SOP', 'B']]);
  assert.deepEqual(shown(ask('record')).filter(([type]) => type === 'SOP'), []);
  assert.ok(shown(ask('record')).some((item) => item.join() === 'INSPECTION_RECORD,引用的作业指导书版本,B,A'));
  for (const answer of ['document', 'record']) assert.equal(repairAndReparse(draft, ask(answer)).gate, 'CLEAR', answer);
});
