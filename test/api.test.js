import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import ExcelJS from 'exceljs';
import { awaitsRecord } from '../src/core/breaks.js';
import { DOC_LABELS } from '../src/core/constants.js';
import { parseCsv, toCsvLine } from '../src/core/csv.js';
import { createApp } from '../src/server/app.js';
import { readUploads } from '../src/server/files.js';
import { createFileStore } from '../src/server/store/file.js';
import { createLimiter } from '../src/server/visitor.js';
import { editLine, m001Text, m001Texts, plain, readJson, statuses } from './helpers.js';
import { createMockLlm } from './mock-llm.js';

const M001_FAILED = ['R002', 'R004', 'R005'];
const CAUTION = '检验记录是 2024-02-04 出的，作业指导书 B 版是 2024-02-05 修订的，检的时候还没有这一版，要按这一版重新检验，出新的检验记录。';
const base64 = (value) => Buffer.from(value).toString('base64');
const uploads = (texts) => Object.entries(texts).map(([type, text]) => ({ name: `${DOC_LABELS[type]}.csv`, type: null, base64: base64(text) }));
const failedRules = (check) => check.rules.filter((item) => item.status !== 'PASS').map((item) => item.rule);

async function startApp(llm) {
  const store = await createFileStore(await mkdtemp(join(tmpdir(), 'qualityci-')));
  const server = createApp({ store, llm, glossary: readJson('terms.json') });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  function visitor() {
    let cookie = '';
    async function call(method, path, body) {
      const response = await fetch(origin + path, {
        method, headers: { cookie, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
      });
      cookie ||= response.headers.get('set-cookie')?.split(';')[0] ?? '';
      return response;
    }
    const json = async (...args) => (await call(...args)).json();
    async function events(...args) {
      const response = await call(...args);
      if (!response.headers.get('content-type').startsWith('text/event-stream')) return [{ event: 'error', data: (await response.json()).error }];
      return (await response.text()).split('\n\n').filter((block) => block.startsWith('event:')).map((block) => {
        const [event, data] = block.split('\n');
        return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
      });
    }
    async function extract(files, baseId) {
      const list = await events('POST', '/api/extract', { files, baseId });
      return { list, result: list.find((item) => item.event === 'result')?.data, error: list.find((item) => item.event === 'error')?.data };
    }
    const text = async (...args) => (await events(...args)).reduce((all, { event, data }) => {
      if (event === 'replace') return data.text;
      return event === 'delta' ? all + data.text : all;
    }, '');
    return { call, json, events, extract, text };
  }
  return { origin, visitor, close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }) };
}

describe('豆包正常', () => {
  let app;
  let llm;
  before(async () => {
    llm = createMockLlm();
    app = await startApp(llm);
  });
  after(() => app.close());

  test('载入 M001，两位负责人同意后复跑，7 条都对得上', async () => {
    const user = app.visitor();
    const { check, sources } = await user.json('POST', '/api/checks/demo', { caseId: 'M001' });
    assert.deepEqual(failedRules(check), M001_FAILED);
    assert.equal(sources.SOP.lines[7], 'WELD-10,CTQ-NUT-SEAT-SPATTER,0,0,1,visible_particle');

    const first = await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'QUALITY_MANAGER', decision: 'APPROVED' });
    assert.equal(first.next, null);
    const second = await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'PROCESS_OWNER', decision: 'APPROVED' });
    assert.deepEqual(failedRules(second.next.check), []);
    assert.equal(second.next.check.parentId, check.id);
    assert.equal(second.next.sources.SOP.lines[2], '版本,B');
    assert.deepEqual(second.next.check.repair.approvals.map((item) => item.role), ['QUALITY_MANAGER', 'PROCESS_OWNER']);
    assert.deepEqual([second.check.resolution.total, second.next.check.repair.total], [{ files: 1, places: 3 }, { files: 1, places: 3 }]);
    const report = await (await user.call('GET', `/api/checks/${second.next.check.id}/report?format=html`)).text();
    assert.ok(report.includes('按 RES-SYN-001 改过的地方') && report.includes('质量负责人') && report.includes(CAUTION));

    const again = await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'PROCESS_OWNER', decision: 'REJECTED' });
    assert.equal(again.next.check.id, second.next.check.id);
    assert.equal((await user.json('GET', `/api/checks/${check.id}`)).nextId, second.next.check.id);
    assert.deepEqual((await user.json('GET', '/api/checks')).items.map((item) => item.gate), ['CLEAR', 'BLOCK']);
  });

  test('有一位不同意就不复跑', async () => {
    const user = app.visitor();
    const { check } = await user.json('POST', '/api/checks/demo', { caseId: 'M001' });
    await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'QUALITY_MANAGER', decision: 'APPROVED' });
    const { next } = await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'PROCESS_OWNER', decision: 'REJECTED', reason: '夹具没换' });
    assert.equal(next, null);
    const silent = await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'PROCESS_OWNER', decision: 'REJECTED', reason: ' ' });
    assert.equal(silent.error.message, '写一下不同意的理由。');
  });

  test('报告链接发给别人，打开是一句话，不是代码', async () => {
    const { check } = await app.visitor().json('POST', '/api/checks/demo', { caseId: 'M001' });
    const response = await fetch(`${app.origin}/api/checks/${check.id}/report?format=html`, { headers: { accept: 'text/html,*/*' } });
    assert.equal(response.status, 404);
    assert.ok(response.headers.get('content-type').startsWith('text/html') && (await response.text()).includes('没找到这条核对记录。'));
  });

  test('别人的记录看不到', async () => {
    const { check } = await app.visitor().json('POST', '/api/checks/demo', { caseId: 'M001' });
    const response = await app.visitor().call('GET', `/api/checks/${check.id}`);
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.message, '没找到这条核对记录。');
  });

  test('6 份模板文件不叫豆包，缺风险等级时补上再核对', async () => {
    const user = app.visitor();
    const texts = m001Texts('before');
    texts.CHANGE = editLine(texts.CHANGE, 5, () => '风险等级,');
    const before = llm.calls.length;
    const { result } = await user.extract(uploads(texts));
    assert.equal(llm.calls.length, before);
    assert.deepEqual(result.missing.map((item) => item.path), ['event.risk_level']);
    result.case.event.risk_level = 'HIGH';
    const { check } = await user.json('POST', '/api/checks', { draftId: result.draftId, case: result.case });
    assert.deepEqual(failedRules(check), M001_FAILED);
    assert.equal(check.edits.length, 1);
  });

  test('换了表头的控制计划和 SOP 由豆包抽字段，结果和 M001 一样', async () => {
    const user = app.visitor();
    const texts = m001Texts('before');
    texts.CONTROL_PLAN = editLine(texts.CONTROL_PLAN, 7, () => 'Process,Control No.,Characteristic,Target,LSL,USL,Unit,Method,Frequency,Reaction Plan');
    texts.SOP = editLine(texts.SOP, 7, () => 'Process,Characteristic,Target,LSL,USL,Unit');
    const { result, list } = await user.extract(uploads(texts));
    assert.deepEqual(result.readBy, {
      CHANGE: 'template', PROCESS_FLOW: 'template', PFMEA: 'template', CONTROL_PLAN: 'doubao', SOP: 'doubao', INSPECTION_RECORD: 'template',
    });
    assert.equal(list.filter((item) => item.event === 'progress' && item.data.state === 'done').length, 6);
    assert.deepEqual([result.missing, result.unverified, result.notes], [[], [], []]);
    const { check } = await user.json('POST', '/api/checks', { draftId: result.draftId, case: result.case });
    assert.deepEqual(failedRules(check), M001_FAILED);
  });

  test('GBK 编码、Excel 工作簿和合并文件都能读', async () => {
    const user = app.visitor();
    const texts = m001Texts('before');
    const merged = Object.entries(texts).map(([type, text]) => `===${DOC_LABELS[type]}===\n${text}`).join('');
    const gbk = execFileSync('iconv', ['-f', 'UTF-8', '-t', 'GB18030'], { input: merged });

    const workbook = new ExcelJS.Workbook();
    for (const [type, text] of Object.entries(texts)) {
      const sheet = workbook.addWorksheet(DOC_LABELS[type]);
      for (const { cells } of parseCsv(text)) sheet.addRow(cells.map((cell) => (/^\d{4}-\d\d-\d\d$/.test(cell) ? new Date(cell) : /^\d+$/.test(cell) ? Number(cell) : cell)));
    }
    const xlsx = Buffer.from(await workbook.xlsx.writeBuffer());

    for (const [name, buffer] of [['合并.csv', gbk], ['合并.xlsx', xlsx]]) {
      const { result } = await user.extract([{ name, type: null, base64: buffer.toString('base64') }]);
      assert.deepEqual([result.missing, result.notes], [[], []], name);
      const { check } = await user.json('POST', '/api/checks', { draftId: result.draftId, case: result.case });
      assert.deepEqual(failedRules(check), M001_FAILED, name);
      assert.equal(check.rules[1].evidence[1].line, 8, name);
    }
  });

  test('Word 里的段落和表格都读得出；PDF 说准原因', async () => {
    const open = (name) => ({ name, base64: readFileSync(new URL(`files/${name}`, import.meta.url)).toString('base64') });
    const { documents, failures } = await readUploads([open('控制计划.docx'), open('作业指导书.pdf')]);
    const lines = readFileSync(new URL('free/卡钳螺栓/控制计划.txt', import.meta.url), 'utf8').trimEnd().split('\n').map((line) => (line.includes('\t') ? toCsvLine(line.split('\t')) : line));
    assert.deepEqual([documents[0].type, documents[0].lines], ['CONTROL_PLAN', lines]);
    assert.deepEqual(failures.map((item) => item.message), ['作业指导书.pdf 是 PDF，网页读不了，请换成 Excel 或 Word 再传。']);
  });

  test('先传 5 份，再补 1 份，字段接着上一次的', async () => {
    const user = app.visitor();
    const { SOP, ...rest } = m001Texts('before');
    const first = await user.extract(uploads(rest));
    assert.deepEqual(first.result.missing.map((item) => item.label), ['整份作业指导书']);
    const list = await user.events('POST', '/api/extract', { files: uploads({ SOP }), draftId: first.result.draftId });
    assert.deepEqual(list.at(-1).data.missing, []);
  });

  test('变更要求代码认不准时请豆包读，数必须在原话里，读出来的进字段表', async () => {
    const asked = createMockLlm();
    const reply = { target: '100' };
    asked.complete = async (messages) => {
      asked.calls.push(messages);
      return JSON.stringify({ items: [{ index: 1, ...reply }] });
    };
    const other = await startApp(asked);
    const texts = Object.fromEntries(Object.entries(m001Texts('after')).map(([type, text]) => [type, text.replaceAll('0,0,0,visible_particle', '80,75,85,N·m')]));
    texts.CHANGE = editLine(texts.CHANGE, 8, () => '变更内容,拧紧要求比原来的 90 再高一些，定在 100');
    const { result } = await other.visitor().extract(uploads(texts));
    assert.equal(asked.calls.length, 1);
    assert.deepEqual(result.case.event.affected_links[0].specification, { target: 100, minimum: null, maximum: null, unit: 'N·m' });
    assert.ok(result.steps.some((step) => step.name === '读变更要求' && step.by === 'doubao'));
    reply.target = '120';
    const invented = await other.visitor().extract(uploads(texts));
    assert.equal(invented.result.case.event.affected_links[0].specification, undefined);
    await other.close();
  });

  test('只换一份 SOP，其余 5 份沿用上次的', async () => {
    const user = app.visitor();
    const { result } = await user.extract(uploads(m001Texts('before')));
    const { check } = await user.json('POST', '/api/checks', { draftId: result.draftId });
    const replaced = await user.extract([{ name: 'SOP.csv', type: 'SOP', base64: base64(m001Text('after', 'SOP')) }], check.id);
    assert.deepEqual(replaced.result.missing, []);
    const next = await user.json('POST', '/api/checks', { draftId: replaced.result.draftId });
    assert.deepEqual(failedRules(next.check), []);
  });

  test('自己上传的文件：选定规格、出方案、两人同意、复跑，检验记录等重新检验，补上新记录才都对得上', async () => {
    const user = app.visitor();
    const { result } = await user.extract(uploads(plain(m001Texts('before'))));
    const { check } = await user.json('POST', '/api/checks', { draftId: result.draftId });
    const empty = await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'QUALITY_MANAGER', decision: 'APPROVED' });
    assert.equal(empty.error.message, '这次核对没有可以确认的修改方案。');

    const answers = { 'maximum:weld-10\nctq-nut-seat-spatter': '0' };
    const planned = await user.json('POST', `/api/checks/${check.id}/plan`, { answers, revisions: { SOP: { revision: 'C', date: '2024-02-05' } } });
    const redo = planned.check.resolution.changes[4].to;
    assert.deepEqual(planned.check.resolution.changes.map((item) => item.to), ['C', '2024-02-05', 0, 'C', redo, 'C']);
    const early = await user.json('POST', `/api/checks/${check.id}/plan`, {});
    assert.equal(early.error.message, '先定下来：焊接 WELD-10 螺母座面焊渣的上限以哪个为准。');
    await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'QUALITY_MANAGER', decision: 'APPROVED' });
    const { next } = await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'PROCESS_OWNER', decision: 'APPROVED' });
    assert.deepEqual([next.check.gate, awaitsRecord(next.check)], ['BLOCK', true]);
    const record = (check) => check.matrix.rows.find((row) => row.key === 'reference:SOP').cells.INSPECTION_RECORD.text;
    assert.equal(record(next.check), 'B', '检验记录原样不动');

    const file = Buffer.from(await (await user.call('GET', `/api/checks/${next.check.id}/files.xlsx`)).arrayBuffer());
    const again = await user.extract([{ name: '改好的.xlsx', base64: file.toString('base64') }]);
    assert.deepEqual(again.result.missing.map((item) => item.label), ['整份检验记录']);
    const report = await (await user.call('GET', `/api/checks/${next.check.id}/report?format=html`)).text();
    for (const said of ['先不放行，检验记录要重新检验', '新记录写：引用的作业指导书版本 C', '检验记录（重新检验后另出）']) assert.ok(report.includes(said), said);
    assert.ok((await (await user.call('GET', `/api/checks/${next.check.id}/notice`)).text()).includes('检验记录要重新检验，新记录出来以后再核对'));

    const renewed = m001Texts('before').INSPECTION_RECORD.replace('SOP,SOP-AXLE-SYN,B', 'SOP,SOP-AXLE-SYN,C').replace('2024-02-04', '2024-02-06');
    const added = await user.extract(uploads({ INSPECTION_RECORD: renewed }), next.check.id);
    assert.equal((await user.json('POST', '/api/checks', { draftId: added.result.draftId })).check.gate, 'CLEAR');
    assert.equal((await user.call('POST', `/api/checks/${check.id}/plan`, { answers })).status, 409);
  });

  test('说明只生成一次，问答记得上文并带术语', async () => {
    const user = app.visitor();
    const { check } = await user.json('POST', '/api/checks/demo', { caseId: 'M001' });
    assert.equal(await user.text('GET', `/api/checks/${check.id}/explain`), '豆包的回答。');
    const count = llm.calls.length;
    await user.text('GET', `/api/checks/${check.id}/explain`);
    assert.equal(llm.calls.length, count);

    const ask = (content) => user.events('POST', '/api/chat', { checkId: check.id, messages: [{ role: 'user', content }] });
    const events = await ask('什么是特殊特性');
    assert.equal(events.at(-1).data.terms[0].title, '特殊特性');
    const before = llm.calls.length;
    assert.ok((await user.text('POST', '/api/chat', { checkId: check.id, messages: [{ role: 'user', content: 'SOP 上限降到 0，日期再晚几天，还有哪几条过不了' }] })).startsWith('没认出“日期再晚几天”'));
    assert.equal(llm.calls.length, before + 1);
    assert.ok(llm.calls.at(-1)[0].content.startsWith('把质检人员的一句提问读成 JSON'));
    await ask('那反应计划呢');
    const sent = llm.calls.at(-1);
    assert.deepEqual([sent[1].content, sent.at(-1).content, sent.length], ['什么是特殊特性', '那反应计划呢', 4]);
    assert.ok(sent[0].content.includes('对不上') && !/CONTRADICTED|UNVERIFIABLE|召回/.test(sent[0].content));
    assert.ok(!sent.some((item) => item.content.startsWith('没认出') || item.content.includes('日期再晚几天')));
    await ask('召回的是哪款车');
    assert.ok(llm.calls.at(-1)[0].content.includes('Tacoma'));
    assert.ok(sent[0].content.includes('还停在 A 版'));
    assert.equal((await user.json('GET', `/api/chat?checkId=${check.id}`)).messages.length, 8);
  });

  test('导出 CSV 和网页报告', async () => {
    const user = app.visitor();
    const { check } = await user.json('POST', '/api/checks/demo', { caseId: 'M001' });
    const csv = await user.call('GET', `/api/checks/${check.id}/report?format=csv`);
    assert.ok(decodeURIComponent(csv.headers.get('content-disposition')).includes('核对报告_ECO-SYN-001'));
    assert.ok((await csv.text()).includes('不放行，7 条里 3 条没过'));
    const html = await user.call('GET', `/api/checks/${check.id}/report?format=html`);
    assert.ok((await html.text()).includes('RES-SYN-001'));
  });

  test('M018 日期早于批准，凭豁免放行；没有的案例说明白', async () => {
    const user = app.visitor();
    const { check } = await user.json('POST', '/api/checks/demo', { caseId: 'M018' });
    assert.equal(check.gate, 'CLEAR');
    const cell = check.matrix.rows.find((row) => row.key === 'revision_date').cells.PROCESS_FLOW;
    assert.deepEqual([cell.text, cell.state, cell.waiver], ['2024-01-15', 'ok', { id: 'WVR-SYN-001', line: 17 }]);
    assert.equal((await user.json('POST', '/api/checks/demo', { caseId: '__proto__' })).error.message, '没有这个案例。');
  });

  test('评测现场跑 30 组，210 个状态全对', async () => {
    const { total, right, groups, ms } = await app.visitor().json('GET', '/api/bench');
    assert.deepEqual([total, right, groups.length], [210, 210, 30]);
    assert.ok(ms >= 0);
  });

  test('运行记录写明每一步由谁做', async () => {
    const user = app.visitor();
    const texts = m001Texts('before');
    texts.SOP = editLine(texts.SOP, 7, () => 'Process,Characteristic,Target,LSL,USL,Unit');
    const { result } = await user.extract(uploads(texts));
    result.case.event.risk_level = 'MEDIUM';
    const { check } = await user.json('POST', '/api/checks', { draftId: result.draftId, case: result.case });
    assert.deepEqual(check.steps.map((step) => [step.name, step.by]), [
      ['读变更单', 'code'], ['读过程流程图', 'code'], ['读风险分析', 'code'], ['读控制计划', 'code'], ['读作业指导书', 'doubao'], ['读检验记录', 'code'],
      ['拿原文核对编号、版本、日期和数值', 'code'], ['改字段', 'person'], ['判 7 条规则，排对照台', 'code'],
    ]);
  });

  test('不同意的理由写进记录和报告', async () => {
    const user = app.visitor();
    const { check } = await user.json('POST', '/api/checks/demo', { caseId: 'M001' });
    await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'PROCESS_OWNER', decision: 'REJECTED', reason: '<b>现场还没换夹具</b>' });
    const report = await (await user.call('GET', `/api/checks/${check.id}/report?format=html`)).text();
    assert.ok(report.includes('现场还没换夹具') && !report.includes('<b>现场'));
  });

  test('修改通知单和改好的单份文件', async () => {
    const user = app.visitor();
    const { check } = await user.json('POST', '/api/checks/demo', { caseId: 'M001' });
    await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'QUALITY_MANAGER', decision: 'APPROVED' });
    const { next } = await user.json('POST', `/api/checks/${check.id}/confirm`, { role: 'PROCESS_OWNER', decision: 'APPROVED' });
    const notice = await (await user.call('GET', `/api/checks/${next.check.id}/notice`)).text();
    for (const text of ['质量文件修改通知单', 'XG-SYN-001', '生效日期', '签字', '作业指导书 A 版换成 B 版', '工艺负责人', '7 条都对得上', CAUTION]) assert.ok(notice.includes(text), text);
    const csv = await (await user.call('GET', `/api/checks/${next.check.id}/files/SOP`)).text();
    assert.equal(csv.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n'), m001Text('after', 'SOP'));
    assert.equal((await user.call('GET', `/api/checks/${next.check.id}/files/constructor`)).status, 404);
  });

  test('一份空文件不拖累另外五份', async () => {
    const user = app.visitor();
    const files = uploads(m001Texts('before')).map((file) => (file.name === '作业指导书.csv' ? { ...file, base64: '' } : file));
    const { result } = await user.extract(files);
    assert.deepEqual(result.notes, ['作业指导书.csv 是空文件。']);
    assert.deepEqual(result.missing.map((item) => item.label), ['整份作业指导书']);
  });

  test('空模板原样传上来，6 份都认得，只是没填', async () => {
    const user = app.visitor();
    const file = Buffer.from(await (await user.call('GET', '/api/samples/template.xlsx')).arrayBuffer());
    const { result } = await user.extract([{ name: '空模板.xlsx', base64: file.toString('base64') }]);
    assert.equal(Object.keys(result.sources).length, 6);
    assert.equal((await user.call('GET', '/api/samples/prose.xlsx')).status, 200);
    assert.equal((await user.call('GET', '/api/samples/constructor')).status, 404);
  });

  test('卡钳螺栓示例下载后原样传上来，核对结果和看案例一样', async () => {
    const user = app.visitor();
    const file = Buffer.from(await (await user.call('GET', '/api/samples/K001.xlsx')).arrayBuffer());
    const { result } = await user.extract([{ name: 'K001_6份文件.xlsx', base64: file.toString('base64') }]);
    assert.equal(Object.keys(result.sources).length, 6);
    assert.deepEqual(result.missing, []);
  });

  test('撑爆服务的文件在读之前就拦下', async () => {
    const user = app.visitor();
    const wide = new ExcelJS.Workbook();
    wide.addWorksheet('SOP').getCell('XFD1').value = 1;
    const tall = new ExcelJS.Workbook();
    tall.addWorksheet('SOP').getCell('A9000').value = 1;
    const bomb = new ExcelJS.Workbook();
    bomb.addWorksheet('SOP').getCell('A1').value = 'a'.repeat(13 * 1024 * 1024);
    const pack = async (book) => Buffer.from(await book.xlsx.writeBuffer({ zip: { compression: 'DEFLATE' } })).toString('base64');
    const messageOf = async (name, content) => (await user.extract([{ name, base64: content }])).error.message;
    assert.equal(await messageOf('宽.xlsx', await pack(wide)), '宽.xlsx 有超过 60 列的表，读不了。');
    assert.equal(await messageOf('长.xlsx', await pack(tall)), '长.xlsx 超过 2000 行，读不了。');
    assert.equal(await messageOf('炸.xlsx', await pack(bomb)), '炸.xlsx 打不开，请另存为 xlsx 或 csv 再传。');
    assert.equal(await messageOf('逗号.csv', base64(`${','.repeat(100000)}x`)), '逗号.csv 有一行超过 4000 字，读不了。');
    assert.deepEqual((await user.extract([{ name: '等号.csv', base64: base64(`===${' '.repeat(3900)}x`) }])).result.unknown, ['等号.csv']);
    assert.equal(await messageOf('换行.csv', base64(`${'\n'.repeat(100000)}x`)), '换行.csv 超过 2000 行，读不了。');
    const many = m001Text('before', 'CHANGE').replace('WELD-10,CTQ-NUT-SEAT-SPATTER\n', Array.from({ length: 51 }, (_, i) => `WELD-10,CTQ-${i}\n`).join(''));
    assert.equal(await messageOf('变更单.csv', base64(many)), '变更单写了 51 个受影响组合，一次最多核对 50 个。');
  });

  test('认不出类型的文件由用户指定，别的文件照旧', async () => {
    const user = app.visitor();
    const { SOP, ...rest } = m001Texts('before');
    const odd = { name: '车间资料.csv', base64: base64(SOP.replace('文件类型,SOP\n', '归口,焊接车间\n').replace('SOP-AXLE-SYN', 'DOC-7')) };
    const files = [...uploads(rest), odd];
    const { result } = await user.extract(files);
    assert.deepEqual(result.unknown, ['车间资料.csv']);
    const list = await user.events('POST', '/api/extract', { files, draftId: result.draftId, assign: { '车间资料.csv': 'SOP' } });
    const { data } = list.at(-1);
    assert.deepEqual([data.unknown, data.missing], [[], []]);
    assert.equal(list.filter((item) => item.event === 'progress' && item.data.state === 'done').length, 1);
  });

  test('Excel 合并单元格只取一次；指定了文件类型的多表工作簿按内容认', async () => {
    const user = app.visitor();
    const workbook = new ExcelJS.Workbook();
    for (const [type, text] of Object.entries(m001Texts('after'))) {
      const sheet = workbook.addWorksheet(DOC_LABELS[type]);
      for (const { cells } of parseCsv(text)) sheet.addRow(cells);
      for (const row of [1, 3, 5]) if (type !== 'CHANGE') sheet.mergeCells(`B${row}:F${row}`);
    }
    const file = Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64');
    const { result } = await user.extract([{ name: '合并格.xlsx', type: 'SOP', base64: file }]);
    assert.deepEqual([result.missing, result.notes], [[], []]);
    assert.equal((await user.json('POST', '/api/checks', { draftId: result.draftId })).check.gate, 'CLEAR');
  });

  test('核对前改过的字段会写进改好的文件，补传文件也不丢', async () => {
    const user = app.visitor();
    const { PFMEA, ...rest } = m001Texts('before');
    const { result } = await user.extract(uploads(rest));
    const edited = structuredClone(result.case);
    edited.documents.find((doc) => doc.document_type === 'SOP').fields.characteristics[0].specification.maximum = '0';
    const list = await user.events('POST', '/api/extract', { files: uploads({ PFMEA }), draftId: result.draftId, case: edited });
    const { draftId } = list.at(-1).data;
    assert.deepEqual((await user.json('GET', `/api/drafts/${draftId}`)).edits.map((item) => [item.from, item.to]), [['1', '0']]);

    const { check } = await user.json('POST', '/api/checks', { draftId });
    assert.deepEqual(failedRules(check), ['R004', 'R005']);
    const { check: planned } = await user.json('POST', `/api/checks/${check.id}/plan`, {});
    const planId = planned.resolution.id;
    await user.json('POST', `/api/checks/${check.id}/confirm`, { planId, role: 'QUALITY_MANAGER', decision: 'APPROVED' });
    const { next } = await user.json('POST', `/api/checks/${check.id}/confirm`, { planId, role: 'PROCESS_OWNER', decision: 'APPROVED' });
    assert.equal(next.check.gate, 'CLEAR');
    assert.equal(next.sources.SOP.lines[7], 'WELD-10,CTQ-NUT-SEAT-SPATTER,0,0,0,visible_particle');
    const notice = await (await user.call('GET', `/api/checks/${next.check.id}/notice`)).text();
    assert.ok(notice.includes('核对前改的'));
  });

  test('方案换过以后，拿旧方案来同意会被拦下', async () => {
    const user = app.visitor();
    const { result } = await user.extract(uploads(plain(m001Texts('before'))));
    const { check } = await user.json('POST', '/api/checks', { draftId: result.draftId });
    const plan = (value) => user.json('POST', `/api/checks/${check.id}/plan`, { answers: { 'maximum:weld-10\nctq-nut-seat-spatter': value } });
    const old = (await plan('0')).check.resolution.id;
    await plan('1');
    const response = await user.call('POST', `/api/checks/${check.id}/confirm`, { planId: old, role: 'QUALITY_MANAGER', decision: 'APPROVED' });
    assert.equal(response.status, 409);
  });

  test('浏览器断开以后不再调用豆包', async (t) => {
    const slow = createMockLlm();
    let release;
    const reached = new Promise((resolve) => { release = resolve; });
    slow.complete = async (messages) => {
      slow.calls.push(messages);
      release();
      await new Promise((resolve) => { setTimeout(resolve, 400); });
      throw new Error('没答上来');
    };
    const other = await startApp(slow);
    t.after(() => other.close());
    const controller = new AbortController();
    const texts = { SOP: editLine(m001Text('before', 'SOP'), 7, () => 'Process,Characteristic,Target,LSL,USL,Unit') };
    const request = fetch(`${other.origin}/api/extract`, { method: 'POST', signal: controller.signal, body: JSON.stringify({ files: uploads(texts) }) }).then((res) => res.text()).catch(() => {});
    await reached;
    controller.abort();
    await request;
    await new Promise((resolve) => { setTimeout(resolve, 700); });
    assert.equal(slow.calls.length, 1);
  });

  test('传错东西时说清楚哪里不对', async () => {
    const user = app.visitor();
    const messageOf = async (files) => (await user.extract(files)).error.message;
    assert.equal(await messageOf([]), '没有收到文件。');
    assert.equal(await messageOf([{ name: '空.csv', base64: '' }]), '空.csv 是空文件。');
    assert.equal(await messageOf([{ name: '大.csv', base64: base64('a'.repeat(2 * 1024 * 1024 + 1)) }]), '大.csv 超过 2 MB。');
    assert.equal(await messageOf([{ name: '旧.xls', base64: base64('abc') }]), '旧.xls 是旧版 Excel 格式，请另存为 xlsx 或 csv 再传。');
    assert.equal(await messageOf([{ name: '坏.xlsx', base64: base64('PK坏的') }]), '坏.xlsx 打不开，请另存为 xlsx 或 csv 再传。');
    const stale = await user.call('POST', '/api/checks', { draftId: 'nope' });
    assert.equal((await stale.json()).error.message, '这次上传已经过期，请重新传文件。');
    const broken = await fetch(`${app.origin}/api/chat`, { method: 'POST', body: '{' });
    assert.equal(broken.status, 400);
  });

  test('静态目录之外的文件取不到', async () => {
    for (const path of ['/..%2f..%2fpackage.json', '/core/..%2f..%2fserver%2fapp.js', '/%E0%A4%A']) {
      assert.equal((await fetch(app.origin + path)).status, 404, path);
    }
    assert.equal((await fetch(`${app.origin}/core/rules.js`)).status, 200);
  });
});

describe('豆包用不了', () => {
  let app;
  before(async () => { app = await startApp(createMockLlm({ fail: true })); });
  after(() => app.close());

  test('换了表头的文件按别名读，主流程照常', async () => {
    const user = app.visitor();
    const texts = m001Texts('before');
    texts.SOP = editLine(texts.SOP, 7, () => 'Process,Characteristic,Target,LSL,USL,Unit');
    const { result } = await user.extract(uploads(texts));
    assert.equal(result.readBy.SOP, 'aliases');
    const { check } = await user.json('POST', '/api/checks', { draftId: result.draftId });
    assert.deepEqual(statuses(check.rules).R002, 'CONTRADICTED');
  });

  test('没写文件编号的真实样式控制计划，读得出的留着，缺的列出来', async () => {
    const user = app.visitor();
    const text = ['某公司 控制计划', '零件号：AX-3301,编制：张工,版本/状态：C/0', '', '过程编号,过程名称,产品特性,特殊特性,规格/公差,测量技术,容量/频率,反应计划', 'OP20,总成焊接,孔径,CC,φ10.2 +0.1/-0,通止规,首末件,停线'].join('\n');
    const { result } = await user.extract([{ name: 'CP-2026.csv', base64: base64(text) }]);
    assert.equal(result.readBy.CONTROL_PLAN, 'aliases');
    assert.equal(result.case.documents[0].fields.characteristics[0].specification.maximum, 10.3);
    const labels = result.missing.filter((item) => item.docType === 'CONTROL_PLAN').map((item) => item.label);
    assert.deepEqual(labels, ['文件编号', '状态', '修订日期']);
    assert.deepEqual(result.unverified, []);
  });

  test('说明和问答给出代码拼的文字', async () => {
    const user = app.visitor();
    const { check } = await user.json('POST', '/api/checks/demo', { caseId: 'M001' });
    assert.ok((await user.text('GET', `/api/checks/${check.id}/explain`)).startsWith('作业指导书没跟上这次变更。变更单要求螺母座面焊渣的上限改到 0 颗，作业指导书是 1 颗。'));
    const ask = (content) => user.text('POST', '/api/chat', { checkId: check.id, messages: [{ role: 'user', content }] });
    assert.ok((await ask('SOP 哪里错了')).includes('作业指导书是 1 颗'));
    assert.match(await ask('SOP 上限改成 0，还有哪几条过不了'), /作业指导书的上限从 1 改成 0 以后，还有 R004、R005 没过/);
    assert.ok((await ask('那检验记录呢')).includes('检验记录已经按作业指导书 B 版写了'));
    assert.equal(await ask('按方案改完还有哪几条过不了'), `按方案改完 1 份文件、3 处，7 条都对得上。${CAUTION}`);
    assert.equal(await ask('M001 能放行了吗'), '还不能放行，7 条里 3 条没过：作业指导书还允许 1 颗焊渣（作业指导书第 8 行）；作业指导书是变更批准前修订的（作业指导书第 5 行）；检验记录引用的作业指导书 B 版还没发（检验记录第 10 行）。');
    assert.ok((await ask('R002 有问题吗')).startsWith('R002 对不上。'));
    assert.ok((await ask('只改作业指导书不动检验记录，能过吗')).endsWith(`以后，7 条都对得上。${CAUTION}`));
    assert.equal(await ask('两份都改了能过吗'), `按方案改完 1 份文件、3 处，7 条都对得上。${CAUTION}`);
    assert.equal(await ask('除了作业指导书，别的不改能过吗'), await ask('只改作业指导书能过吗'));
    assert.match(await ask('只改一份文件够吗'), /^只按方案改作业指导书.*以后，7 条都对得上。检验记录是 2024-02-04 出的/);
    assert.match(await ask('38 万辆这个数准吗'), /381,199.*缺陷报告/);
    for (const question of ['把作业指导书撤下来能过吗', '光改上限能过得了吗', '都照控制计划改，能过吗', '检验记录重新出一份就行了吗']) assert.match(await ask(question), /^没认出“.*没有重算。按现在的内容，7 条里 3 条没过/, question);
    for (const question of ['这个系统准不准', '豆包会不会判错', '结果靠谱吗', '判错了怎么办', 'AI 会不会看走眼', '这套规则靠得住吗', '你们的规则会不会漏掉问题']) assert.match(await ask(question), /30 组文件、210 个状态，判对 210 个。.*90 个字段读对 90 个，代码当时认出 82 个.*54 句没见过的.*答对 49 句.*评测页/, question);
    assert.equal(await ask('控制计划有问题吗'), '控制计划没有对不上的地方。');
    assert.equal(await ask('下一步该做什么'), '方案要改 1 份文件、3 处。质量负责人、工艺负责人都同意以后，按改好的内容再核对一遍。');
    for (const [question, start] of [['焊渣是什么', '焊渣是焊接时溅出来'], ['什么是螺母座面', '螺母座面是'], ['上限是什么意思', '上限是最多能到多少'], ['豁免是什么', '豁免就是经过批准'], ['放行是什么意思', '放行就是'], ['这个工具是干什么的', '工艺改了一处']]) assert.ok((await ask(question)).startsWith(start), question);
    assert.ok((await ask('召回的是哪款车')).includes('Tacoma'));
    assert.equal(await ask('今天天气怎么样'), '我只回答核对结果和质量文件的术语。');
    assert.ok((await ask('什么是特殊特性')).startsWith('特殊特性是'));
    assert.equal(await ask('控制计划的上限是多少'), '控制计划第 8 行的上限是 0 颗。');
    assert.equal(await ask('今天食堂吃什么'), '我只回答核对结果和质量文件的术语。');
    assert.equal(await ask('SOP 现在是哪一版'), '作业指导书第 3 行的版本是 A。');
    assert.equal(await ask('检验记录引用的是哪一版 SOP'), '检验记录第 10 行引用的作业指导书是 B 版。');
    assert.match(await ask('SOP 换成 B 版，日期改成 2024-02-05，上限改成 0'), /版本从 A 改成 B，作业指导书的修订日期从 2024-01-10 改成 2024-02-05，作业指导书的上限从 1 改成 0 以后，7 条都对得上/);
    assert.ok((await ask('已经做出来的零件怎么办')).includes('2024-02-05 才换版'));
    const trial = [{ path: 'documents.3.fields.characteristics.0.specification.maximum', value: 0 }];
    const tried = await user.text('POST', '/api/chat', { checkId: check.id, trial, messages: [{ role: 'user', content: 'SOP 的上限是多少' }] });
    assert.equal(tried, '作业指导书第 8 行的上限是 0 颗。');
    assert.equal(await ask('SOP 的上限是多少'), '作业指导书第 8 行的上限是 1 颗。');
    assert.ok((await ask('豆包做了什么')).includes('7 条规则都由代码判'));
    assert.match(await ask('SOP 上限改成 0、修订日期改成 2024-02-05，检验记录引用的 SOP 版本改成 A'), /7 条都对得上/);

    const texts = m001Texts('before');
    texts.CONTROL_PLAN = editLine(texts.CONTROL_PLAN, 8, (line) => line.replace('0,0,0', '0,0,2'));
    const { result } = await user.extract(uploads(texts));
    const other = (await user.json('POST', '/api/checks', { draftId: result.draftId })).check.id;
    const reply = await user.text('POST', '/api/chat', { checkId: other, messages: [{ role: 'user', content: '控制计划的上限是多少' }] });
    assert.equal(reply, '控制计划第 8 行的上限是 2 颗。');
    assert.ok(!(await user.text('POST', '/api/chat', { checkId: other, messages: [{ role: 'user', content: 'SOP 是什么' }] })).includes('焊渣案例'));
  });
});

test('限额：哪一条满了都不放行，过了时间恢复', () => {
  let now = 0;
  const allow = createLimiter(() => now);
  const by = (visitor) => [[visitor, 2, 1000], ['all', 3, 1000]];
  assert.deepEqual([allow(by('甲')), allow(by('甲')), allow(by('甲')), allow(by('乙')), allow(by('丙'))], [true, true, false, true, false]);
  now = 1500;
  assert.equal(allow(by('甲')), true);
});

test('不带 cookie 反复问，按地址也会被挡住', async (t) => {
  const llm = createMockLlm();
  const app = await startApp(llm);
  t.after(() => app.close());
  let last;
  for (let i = 0; i < 31; i += 1) {
    [last] = await Promise.all(Array.from({ length: 20 }, () => app.visitor().text('POST', '/api/chat', { messages: [{ role: 'user', content: '什么是特殊特性' }] })));
  }
  assert.equal(llm.calls.length, 600);
  assert.ok(last.endsWith('豆包次数用完了，这句按固定说法认的。'));
});

test('豆包说到一半断了，整段换成代码拼的，也不存下来', async (t) => {
  let broken = true;
  const llm = createMockLlm();
  const whole = llm.stream;
  llm.stream = async function* half(...args) {
    if (!broken) yield* whole(...args);
    else {
      yield '控制计划第 8 行写的';
      throw new Error('断了');
    }
  };
  const app = await startApp(llm);
  t.after(() => app.close());
  const user = app.visitor();
  const { check } = await user.json('POST', '/api/checks/demo', { caseId: 'M001' });
  const events = await user.events('GET', `/api/checks/${check.id}/explain`);
  assert.deepEqual(events.map((item) => item.event), ['delta', 'replace', 'done']);
  assert.equal(events.at(-1).data.by, 'code');
  broken = false;
  assert.equal(await user.text('GET', `/api/checks/${check.id}/explain`), '豆包的回答。');
});

test('智能体存来的核对：重新核对后换回链接，重复提交只存一次，打开的人各拿一份', async (t) => {
  const app = await startApp(createMockLlm());
  t.after(() => app.close());
  const bundle = Object.entries(m001Texts('before')).map(([type, text]) => `===${DOC_LABELS[type]}===\n${text}`).join('\n');
  const body = { runId: '20261220-134500-1234abcd', caseId: 'M001', stage: 'before', bundle };
  const coze = app.visitor();
  const { path } = await coze.json('POST', '/api/agent/checks', body);
  assert.match(path, /^\/#share-s[0-9a-f]{40}$/);
  assert.equal((await coze.json('POST', '/api/agent/checks', body)).path, path);
  assert.deepEqual((await coze.json('GET', '/api/checks')).items, []);

  const address = `/api/shared/${path.split('share-')[1]}`;
  const [judge, other] = [app.visitor(), app.visitor()];
  const first = await judge.json('POST', address, {});
  assert.deepEqual(failedRules(first.check), M001_FAILED);
  assert.equal(first.check.resolution.id, 'RES-SYN-001');
  assert.equal((await judge.json('POST', address, {})).check.id, first.check.id);
  assert.equal((await judge.json('GET', '/api/checks')).items.length, 1);
  await judge.json('POST', `/api/checks/${first.check.id}/confirm`, { role: 'QUALITY_MANAGER', decision: 'APPROVED' });
  const second = await other.json('POST', address, {});
  assert.notEqual(second.check.id, first.check.id);
  assert.deepEqual(second.check.approvals, []);

  assert.equal((await judge.call('POST', '/api/shared/s000', {})).status, 404);
  for (const wrong of [{ ...body, runId: 'x' }, { ...body, bundle: '' }, { ...body, bundle: '没有标记的一段话' }, { ...body, bundle: '长'.repeat(300001) }]) {
    assert.equal((await coze.call('POST', '/api/agent/checks', wrong)).status, 400);
  }
});
