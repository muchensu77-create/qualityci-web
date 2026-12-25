import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyEdits, assembleCase, detectType, evaluateCase, findMissing, listFields, parseDocument, partsOf, setPath, splitBundle,
} from '../src/core/index.js';
import { parseCsv, recordAt, replaceCell, toCsvLine } from '../src/core/csv.js';
import { toDate, toNumber, toRevision, toStatus } from '../src/core/normalize.js';
import { fillSteps } from '../src/core/scope.js';
import { readSpecText } from '../src/core/tolerance.js';
import { buildCase, editLine, m001Text, m001Texts } from './helpers.js';

const CONTROL_HEADER = 'Process,Control No.,Characteristic,Target,LSL,USL,Unit,Method,Frequency,Reaction Plan';

test('M001 的 6 份模板文件没有认不出的行，字段齐全', () => {
  const texts = m001Texts('before');
  for (const [type, text] of Object.entries(texts)) assert.deepEqual(parseDocument(type, text).issues, [], type);
  const { case: caseData, missing } = buildCase(texts);
  assert.deepEqual(missing, []);
  assert.equal(caseData.event.approvals[0].role, 'QUALITY_MANAGER');
  assert.equal(caseData.documents[2].fields.characteristics[0].reaction_plan, '隔离、清除焊渣、复检；损伤时升级评审');
  assert.deepEqual(caseData.documents[4].fields.references.SOP, { document_id: 'SOP-AXLE-SYN', revision: 'B', locator: 'CSV#row-10' });
});

test('CSV 里带引号、逗号和换行的格子', () => {
  const rows = parseCsv('a,"b, ""c""\nd"\r\ne,f');
  assert.deepEqual(rows, [{ line: 1, end: 2, cells: ['a', 'b, "c"\nd'] }, { line: 3, end: 3, cells: ['e', 'f'] }]);
  assert.equal(toCsvLine(['x', 'y,z', 'q"']), 'x,"y,z","q"""');
});

test('日期和数字的常见写法', () => {
  for (const text of ['2024-02-01', '2024/2/1', '2024.2.1', '2024年2月1日', '20240201', '2024-02-01 08:00']) assert.equal(toDate(text), '2024-02-01');
  assert.equal(toDate('2024-02-30'), null);
  assert.equal(toNumber('０.５'), 0.5);
  assert.equal(toNumber('1个'), null);
});

test('换了表头的控制计划，模板不认，按别名能读全', () => {
  const text = editLine(m001Text('before', 'CONTROL_PLAN'), 7, () => CONTROL_HEADER);
  assert.ok(parseDocument('CONTROL_PLAN', text).issues.length > 0);
  const loose = parseDocument('CONTROL_PLAN', text, { loose: true });
  assert.deepEqual(loose.issues, []);
  assert.deepEqual(loose.partial, parseDocument('CONTROL_PLAN', m001Text('before', 'CONTROL_PLAN')).partial);
});

test('合并文件按标记行切开，Excel 另存时多出的逗号不影响', () => {
  const text = `===SOP===,,\n${m001Text('before', 'SOP')}===作业指导书===\n===随便===\nx`;
  const parts = splitBundle(text);
  assert.deepEqual(parts.map((item) => item.type), ['SOP', 'SOP', null]);
  assert.equal(parts[0].text, m001Text('before', 'SOP').trimEnd());
  assert.equal(detectType(parts[0].text), 'SOP');
});

test('缺的字段说得出在哪', () => {
  const texts = m001Texts('before');
  texts.CHANGE = editLine(texts.CHANGE, 5, () => '风险等级,');
  texts.SOP = editLine(texts.SOP, 8, (line) => line.replace('0,0,1', '0,0,'));
  texts.INSPECTION_RECORD = texts.INSPECTION_RECORD.split('\n').slice(0, 8).join('\n');
  delete texts.PFMEA;
  const { missing } = buildCase(texts);
  assert.deepEqual(missing.map((item) => [item.docType, item.label, item.path !== null]), [
    ['CHANGE', '风险等级', true],
    ['PFMEA', '整份风险分析', false],
    ['SOP', '焊接 WELD-10 螺母座面焊渣的上限', true],
    ['INSPECTION_RECORD', '引用的作业指导书版本', false],
    ['INSPECTION_RECORD', '引用的控制计划版本', false],
  ]);
});

test('用户改字段：只收已有字段，记下改了什么，格式不对就报错', () => {
  const texts = m001Texts('before');
  texts.CHANGE = editLine(texts.CHANGE, 5, () => '风险等级,');
  const { case: caseData } = buildCase(texts);
  const submitted = structuredClone(caseData);
  submitted.event.risk_level = '高';
  submitted.event.approvals.push({ role: 'PROCESS_OWNER' });
  submitted.documents[3].loc.revision = 'CSV#row-99';
  const { case: next, edits } = applyEdits(caseData, submitted);
  assert.deepEqual(edits, [{ docType: 'CHANGE', label: '风险等级', from: '', to: '高', path: 'event.risk_level', line: 5 }]);
  assert.equal(next.event.risk_level, 'HIGH');
  assert.equal(next.event.approvals.length, 2);
  assert.equal(next.documents[3].loc.revision, 'CSV#row-3');
  assert.deepEqual(findMissing(next), []);

  submitted.documents[3].revision_date = '去年';
  assert.equal(applyEdits(caseData, submitted).error, '作业指导书的修订日期要写成 2024-02-01 这样的日期。');
});

test('从核对记录拆回 6 份再拼起来，内容不变', () => {
  const { case: caseData } = buildCase(m001Texts('before'));
  assert.deepEqual(assembleCase(partsOf(caseData), { caseId: 'M001', stage: 'before' }).case, caseData);
  assert.ok(listFields(caseData).length > 50);
});

test('改格子时整条记录一起换，后面的行号不变', () => {
  const lines = ['a,b', 'x,"隔离', '清除焊渣",1', 'y,z,2'];
  assert.deepEqual(recordAt(lines, 2), { cells: ['x', '隔离\n清除焊渣', '1'], end: 3 });
  replaceCell(lines, { line: 2, column: 3 }, 5);
  assert.deepEqual(lines, ['a,b', 'x,"隔离', '清除焊渣",5', 'y,z,2']);
  replaceCell(lines, { line: 2, column: 2 }, '返工');
  assert.deepEqual(lines, ['a,b', 'x,返工,5', '', 'y,z,2']);
  const meta = ['版本,,A,'];
  replaceCell(meta, { line: 1, column: 3, meta: true }, 'B');
  assert.deepEqual(meta, ['版本,,B']);
});

test('行尾多逗号不影响读数', () => {
  const texts = m001Texts('after');
  for (const [type, text] of Object.entries(texts)) texts[type] = text.trimEnd().split('\n').map((line) => `${line},,`).join('\n');
  const { case: caseData, missing } = buildCase(texts, { caseId: 'M001', stage: 'after' });
  assert.deepEqual(missing, []);
  assert.deepEqual(caseData, buildCase(m001Texts('after'), { caseId: 'M001', stage: 'after' }).case);
});

test('怪名字不会撞上对象自带的属性，带点号的引用也改得动', () => {
  const text = `${m001Text('after', 'INSPECTION_RECORD')}检验规程 V1.2,QC-9,A\nconstructor,X,1\n`;
  const { case: caseData } = buildCase({ ...m001Texts('after'), INSPECTION_RECORD: text });
  assert.deepEqual(Object.keys(caseData.documents[4].fields.references), ['SOP', 'CONTROL_PLAN', '检验规程 V1.2', '“constructor”']);
  assert.equal(applyEdits(caseData, caseData).edits.length, 0);
  assert.equal(detectType('文件类型,constructor'), null);
});

test('豁免跟着变更单走：后补的文件认得，换了变更单就不留旧的', () => {
  const waiver = 'WVR-OLD,PFMEA-AXLE-SYN,1,修订日期例外,质量负责人;工艺负责人,2024-01-15,2024-02-15,R#1\nWVR-2,PFMEA-AXLE-SYN,2,修订日期例外,质量负责人;工艺负责人,2024-01-15,2024-02-15,R#2\n';
  const parts = Object.fromEntries(Object.entries(m001Texts('after')).map(([type, text]) => [type, parseDocument(type, text).partial]));
  const withWaiver = parseDocument('CHANGE', m001Text('after', 'CHANGE') + waiver).partial;
  const { PFMEA, ...rest } = parts;
  const first = assembleCase({ ...rest, CHANGE: withWaiver }).case;
  const second = assembleCase({ ...partsOf(first), PFMEA }).case;
  assert.equal(second.documents[1].approved_waiver.waiver_id, 'WVR-2');
  const third = assembleCase({ ...partsOf(second), CHANGE: parts.CHANGE }).case;
  assert.equal(third.documents[1].approved_waiver, undefined);
});

test('写成公差的规格', () => {
  const read = (text) => Object.values(readSpecText(text));
  assert.deepEqual(read('φ10.2 +0.1/-0'), [10.2, 10.2, 10.3, null]);
  assert.deepEqual(read('5±0.1mm'), [5, 4.9, 5.1, 'mm']);
  assert.deepEqual(read('9.5~10.5kA'), [null, 9.5, 10.5, 'kA']);
  assert.deepEqual(read('≥8.5kN'), [null, 8.5, null, 'kN']);
  assert.deepEqual(read('见图纸'), [null, null, null, null]);
});

test('表头不在开头、信息挤在标题栏里的控制计划', () => {
  const text = ['某公司 控制计划,,', '零件号：AX-3301,,编制：张工,版本/状态：C/0', '', '过程编号,过程名称,产品特性,特殊特性,规格/公差,测量技术,容量/频率,反应计划', 'OP20,总成焊接,孔径,CC,φ10.2 +0.1/-0,通止规,首末件,停线'].join('\n');
  assert.equal(detectType(text), 'CONTROL_PLAN');
  const { document } = parseDocument('CONTROL_PLAN', text, { loose: true }).partial;
  assert.equal(document.revision, 'C/0');
  const [item] = document.fields.characteristics;
  assert.deepEqual([item.process_step_id, item.characteristic_id, item.frequency], ['OP20', '孔径', '首末件']);
  assert.deepEqual(item.specification, { target: 10.2, minimum: 10.2, maximum: 10.3, unit: null, written: 'φ10.2 +0.1/-0' });
});

test('编号、版本、日期挤在一格里，特性分成几列写的控制计划', () => {
  const text = ['某某公司 控制计划 CONTROL PLAN', '零件号 210-3502,零件名称 前制动卡钳总成,控制计划编号 CP-210 版本 E,修订 2026/11/22',
    '过程编号,过程名称,特性编号,产品特性,过程特性,特殊特性分类,规格/公差,测量技术,样本容量,频率,控制方法,反应计划',
    'OP30,卡钳螺栓拧紧,31,,扭矩,◆,125±7 N·m,拧紧枪传感器,100%,连续,拧紧枪监控+SPC,停线隔离'].join('\n');
  const { document } = parseDocument('CONTROL_PLAN', text, { loose: true }).partial;
  assert.deepEqual([document.document_id, document.revision, document.revision_date], ['CP-210', 'E', '2026-11-22']);
  const [item] = document.fields.characteristics;
  assert.deepEqual([item.characteristic_id, item.control_method, item.frequency], ['扭矩', '拧紧枪监控+SPC', '连续']);
  assert.deepEqual([item.specification.minimum, item.specification.maximum, item.specification.unit], [118, 132, 'N·m']);
});

test('版本只留版本号，连着写的状态也认得', () => {
  assert.deepEqual(['A 版', 'Rev.C', '第 3 版', 'V2', 'C/0', ''].map(toRevision), ['A', 'C', '3', 'V2', 'C/0', null]);
  assert.deepEqual(['已批准发布', '状态：已批准', 'Released', '未批准', '待批准', '草稿'].map(toStatus), ['APPROVED', 'APPROVED', 'APPROVED', '未批准', '待批准', '草稿']);
});

test('归类先看第一行标题，再看文件名，正文里提到的不算', () => {
  for (const [text, type] of [['首件检验单\n依据 作业标准书 WS-1、控制计划 CP-4', 'INSPECTION_RECORD'], ['岗位作业书\n按控制计划执行', 'SOP'], ['设计变更申请书\n影响控制计划', 'CHANGE'], ['控 制 计 划,,\n编号：CP-1,,', 'CONTROL_PLAN'], ['某某有限公司\n过程流程图\n', 'PROCESS_FLOW']]) assert.equal(detectType(text), type, text);
  assert.equal(detectType('某某有限公司\n引用控制计划 CP-4'), null);
  assert.equal(detectType('某某有限公司\n控制计划 CP-4', 'INSPECTION_RECORD'), 'INSPECTION_RECORD');
});

test('状态看得出批没批准的才算，看不准的列出来问', () => {
  for (const text of ['已批准', '批准：已签', '受控', '现行有效', 'Released', '生效']) assert.equal(toStatus(text), 'APPROVED', text);
  for (const text of ['草稿', '未批准', '审核中', '作废', '没批准']) assert.equal(toStatus(text), text);
  assert.deepEqual(['SOP', 'INSPECTION_RECORD'].map((type) => toStatus('审核通过', type)), [null, 'APPROVED']);
  const texts = m001Texts('after');
  texts.SOP = texts.SOP.replace('状态,已批准', '状态,已审核');
  const { case: caseData, missing } = buildCase(texts, { stage: 'upload' });
  assert.deepEqual(missing.map((gap) => [gap.docType, gap.label, gap.path]), [['SOP', '状态', 'documents.3.status']]);
  assert.equal(evaluateCase(caseData).rules[1].summary, '作业指导书的状态写的是“已审核”，看不出批没批准，没法核对。');
});

test('规格行只缺工序时，直接说缺工序并给出该填的', () => {
  const texts = m001Texts('after');
  texts.SOP = texts.SOP.replace('WELD-10,CTQ-NUT-SEAT-SPATTER', ',CTQ-NUT-SEAT-SPATTER');
  const { case: caseData, missing } = buildCase(texts, { stage: 'upload' });
  assert.deepEqual(missing, [{ path: 'documents.3.fields.characteristics.0.process_step_id', label: '螺母座面焊渣的工序', docType: 'SOP', suggest: 'WELD-10' }]);
  setPath(caseData, missing[0].path, missing[0].suggest);
  assert.deepEqual(findMissing(caseData), []);
});

test('检验记录引用的文件叫法不同，编号对得上就认', () => {
  const texts = m001Texts('after');
  texts.INSPECTION_RECORD = texts.INSPECTION_RECORD.replace('SOP,SOP-AXLE-SYN', '岗位要领,SOP-AXLE-SYN');
  const { case: caseData, missing } = buildCase(texts, { stage: 'upload' });
  assert.deepEqual([missing, Object.keys(caseData.documents[4].fields.references)], [[], ['SOP', 'CONTROL_PLAN']]);
  assert.equal(evaluateCase(caseData).gate, 'CLEAR');
});

test('规格没写全时，缺项里带上原文', () => {
  const texts = m001Texts('after');
  const { case: caseData } = buildCase(texts, { stage: 'upload' });
  Object.assign(caseData.documents[3].fields.characteristics[0].specification, { minimum: null, written: '42.5 mm，上偏差 0.3，下偏差 0.2' });
  assert.deepEqual(findMissing(caseData).map((gap) => [gap.label, gap.written]), [['焊接 WELD-10 螺母座面焊渣的下限', '42.5 mm，上偏差 0.3，下偏差 0.2']]);
});

// 一份作业指导书，第 1 行是标题，第 2 行写规格；给出豆包抄到的数，看补成什么。
function filledFrom(line, given, { id = '特性甲', unit = '粒', more = [] } = {}) {
  const row = (spec, name = id) => ({ process_step_id: 'A1', characteristic_id: name, locator: 'CSV#row-2', specification: { target: null, minimum: null, maximum: null, unit, ...spec } });
  const parts = { SOP: { document: { document_type: 'SOP', fields: { process_steps: ['A1'], characteristics: [row(given), ...more.map((name) => row({}, name))] } } } };
  const { target, minimum, maximum } = fillSteps(parts, { SOP: { lines: ['A1 作业指导书 WI-01', line, 'A1 特性乙 5 粒，3 到 8'] } }, ['SOP']).SOP.document.fields.characteristics[0].specification;
  return [target, minimum, maximum];
}

test('漏抄的目标值和上下限回原文那一行补，各种写法都认', () => {
  for (const [line, given, wanted, options] of [
    ['A1,特性甲,★,0 粒（0～0）,每件', { minimum: 0, maximum: 0 }, [0, 0, 0]],
    ['A1,特性甲,★,0 粒（0～2）,每件', { minimum: 0, maximum: 2 }, [0, 0, 2]],
    ['A1\t特性甲\t125 牛·米，118 到 132\t每件都查', { minimum: 118, maximum: 132 }, [125, 118, 132], { unit: '牛·米' }],
    ['A1,特性甲,,42±3 N·m,每件', { target: 42 }, [42, 39, 45], { unit: 'N·m' }],
    ['A1,特性甲,φ25 +0.05/-0.02,每件', { target: 25, maximum: 25.05 }, [25, 24.98, 25.05], { unit: 'mm' }],
    ['特性甲：目标 0 粒，下限 0 粒，上限 0 粒', { target: 0 }, [0, 0, 0]],
    ['3. 用 TG-12 号枪打紧特性甲，显示 42 N·m 为正常；不到 39 或者冲过 45 的重打', { target: 42 }, [42, 39, 45], { unit: 'N·m' }],
    ['特性甲标准 5 mm，不得小于 4 mm，也不得超过 6 mm', { minimum: 4 }, [5, 4, 6], { unit: 'mm' }],
    ['A1,特性甲,0 粒（0～0）,每件', {}, [0, 0, 0]],
  ]) assert.deepEqual(filledFrom(line, given, options), wanted, line);
});

test('原文没写的、和抄到的数对不上的、说不准是哪个特性的，都不补', () => {
  assert.deepEqual(filledFrom('A1,特性甲,57~63,每件', { minimum: 57, maximum: 63 }), [null, 57, 63]);
  assert.deepEqual(filledFrom('A1,特性甲,不多于 8 粒,每件', { maximum: 8 }), [null, null, 8]);
  assert.deepEqual(filledFrom('A1,特性甲,0 粒（0～0）,每件', { maximum: 2 }), [null, null, 2]);
  assert.deepEqual(filledFrom('特性甲 5 粒，3 到 8；特性丙 5 粒，4 到 6', { target: 5 }), [5, null, null]);
  assert.deepEqual(filledFrom('特性甲 5 粒，3 到 8', {}, { more: ['特性丙'] }), [null, null, null]);
  assert.deepEqual(filledFrom('A1 特性乙 5 粒，3 到 8', { target: 5 }, { id: '作业指导书' }), [5, null, null]);
});
