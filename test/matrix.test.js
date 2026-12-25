import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateCase, listFields, readValue, setPath } from '../src/core/index.js';
import { buildMatrix, markDisagreement } from '../src/core/matrix.js';
import { applyMutation, buildCase, m001Texts, mutations, readJson } from './helpers.js';

const baseline = readJson('bench/baseline.json');
const badCells = (matrix) => matrix.rows.flatMap((row) => Object.entries(row.cells)
  .filter(([, cell]) => cell.state === 'bad').map(([type]) => `${row.label}/${type}`));

test('M001 的断点落在 SOP 和检验记录', () => {
  const matrix = buildMatrix(buildCase(m001Texts('before')).case);
  assert.deepEqual(badCells(matrix), [
    '引用的作业指导书/SOP', '引用的作业指导书/INSPECTION_RECORD', '修订日期/SOP', '上限/SOP',
  ]);
  assert.deepEqual(badCells(buildMatrix(buildCase(m001Texts('after')).case)), []);
});

test('格子带着原文行号', () => {
  const { rows } = buildMatrix(buildCase(m001Texts('before')).case);
  const maximum = rows.find((row) => row.label === '上限');
  assert.deepEqual(maximum.cells.SOP, {
    text: '1', line: 8, state: 'bad', edit: { path: 'documents.3.fields.characteristics.0.specification.maximum', kind: 'number' },
  });
  assert.deepEqual(maximum.cells.PFMEA, { text: '', line: null, state: 'na' });
});

function assertConsistent(caseData, name) {
  const { gate, rules, matrix: { rows }, resolution } = evaluateCase(caseData);
  for (const { rule, status, summary, evidence } of rules) {
    const states = rows.filter((row) => row.rules.includes(rule)).flatMap((row) => Object.values(row.cells).map((cell) => cell.state));
    if (status === 'CONTRADICTED') assert.ok(states.includes('bad'), `${name} ${rule}`);
    if (status === 'UNVERIFIABLE') assert.ok(states.includes('missing'), `${name} ${rule}`);
    assert.doesNotMatch(summary + evidence.map((item) => item.value ?? '').join(), /undefined|null|NaN/, `${name} ${rule}`);
  }
  if (gate === 'CLEAR') assert.ok(rows.every((row) => row.status === 'ok'), name);
  else assert.ok(resolution.changes?.length || resolution.items.length, `${name} 没有修改建议`);
}

test('30 组变异件的对照台、建议和规则结论一致', () => {
  for (const mutation of mutations()) assertConsistent(applyMutation(baseline, mutation), mutation.mutation_id);
});

test('任何一个字段清空或改掉，对照台、建议和规则结论都一致', () => {
  const samples = {
    date: ['', '2024-01-10', '2024-03-01'], number: ['', '-1', '5'], risk: ['', '中'], flag: ['', '否'], status: ['', '草稿'],
    result: ['', '不通过'], role: ['', '质量负责人'], decision: ['', '驳回'], list: ['', 'WELD-10'], text: ['', 'B'],
  };
  for (const stage of ['before', 'after']) {
    const { case: caseData } = buildCase(m001Texts(stage), { caseId: 'M001', stage });
    for (const { docType, path, kind } of listFields(caseData)) {
      for (const raw of samples[kind]) {
        const changed = structuredClone(caseData);
        setPath(changed, path, readValue(kind, raw).value);
        assertConsistent(changed, `${stage} ${docType} ${path}=${raw || '空'}`);
      }
    }
  }
});

test('案例里整段缺字段也能判，不抛错', () => {
  for (const index of baseline.documents.keys()) {
    const changed = structuredClone(baseline);
    delete changed.documents[index].fields;
    assertConsistent(changed, changed.documents[index].document_type);
  }
});

test('两边各半时都标出来', () => {
  const cells = () => ({ A: { text: '0', state: 'ok' }, B: { text: '1', state: 'ok' } });
  assert.deepEqual(Object.values(markDisagreement(cells())).map((cell) => cell.state), ['bad', 'bad']);
  const three = markDisagreement({ ...cells(), C: { text: '0', state: 'ok' } });
  assert.deepEqual(Object.values(three).map((cell) => cell.state), ['ok', 'bad', 'ok']);
});
