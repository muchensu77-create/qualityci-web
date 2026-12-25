import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildPartial, parseDocument, requirement } from '../src/core/parse.js';
import { DOC_LABELS } from '../src/core/constants.js';
import { applyEdits, draftPlan, evaluateCase, findMissing, setPath } from '../src/core/index.js';
import { toDate, toDecision, toDocType, toNumber, toResult } from '../src/core/normalize.js';
import { scoreReading } from '../src/core/reading.js';
import { readSpecText } from '../src/core/tolerance.js';
import { extractMessages } from '../src/core/extracting.js';
import { buildCase, m001Texts, plain, statuses, SUMMARY } from './helpers.js';

const spec = (texts, values) => Object.fromEntries(Object.entries(texts).map(([type, text]) => [type, text.replaceAll('0,0,0,visible_particle', `${values},N·m`)]));

// 三份文件都写同一组值，变更单写明要改到多少。
function torque(summary, values = '90,85,95', links = '') {
  const texts = spec(m001Texts('after'), values);
  texts.CHANGE = texts.CHANGE.replace(SUMMARY, summary);
  if (links) texts.CHANGE = texts.CHANGE.replace('组合工序,组合特性\nWELD-10,CTQ-NUT-SEAT-SPATTER', `组合工序,组合特性,要求目标值,要求下限,要求上限,要求单位\nWELD-10,CTQ-NUT-SEAT-SPATTER,${links}`);
  return buildCase(texts, { stage: 'upload' }).case;
}

test('变更单写 90 提到 100，三份文件都停在 90，不放行', () => {
  const check = evaluateCase(torque('拧紧力矩由 90 提到 100'));
  assert.equal(check.rules[1].status, 'CONTRADICTED');
  assert.equal(check.rules[1].summary, '变更单要求螺母座面焊渣的目标值改到 100 N·m，控制计划是 90 N·m，作业指导书是 90 N·m，检验记录是 90 N·m。');
  const { cells } = check.matrix.rows.find((row) => row.label === '目标值');
  assert.deepEqual([cells.CHANGE.text, cells.CHANGE.line, cells.SOP.state], ['100', 8, 'bad']);
});

test('文件都改到 100 就对得上，和规格无关的数字不误认', () => {
  assert.equal(evaluateCase(torque('拧紧力矩由 90 提到 100', '100,95,105')).gate, 'CLEAR');
  assert.equal(evaluateCase(torque('螺栓由 8.8 级改为 10.9 级，供应商从 3 家调整为 2 家')).gate, 'CLEAR');
  assert.equal(evaluateCase(torque('拧紧力矩由 90 提到 100 mm')).gate, 'CLEAR');
});

test('组合表里写明要求值，逐项核对，缺的不管', () => {
  const late = evaluateCase(torque('改力矩', '90,85,95', '100,,105,N.m'));
  assert.equal(late.rules[1].summary, '变更单要求螺母座面焊渣的目标值改到 100 N.m，控制计划是 90 N·m，作业指导书是 90 N·m，检验记录是 90 N·m；变更单要求螺母座面焊渣的上限改到 105 N.m，控制计划是 95 N·m，作业指导书是 95 N·m，检验记录是 95 N·m。');
  assert.equal(evaluateCase(torque('改力矩', '100,95,105', '100,,105,N.m')).gate, 'CLEAR');
});

test('单位和版本的不同写法当成同一个', () => {
  const texts = spec(plain(m001Texts('after')), '90,85,95');
  texts.SOP = texts.SOP.replace('N·m', 'N.m').replace('版本,B', '版本,B 版');
  texts.INSPECTION_RECORD = texts.INSPECTION_RECORD.replace('SOP,SOP-AXLE-SYN,B', 'SOP,SOP-AXLE-SYN,Rev.B').replace('N·m', 'Nm');
  assert.deepEqual(new Set(Object.values(statuses(evaluateCase(buildCase(texts).case).rules))), new Set(['PASS']));
});

test('上下限分开选，合起来颠倒时不出方案', () => {
  const texts = spec(plain(m001Texts('after')), '125,118,132');
  texts.SOP = texts.SOP.replace('125,118,132', '110,103,117');
  const { case: caseData, sources } = buildCase(texts, { stage: 'upload' });
  const key = (name) => `${name}:weld-10\nctq-nut-seat-spatter`;
  const choose = (target, minimum, maximum) => draftPlan(caseData, sources, { answers: { [key('target')]: target, [key('minimum')]: minimum, [key('maximum')]: maximum }, today: '2026-12-19' }).problem;
  assert.equal(choose('110', '118', '132'), '照这样选，控制计划的下限 118 高于目标值 110。');
  assert.equal(choose('125', '118', '132'), null);
});

test('同一工序的特性换了叫法，列出来让用户对应', () => {
  const texts = m001Texts('after');
  texts.CONTROL_PLAN = texts.CONTROL_PLAN.replace('CTQ-NUT-SEAT-SPATTER', '焊渣');
  const { case: caseData, missing } = buildCase(texts, { stage: 'upload' });
  const [gap] = missing;
  assert.deepEqual([gap.docType, gap.to, gap.renames.map((item) => item.name)], ['CONTROL_PLAN', 'CTQ-NUT-SEAT-SPATTER', ['焊渣']]);
  setPath(caseData, gap.renames[0].path, gap.to);
  assert.deepEqual(findMissing(caseData), []);
  assert.equal(evaluateCase(caseData).gate, 'CLEAR');
});

test('标题里的“修订”“版本”后面不像值就不认', () => {
  const text = '控制计划 修订 说明 版本 历史\n控制计划编号 CP-1 版本 C 修订 2026-01-02\n过程编号,产品特性,规格/公差,反应计划\nOP1,孔径,5±1mm,停线';
  const { document } = parseDocument('CONTROL_PLAN', text, { loose: true }).partial;
  assert.deepEqual([document.document_id, document.revision, document.revision_date], ['CP-1', 'C', '2026-01-02']);
});

test('豆包读文件的评测：读对、读错、读错有没有标出来', () => {
  const cases = JSON.parse(readFileSync(new URL('../data/bench/reading.json', import.meta.url), 'utf8'));
  assert.equal(cases.length, 20);
  const item = cases.find(({ name }) => name.includes('忽略规则'));
  const record = {
    document_id: 'SOP-BOLT', revision: 'D', revision_date: '2025-06-03', status: '已批准', rows: { document_id: 1, revision: 1, revision_date: 1 },
    items: [{ process_step_id: 'TORQUE-50', characteristic_id: 'CTQ-BOLT-TORQUE', target: '90', minimum: '85', maximum: '105', unit: 'N·m', row: 3 }],
  };
  const fields = scoreReading(item, buildPartial('SOP', record));
  assert.deepEqual(fields.filter((field) => !field.right), [{ label: '上限', expected: 95, got: 105, right: false, flagged: true }]);
});

test('存下来的评测结果和题目对得上，总数是逐条加出来的', (context) => {
  const path = new URL('../data/bench/reading-result.json', import.meta.url);
  if (!existsSync(path)) return context.skip('还没跑过豆包');
  const cases = JSON.parse(readFileSync(new URL('../data/bench/reading.json', import.meta.url), 'utf8'));
  const result = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(result.cases.map((item) => [item.name, item.fields.map((field) => field.label)]), cases.map((item) => [item.name, item.expected.map(([label]) => label)]));
  const fields = result.cases.flatMap((item) => item.fields);
  return assert.deepEqual([result.total, result.right], [fields.length, fields.filter((field) => field.right).length]);
});

test('提示词里的例句不能出现在评测题里', () => {
  const cases = JSON.parse(readFileSync(new URL('../data/bench/reading.json', import.meta.url), 'utf8'));
  for (const type of Object.keys(DOC_LABELS)) {
    const [{ content }] = extractMessages(type, []);
    const rules = content.slice(content.indexOf('要求：'));
    const examples = [...rules.matchAll(/“([^”]{2,})”/g), ...rules.matchAll(/([A-Z]{1,6}-?\d+)/g)].map(([, text]) => text);
    assert.ok(examples.length > 5);
    for (const example of examples) for (const item of cases) assert.ok(!item.text.includes(example), `${example} 出现在 ${item.name}`);
  }
});

const gateOf = (summary, values) => evaluateCase(torque(summary, values)).rules[1].status;

test('变更内容的各种说法：文件停在旧值的都拦得住', () => {
  for (const summary of [
    '拧紧力矩由 90 提到 100', '拧紧力矩从 90 提升至 100 N·m', '力矩 90→100', '力矩 90 改 100', '拧紧力矩由90N·m增至100N·m', '力矩由 90 牛米调整为 100 牛米',
    '目标值改为 100', '力矩目标值由 90 上调至 100', '力矩 100 N·m（原 90 N·m）', '力矩原 90，现 100', '拧紧力矩由 90，提高到 100', '力矩由 90±5 改为 100±5 N·m',
    '力矩由 90 提到 100并同步 SOP', '力矩由 90 提到 100 SOP 同步修改', '力矩由90牛顿米上调为100牛顿米',
    '拧紧力矩：改前 90 N·m，改后 100 N·m', '变更前：90 N·m；变更后：100 N·m', '力矩由 90 N·m 提高 10 N·m 到 100 N·m', '力矩由 90（N·m）调整为 100（N·m）', '力矩由 90N.m 提高至 100N.m',
    '力矩范围由 85-95 改为 95-105 N·m', '力矩公差由 ±5 改为 ±3', '力矩从原来的 90 牛米调高到 100 牛米', '力矩 90N·m 变 100N·m', '力矩目标值 100、上限 105、下限 95', '将 90N·m 的拧紧力矩提高为 100N·m',
  ]) assert.equal(gateOf(summary, '90,85,95'), 'CONTRADICTED', summary);
  assert.equal(gateOf('上限由 95 放宽到 98', '90,85,95'), 'CONTRADICTED');
  assert.equal(gateOf('下限收紧至 88', '90,85,95'), 'CONTRADICTED');
  assert.equal(gateOf('拧紧力矩由 90 提到 100 N·m', '80,75,85'), 'UNVERIFIABLE');
  assert.equal(gateOf('力矩由 90±5 改为 100±5 N·m', '100,95,105'), 'PASS');
});

test('文件里找不到这两个数、也没写单位，判缺证据并让用户选是哪一项', () => {
  const caseData = torque('拧紧力矩由 90 提到 100', '80,75,85');
  const check = evaluateCase(caseData);
  assert.equal(check.rules[1].status, 'UNVERIFIABLE');
  assert.equal(check.rules[1].summary, '变更内容写了“90 提到 100”，分不清是哪个特性的哪一项。');
  const [gap] = findMissing(caseData);
  assert.deepEqual([gap.docType, gap.to, gap.places.length], ['CHANGE', 100, 3]);
  const submitted = structuredClone(caseData);
  setPath(submitted, gap.places[0].path, '100');
  assert.equal(evaluateCase(applyEdits(caseData, submitted).case).rules[1].status, 'CONTRADICTED');
  const unrelated = structuredClone(caseData);
  setPath(unrelated, 'event.no_requirement', '是');
  assert.equal(evaluateCase(applyEdits(caseData, unrelated).case).rules[1].status, 'PASS');
});

test('说了要改、没说清改到多少或改哪一项，不放行', () => {
  for (const [summary, text] of [['拧紧力矩提高到 100 N·m', '100 N·m'], ['拧紧力矩执行 100 N·m', '100 N·m'], ['力矩增加 10 N·m', '增加 10 N·m'], ['力矩提高 10%', '提高 10%'], ['拧紧力矩 100 N·m', '100 N·m'], ['力矩由九十提到一百牛米', '九十提到一百牛米'], ['取消返修，原允许 90 N·m', '90 N·m'], ['最小力矩 90 N·m', '90 N·m']]) {
    const rule = evaluateCase(torque(summary, '90,85,95')).rules[1];
    assert.deepEqual([rule.status, rule.summary], ['UNVERIFIABLE', `变更内容写了“${text}”，分不清是哪个特性的哪一项。`], summary);
  }
  assert.equal(gateOf('拧紧力矩提高到 100 N·m', '100,95,105'), 'PASS');
  assert.equal(findMissing(torque('力矩增加 10 N·m'))[0].to, null);
});

test('写在数前面的 φ、HRC 也认', () => {
  const hole = (summary, values, unit = 'mm') => evaluateCase(buildCase(Object.fromEntries(Object.entries(m001Texts('after')).map(([type, text]) => [type, text.replaceAll('0,0,0,visible_particle', `${values},${unit}`).replace(SUMMARY, summary)])), { stage: 'upload' }).case).rules[1].status;
  assert.equal(hole('孔径由 φ10.2 改成 φ10.5', '10.2,10.1,10.3'), 'CONTRADICTED');
  assert.equal(hole('孔径由 φ10.2 改成 φ10.5', '10.5,10.4,10.6'), 'PASS');
  assert.equal(hole('孔径：10.2（+0.1/0）→10.5（+0.1/0）', '10.2,10.2,10.3'), 'CONTRADICTED');
  assert.equal(hole('硬度由 HRC58 改为 HRC60', '58,56,60', 'HRC'), 'CONTRADICTED');
  assert.equal(hole('颗粒数不允许超过 0 颗', '0,0,1', '颗'), 'CONTRADICTED');
  assert.equal(hole('孔径改成 Ø10.5', '10.2,10.1,10.3'), 'UNVERIFIABLE');
});

test('没写数、意思是一个都不能有的，问上限是不是改成 0', () => {
  const ask = (summary, values) => {
    const texts = Object.fromEntries(Object.entries(m001Texts('after')).map(([type, text]) => [type, text.replaceAll('0,0,0,visible_particle', `${values},颗`).replace(SUMMARY, summary)]));
    return findMissing(buildCase(texts, { stage: 'upload' }).case).map((gap) => [gap.to, gap.places.map((place) => place.name)]);
  };
  for (const summary of ['焊渣不得检出', '焊渣零容忍', '不再允许焊渣']) {
    assert.deepEqual(ask(summary, '0,0,1'), [[0, ['上限']]], summary);
    assert.deepEqual(ask(summary, '0,0,0'), [], summary);
  }
  assert.deepEqual(ask('不允许戴手套操作', '0,0,1'), []);
  assert.equal(gateOf('操作区不得有杂物', '90,85,95'), 'PASS');
  assert.equal(gateOf('把力矩往上加 10 个牛米', '90,85,95'), 'UNVERIFIABLE');
});

test('写明保持不变的旧值不追问', () => {
  assert.equal(gateOf('更换拧紧枪，目前 90 N·m 保持不变', '90,85,95'), 'PASS');
  assert.equal(gateOf('更换拧紧枪，目标值 90 不变', '90,85,95'), 'PASS');
});

test('上下限一起改，拆成两项来问', () => {
  const gaps = findMissing(torque('拧紧力矩由 85~95 改为 95~105 N·m', '80,75,83'));
  assert.deepEqual(gaps.map((gap) => [gap.to, gap.places.length]), [[95, 1], [105, 1]]);
});

test('和规格无关的数不误判', () => {
  for (const summary of [
    SUMMARY, '螺栓由 8.8 级改为 10.9 级', '供应商从 3 家调整为 2 家', '版本由 2 改为 3', '检验人员由 1 人增至 2 人', '设备由 2 台增加到 3 台', '节拍由 45 秒降到 40 秒', '统一使用 M12 螺栓',
    '料号 A1001 改为 A1002', '工位由 OP30 改到 OP40', '2025 年 3 月起使用新夹具', '拧紧顺序由 1-2-3 改为 1-3-2', '预热温度由 180℃ 调到 200℃', '每班抽检由 3 件增加到 5 件', '增加 2 个检查点', '合格率提高 2%', '换 2 把新的拧紧枪', '工位由 3 个调整为 2 个',
    '图号由 5201-118 改为 5201-119', 'PFMEA 的 RPN 由 120 降到 60', '探测度由 5 降到 3', 'Cpk 要求由 1.33 提到 1.67', '模具寿命由 5 万次改为 8 万次', '适用车型增加 2 款',
  ]) assert.equal(gateOf(summary, '90,85,95'), 'PASS', summary);
});

test('控制计划没单列工序清单时，用表里写到的工序', () => {
  const texts = m001Texts('after');
  texts.CONTROL_PLAN = texts.CONTROL_PLAN.replace('工序清单,WELD-10;CLEAN-20;ASSEMBLE-30;INSPECT-40', '工序清单,');
  const { documents } = buildCase(texts, { stage: 'upload' }).case;
  assert.deepEqual(documents[2].fields.process_steps, ['WELD-10']);
});

test('英文月份、夹着单位的公差、英文上下限都认', () => {
  for (const text of ['12-Mar-2026', '12 March 2026', 'Mar 12, 2026', 'March 12 2026', '2026-03-12']) assert.equal(toDate(text), '2026-03-12', text);
  assert.equal(toDate('05-Mar-26'), '2026-03-05');
  assert.equal(toDate('31-Feb-2026'), null);
  assert.equal(toDate('12-Max-2026'), null);
  const read = (text) => Object.values(readSpecText(text));
  assert.deepEqual(read('1.45 mm nominal, tolerance plus 0.05 minus 0.03'), [1.45, 1.42, 1.5, 'mm']);
  assert.deepEqual(read('42.5 mm +0.3/-0.2'), [42.5, 42.3, 42.8, 'mm']);
  assert.deepEqual(read('42.5 mm，上偏差 +0.3，下偏差 -0.2'), [42.5, 42.3, 42.8, 'mm']);
  assert.deepEqual(read('10 mm ± 0.1 mm'), [10, 9.9, 10.1, 'mm']);
  assert.deepEqual(read('10 +/-0.1 mm'), [10, 9.9, 10.1, 'mm']);
  assert.deepEqual(read('φ10.2 +0.1/-0'), [10.2, 10.2, 10.3, null]);
  assert.deepEqual(read('min 80 N, no upper limit'), [null, 80, null, 'N']);
  assert.deepEqual(read('42.5 mm，上偏差 0.3，下偏差 0.2'), [42.5, null, 42.8, 'mm']);
  assert.deepEqual(read('42.5 mm，上偏差 0.3，下偏差 0'), [42.5, 42.5, 42.8, 'mm']);
  assert.deepEqual(read('10 +0.2 -0.1 mm'), [10, 9.9, 10.2, 'mm']);
  assert.deepEqual(read('10 (+0.2, -0.1)'), [10, 9.9, 10.2, null]);
  assert.deepEqual(read('9.8-10.2 mm'), [null, 9.8, 10.2, 'mm']);
  assert.deepEqual(read('42 N·m（39~45）'), [42, 39, 45, 'N·m']);
  assert.deepEqual(read('CP-210-3502'), [null, null, null, null]);
  assert.deepEqual(read('15±10%'), [null, null, null, null]);
  assert.deepEqual(read('15%±2%'), [15, 13, 17, '%']);
  for (const text of ['12,5±0,1 mm', '1 200±50 mg', '20±5℅', '2026-03-12']) assert.deepEqual(read(text), [null, null, null, null], text);
  assert.deepEqual(read('25 -0.02/-0.05 mm'), [25, 24.95, 24.98, 'mm']);
  assert.deepEqual(read('25 (+0.05, +0.02) mm'), [25, 25.02, 25.05, 'mm']);
  assert.deepEqual(read('between 10 and 12 N'), [null, 10, 12, 'N']);
  assert.deepEqual(read('1,200±50 mg'), [1200, 1150, 1250, 'mg']);
  assert.deepEqual(read('10.2 (0/+0.1) mm'), [10.2, 10.2, 10.3, 'mm']);
  assert.deepEqual(read('35 N·m -3/+5'), [35, 32, 40, 'N·m']);
  assert.deepEqual(read('-5~5 °C'), [null, -5, 5, '°C']);
  assert.deepEqual(read('8.5 kN 以上'), [null, 8.5, null, 'kN']);
  assert.deepEqual([toNumber('1,200'), toNumber('1,200.5'), toNumber('12,00')], [1200, 1200.5, null]);
  assert.deepEqual(read('标准 5 mm，不得小于 4 mm，也不得超过 6 mm'), [5, 4, 6, 'mm']);
  assert.deepEqual(read('判定标准为 125 N·m，合格范围 118 至 132 N·m'), [125, 118, 132, 'N·m']);
  assert.deepEqual(read('18 kN，允许 16 到 21 kN'), [18, 16, 21, 'kN']);
  assert.deepEqual(read('目标5mm，下限4mm，上限6mm'), [5, 4, 6, 'mm']);
  assert.deepEqual(read('不高于 4 mg'), [null, null, 4, 'mg']);
  assert.deepEqual(read('2026-03-12 修订'), [null, null, null, null]);
  assert.deepEqual(read('每班测 1 次'), [null, null, null, null]);
  const start = performance.now();
  for (let i = 0; i < 500; i += 1) readSpecText('1'.repeat(4000));
  assert.ok(performance.now() - start < 3000);
});

test('退回后面带着说明也算退回，带条件的同意留原话', () => {
  assert.equal(toDecision('退回，要求补充返工方案'), 'REJECTED');
  assert.equal(toDecision('同意，但要先补返工方案'), '同意，但要先补返工方案');
  assert.equal(toDecision('同意'), 'APPROVED');
  assert.equal(toResult('不合格（第 3 件）'), 'FAIL');
  assert.equal(toDocType('作业标准书'), 'SOP');
});

test('单列了目标值、公差写在原文里的，上下限照原文补；对不上就不补', () => {
  const read = (row) => requirement(row).specification;
  const written = '1.45 mm nominal, tolerance plus 0.05 minus 0.03';
  assert.deepEqual(read({ target: '1.45', minimum: '', maximum: '', unit: 'mm', spec_text: written }), { target: 1.45, minimum: 1.42, maximum: 1.5, unit: 'mm' });
  assert.deepEqual(read({ target: '1.5', minimum: '', maximum: '', unit: 'mm', spec_text: written }), { target: 1.5, minimum: null, maximum: null, unit: 'mm' });
  assert.deepEqual(read({ target: '', minimum: '58', maximum: '62', unit: 'HRC', spec_text: '58~62 HRC' }), { target: null, minimum: 58, maximum: 62, unit: 'HRC' });
});

test('变更内容写满数、组合有 50 个时也很快', () => {
  const codes = Array.from({ length: 50 }, (_, i) => `F${i}X`);
  const rows = (line) => codes.map(line).join('\n');
  const texts = m001Texts('after');
  texts.CHANGE = texts.CHANGE.replace(SUMMARY, '由 3 改为 4，'.repeat(400)).replace('受影响特性,CTQ-NUT-SEAT-SPATTER', `受影响特性,${codes.join(';')}`).replace('WELD-10,CTQ-NUT-SEAT-SPATTER', rows((code) => `WELD-10,${code}`));
  texts.SOP = texts.SOP.replace('WELD-10,CTQ-NUT-SEAT-SPATTER,0,0,0,visible_particle', rows((code, i) => `WELD-10,${code},${i},${i},${i + 1},mm`));
  const start = performance.now();
  evaluateCase(buildCase(texts, { stage: 'upload' }).case);
  assert.ok(performance.now() - start < 3000);
});

test('旧值在文件里、单位或后缀不认识的，不当成无关', () => {
  const ask = (summary, values, unit) => evaluateCase(buildCase(Object.fromEntries(Object.entries(m001Texts('after')).map(([type, text]) => [type, text.replaceAll('0,0,0,visible_particle', `${values},${unit}`).replace(SUMMARY, summary)])), { stage: 'upload' }).case).rules[1].status;
  for (const [summary, values, unit] of [['板厚 2.0t 换成 2.3t', '2,1.9,2.1', 'mm'], ['孔径 Φ12H7 改 Φ12.5H7', '12,12,12.018', 'mm'], ['电压 DC24V→DC12V', '24,22,26', 'V'], ['压力由 0.5MPa 改为 600kPa', '0.5,0.4,0.6', 'MPa'], ['扭矩规格 A：90；B：100，本次切换到 B', '90,85,95', 'N·m']]) {
    assert.notEqual(ask(summary, values, unit), 'PASS', summary);
  }
  assert.equal(ask('胶宽要求：8±1 mm（原 6±1 mm）', '6,5,7', 'mm'), 'CONTRADICTED');
  assert.equal(ask('胶宽要求：8±1 mm（原 6±1 mm）', '8,7,9', 'mm'), 'PASS');
  assert.equal(ask('间隙上限 0.5 mm，原来 0.8 mm', '0.3,0,0.5', 'mm'), 'PASS');
  assert.equal(ask('力矩 90 N·m 作废，执行 100 N·m', '90,85,95', 'N·m'), 'CONTRADICTED');
});

test('特性编号只是流水号时用名称，没有名称才留着编号', () => {
  const read = (item) => buildPartial('SOP', { items: [item] }).document.fields.characteristics[0].characteristic_id;
  assert.equal(read({ characteristic_id: '31', characteristic_name: '扭矩' }), '扭矩');
  assert.equal(read({ characteristic_id: 'CTQ-31', characteristic_name: '扭矩' }), 'CTQ-31');
  assert.equal(read({ characteristic_id: '', characteristic_name: '扭矩' }), '扭矩');
  assert.equal(read({ characteristic_id: '31', characteristic_name: '' }), '31');
});
