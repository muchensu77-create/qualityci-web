import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gateOf, runRules } from '../src/core/rules.js';
import { applyMutation, buildCase, m001Texts, mutations, readJson, statuses } from './helpers.js';

const baseline = readJson('bench/baseline.json');
const ALL_PASS = { R001: 'PASS', R002: 'PASS', R003: 'PASS', R004: 'PASS', R005: 'PASS', R006: 'PASS', R007: 'PASS' };

for (const mutation of mutations()) {
  test(`变异件 ${mutation.mutation_id}`, () => {
    const expected = Object.fromEntries(
      Object.entries(mutation.expected_rule_statuses).map(([rule, status]) => [rule.replace('QCI-', ''), status]),
    );
    assert.deepEqual(statuses(runRules(applyMutation(baseline, mutation))), expected);
  });
}

test('变异件一共 30 组 210 个状态', () => {
  const counts = {};
  for (const mutation of mutations()) {
    for (const status of Object.values(mutation.expected_rule_statuses)) counts[status] = (counts[status] ?? 0) + 1;
  }
  assert.deepEqual(counts, { PASS: 170, CONTRADICTED: 28, UNVERIFIABLE: 12 });
});

test('基线 7 条全过', () => {
  assert.deepEqual(statuses(runRules(baseline)), ALL_PASS);
});

test('基线缺风险等级，只有 R007 缺证据', () => {
  const changed = structuredClone(baseline);
  delete changed.event.risk_level;
  assert.deepEqual(statuses(runRules(changed)), { ...ALL_PASS, R007: 'UNVERIFIABLE' });
});

test('M001 改之前三处对不上，改之后全过', () => {
  const before = runRules(buildCase(m001Texts('before')).case);
  assert.deepEqual(statuses(before), { ...ALL_PASS, R002: 'CONTRADICTED', R004: 'CONTRADICTED', R005: 'CONTRADICTED' });
  assert.equal(gateOf(before), 'BLOCK');

  const after = runRules(buildCase(m001Texts('after')).case);
  assert.deepEqual(statuses(after), ALL_PASS);
  assert.equal(gateOf(after), 'CLEAR');
});

test('M001 的证据指到具体的行', () => {
  const rules = runRules(buildCase(m001Texts('before')).case);
  const lines = (rule) => rules.find((item) => item.rule === rule).evidence.map((item) => [item.docType, item.line]);
  assert.deepEqual(lines('R002'), [['CHANGE', 8], ['CONTROL_PLAN', 8], ['SOP', 8], ['INSPECTION_RECORD', 8]]);
  assert.deepEqual(lines('R005'), [['INSPECTION_RECORD', 10], ['SOP', 3], ['INSPECTION_RECORD', 11], ['CONTROL_PLAN', 3]]);
  assert.ok(lines('R004').some(([type, line]) => type === 'SOP' && line === 5));
});

test('特殊特性认得常见记号，认不出或空着算缺证据', () => {
  const judge = (mark) => {
    const texts = m001Texts('after');
    texts.PFMEA = texts.PFMEA.replace(',是,', `,${mark},`);
    texts.CONTROL_PLAN = texts.CONTROL_PLAN.replace('100%目视检查', '');
    return runRules(buildCase(texts).case)[2].status;
  };
  for (const mark of ['是', '√', 'SC', 'CC', '★', '◆', '关键']) assert.equal(judge(mark), 'CONTRADICTED', mark);
  for (const mark of ['', '待定']) assert.equal(judge(mark), 'UNVERIFIABLE', mark);
  assert.equal(judge('否'), 'PASS');
});

test('先批准后又拒绝，不管写法都不算通过', () => {
  for (const word of ['驳回', '拒绝', '不批准', '退回', '未批准', '再议']) {
    const texts = m001Texts('after');
    texts.CHANGE = texts.CHANGE.replace('工艺负责人,批准,2', `工艺负责人,批准,2\n质量负责人,${word},2`);
    assert.equal(runRules(buildCase(texts).case)[6].status, 'CONTRADICTED', word);
  }
});

test('同一工序漏写另一个特性，不说成写错了位置', () => {
  const texts = m001Texts('after');
  texts.CHANGE = texts.CHANGE.replace('受影响特性,CTQ-NUT-SEAT-SPATTER', '受影响特性,CTQ-NUT-SEAT-SPATTER;CTQ-GAP').replace('WELD-10,CTQ-NUT-SEAT-SPATTER\n', 'WELD-10,CTQ-NUT-SEAT-SPATTER\nWELD-10,CTQ-GAP\n');
  const rules = runRules(buildCase(texts).case);
  assert.equal(rules[1].status, 'UNVERIFIABLE');
  assert.ok(rules[1].summary.includes('作业指导书没有焊接 WELD-10 CTQ-GAP 的规格行'), rules[1].summary);
});

test('单位写“颗”和 visible_particle 是一回事', () => {
  const texts = m001Texts('after');
  texts.SOP = texts.SOP.replace('visible_particle', '颗');
  assert.equal(runRules(buildCase(texts).case)[1].status, 'PASS');
  texts.SOP = texts.SOP.replace('颗', 'particle_per_cm2');
  assert.equal(runRules(buildCase(texts).case)[1].summary, '作业指导书里螺母座面焊渣的单位是颗/cm²，控制计划、检验记录是颗。');
});
