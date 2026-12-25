import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeBreaks, evaluateCase, setPath } from '../src/core/index.js';
import { applyMutation, runBench } from '../src/core/bench.js';
import { loadBench } from '../src/server/demo.js';
import { buildCase, editLine, m001Texts } from './helpers.js';

const uploaded = (texts) => buildCase(texts, { stage: 'upload' }).case;
const breaksOf = (caseData) => describeBreaks(evaluateCase(caseData));
const said = (caseData) => breaksOf(caseData).map((item) => item.text);

function assertReadable(check, from) {
  const breaks = describeBreaks(check);
  assert.equal(breaks.length > 0, check.gate === 'BLOCK', `${from}：${check.gate}，${breaks.length} 处断口`);
  for (const item of breaks) {
    assert.ok(item.text.length > 4 && item.text.length <= 20, `${from}：${item.text}`);
    assert.doesNotMatch(`${item.text}${item.others}`, /null|undefined|NaN|visible_|[A-Z]{2,}-[A-Z0-9]/, `${from}：${item.text}｜${item.others}`);
  }
}

test('M001 的三处断口，上限排最前', () => {
  assert.deepEqual(breaksOf(uploaded(m001Texts('before'))).map(({ row, ...item }) => [row.split(':')[0], item]), [
    ['maximum', { docType: 'SOP', line: 8, value: '1', expected: '0', text: '作业指导书还允许 1 颗焊渣', others: '变更单、控制计划、检验记录都写着 0 颗' }],
    ['revision_date', { docType: 'SOP', line: 5, value: '2024-01-10', expected: null, text: '作业指导书是变更批准前修订的', others: '变更单 2024-02-01 批准' }],
    ['reference', { docType: 'INSPECTION_RECORD', line: 10, value: 'B', expected: null, text: '检验记录引用的作业指导书 B 版还没发', others: '现行的还是 A 版' }],
  ]);
  assert.deepEqual(said(uploaded(m001Texts('after'))), []);
});

test('各写各的时不说以谁为准；变更单写明了就以它为准', () => {
  const torque = (values) => Object.fromEntries(Object.entries(m001Texts('after')).map(([type, text]) => [type, text.replaceAll('0,0,0,visible_particle', `${values[type] ?? '90,85,95'},N·m`)]));
  const split = breaksOf(uploaded(torque({ SOP: '92,85,95', INSPECTION_RECORD: '94,85,95' })));
  assert.deepEqual(split.map((item) => [item.text, item.others, item.expected]), [
    ['控制计划的目标值是 90 N·m', '作业指导书是 92 N·m，检验记录是 94 N·m', null],
    ['作业指导书的目标值是 92 N·m', '控制计划是 90 N·m，检验记录是 94 N·m', null],
    ['检验记录的目标值是 94 N·m', '控制计划是 90 N·m，作业指导书是 92 N·m', null],
  ]);
  const texts = torque({});
  texts.CHANGE = texts.CHANGE.replace(/变更内容,.*/, '变更内容,拧紧力矩由 90 提到 100');
  const [first] = breaksOf(uploaded(texts));
  assert.deepEqual([first.text, first.others, first.expected], ['控制计划的目标值是 90 N·m', '变更单要求 100 N·m，作业指导书、检验记录是 90 N·m', '100']);
});

test('目标值落在上下限外面，只说一次', () => {
  const caseData = uploaded(m001Texts('after'));
  setPath(caseData, 'documents.3.fields.characteristics.0.specification.target', 1);
  assert.deepEqual(said(caseData), ['作业指导书的目标值比上限还高']);
});

test('整份没有或没批准的，只说一句', () => {
  const without = uploaded(m001Texts('after'));
  without.documents.splice(3, 1);
  assert.deepEqual(said(without), ['还没有作业指导书']);
  const texts = m001Texts('after');
  texts.SOP = editLine(texts.SOP, 4, () => '状态,草稿');
  assert.deepEqual(said(uploaded(texts)), ['作业指导书还没批准']);
  texts.SOP = editLine(texts.SOP, 4, () => '状态,已审核');
  assert.deepEqual(said(uploaded(texts)), ['作业指导书看不出批没批准']);
});

test('30 组评测里，不放行的都有句子，放行的一句没有', async () => {
  const { baseline, mutations } = await loadBench();
  const groups = runBench(baseline, mutations);
  assert.equal(groups.length, 30);
  assert.ok(groups.every((group) => !/SOP|PFMEA/.test(group.description)));
  for (const mutation of mutations) assertReadable(evaluateCase(applyMutation(baseline, mutation)), mutation.mutation_id ?? mutation.id);
});

test('随手改对照台任意一格，句子都读得通', () => {
  const values = {
    number: [null, 0, 1, 2, 7, 12.5], date: [null, '2023-12-31', '2024-01-31', '2030-01-01'], flag: [null, true, false], risk: [null, 'HIGH', 'LOW'], status: [null, 'APPROVED', '草稿'],
    list: [[], ['WELD-10'], ['ZZ-99']], result: [null, 'PASS', 'FAIL', '待定'], decision: [null, 'APPROVED', 'REJECTED', '有条件同意'], text: [null, 'A', 'B2', 'mm', '随便写的一段比较长的说明文字，超过二十个字'],
  };
  let seed = 7;
  const pick = (list) => { seed = (seed * 48271) % 2147483647; return list[seed % list.length]; };
  for (const stage of ['before', 'after']) {
    const base = uploaded(m001Texts(stage));
    const cells = evaluateCase(base).matrix.rows.flatMap((row) => Object.values(row.cells)).filter((cell) => cell.edit);
    for (const { edit } of cells) for (const value of values[edit.kind]) {
      const changed = structuredClone(base);
      setPath(changed, edit.path, value);
      assertReadable(evaluateCase(changed), `${stage} ${edit.path}=${value}`);
    }
    for (let i = 0; i < 1500; i += 1) {
      const changed = structuredClone(base);
      const edits = Array.from({ length: 2 + (i % 3) }, () => pick(cells).edit).map(({ path, kind }) => [path, pick(values[kind])]);
      for (const [path, value] of edits) setPath(changed, path, value);
      assertReadable(evaluateCase(changed), JSON.stringify(edits));
    }
  }
});
