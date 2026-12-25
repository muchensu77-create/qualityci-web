import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { run as assembleFiles } from '../agent/assemble.js';
import { readText } from '../agent/read.js';
import {
  applyEdits, applyResolution, attachWaivers, awaitsRecord, DOC_LABELS, draftPlan, evaluateCase, fileChanges, listFields, partsOf, placeEdits, remainingAdvice, ROLE_LABELS,
  runBench, setPath, STAGE_LABELS, toCsvReport, toHtmlReport, toNotice, totalOf,
} from '../core/index.js';
import { builtPages } from './built.js';
import { DEMOS, loadAccuracy, loadBench, loadCase, loadReading, loadSample } from './demo.js';
import { AppError, badRequest, notFound } from './errors.js';
import { readUploads, writeWorkbook } from './files.js';
import { answerQuestion, explainCheck } from './llm/explain.js';
import { extractDocuments } from './llm/extract.js';
import { readParts } from './parts.js';
import { createRouter, readJson, sendError, sendJson } from './router.js';
import { openStream } from './sse.js';
import { createStatic } from './static.js';
import { createTrace, since } from './trace.js';
import { agentLimits, createLimiter, modelLimits, visitorOf } from './visitor.js';

const HISTORY = 20;
const MAX_QUESTION = 500;
const MAX_REASON = 200;
const MAX_BUNDLE = 300_000;
// 智能体存来的记录归它名下，访客打开链接时各拿一份副本。
const AGENT = 'agent';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const directory = (path) => fileURLToPath(new URL(path, import.meta.url)).replace(/[\\/]$/, '');

const beijingTime = (now = new Date()) => new Date(now.getTime() + 8 * 3600e3).toISOString();

function newId(now = new Date()) {
  const beijing = beijingTime(now);
  const stamp = `${beijing.slice(0, 10).replaceAll('-', '')}-${beijing.slice(11, 19).replaceAll(':', '')}`;
  return `${stamp}-${randomBytes(4).toString('hex')}`;
}

const failedCount = (check) => check.rules.filter((item) => item.status !== 'PASS').length;

async function newCheck(caseData, trace, extra = {}) {
  const now = new Date();
  const outcome = await trace.run('判 7 条规则，排对照台', () => evaluateCase(caseData), (check) => {
    const failed = failedCount(check);
    return failed ? `${failed} 条没过` : '7 条都对得上';
  });
  return { id: newId(now), ...outcome, approvals: [], edits: [], parentId: null, repair: null, createdAt: now.toISOString(), ...extra, steps: trace.list };
}

function knownParts(text) {
  try {
    return readParts(text);
  } catch {
    throw badRequest('字段传得不对，或者太长。');
  }
}

const hash = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

const view = ({ check, case: caseData, sources, explanation = null }) => ({ check, case: caseData, sources, explanation });

function sendFile(res, { name, type, body, inline = false }) {
  res.writeHead(200, {
    'content-type': type, 'cache-control': 'no-store',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`,
  });
  res.end(body);
}

export function createApp({ store, llm, glossary }) {
  const router = createRouter();
  const allow = createLimiter();
  let benchData = null;
  let accuracy;

  // 每次真的调用豆包前都过一遍限额；浏览器断开后不再调用。
  function modelFor({ req, res, visitor }) {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    let limited = false;
    const spend = () => {
      controller.signal.throwIfAborted();
      if (allow(modelLimits(req, visitor))) return;
      limited = true;
      throw new Error('豆包调用次数到上限了');
    };
    return {
      limited: () => limited,
      headers: req.headers,
      signal: controller.signal,
      llm: {
        async* stream(...args) {
          spend();
          yield* llm.stream(...args);
        },
        async complete(...args) {
          spend();
          return llm.complete(...args);
        },
      },
    };
  }

  // 页面正在试改时，按试改后的值回答，不动存下来的记录。
  function withTrial(record, trial) {
    if (!Array.isArray(trial) || !trial.length) return record;
    const changed = structuredClone(record.case);
    const known = new Set(listFields(record.case).map((field) => field.path));
    for (const { path, value } of trial.slice(0, 50)) if (known.has(path)) setPath(changed, path, value);
    const { case: caseData, error } = applyEdits(record.case, changed);
    if (error) throw badRequest(error, 'FIELD_INVALID');
    return { ...record, case: caseData, check: { ...record.check, ...evaluateCase(caseData) } };
  }

  // 认不出类型的文件由用户指定是哪类，只重读这几份。
  function assignTypes({ documents, failures }, assign) {
    if (!assign || typeof assign !== 'object') return { documents, failures };
    const chosen = documents.filter(({ name }) => Object.hasOwn(assign, name) && Object.hasOwn(DOC_LABELS, String(assign[name])));
    return { documents: chosen.map((item) => ({ ...item, type: assign[item.name] })), failures };
  }

  async function requireCheck(visitor, id) {
    const record = await store.getCheck(visitor, id);
    if (!record) throw notFound('没找到这条核对记录。');
    return record;
  }

  async function requireDraft(visitor, id) {
    const draft = typeof id === 'string' ? await store.getDraft(visitor, id) : null;
    if (!draft) throw notFound('这次上传已经过期，请重新传文件。');
    return draft;
  }

  // 把页面上改过的字段并进草稿，连同之前改过的一起记下来。
  function mergeEdits(draft, submitted) {
    const { case: caseData, edits, error } = applyEdits(draft.case, submitted ?? draft.case);
    if (error) throw badRequest(error, 'FIELD_INVALID');
    return { ...draft, case: attachWaivers(caseData), edits: [...(draft.edits ?? []), ...edits] };
  }

  router.on('GET', '/api/health', async ({ res }) => {
    sendJson(res, 200, { ok: true, store: store.kind, ...await llm.status() });
  });

  router.on('GET', '/api/bench', async ({ res }) => {
    const { baseline, mutations } = benchData ??= await loadBench();
    const start = performance.now();
    const groups = runBench(baseline, mutations);
    const ms = since(start);
    const states = groups.flatMap((group) => group.rules);
    sendJson(res, 200, { ms, total: states.length, right: states.filter((item) => item.status === item.expected).length, groups });
  });

  router.on('GET', '/api/bench/reading', async ({ res }) => {
    sendJson(res, 200, { result: await loadReading() });
  });

  router.on('GET', '/api/samples/:name', async ({ res, params }) => {
    const sample = await loadSample(params.name);
    if (!sample) throw notFound('没有这个示例。');
    const [name, sources] = sample;
    sendFile(res, { name, type: XLSX, body: await writeWorkbook(sources) });
  });

  router.on('POST', '/api/checks/demo', async ({ req, res, visitor }) => {
    const { caseId } = await readJson(req);
    if (!Object.hasOwn(DEMOS, String(caseId))) throw badRequest('没有这个案例。');
    const trace = createTrace();
    const loaded = await trace.run('读 6 份文件', () => loadCase(caseId, DEMOS[caseId]), () => '模板格式，直接读');
    const record = { ...loaded, check: await newCheck(loaded.case, trace) };
    await store.saveCheck(visitor, record);
    sendJson(res, 201, view(record));
  });

  // 智能体核对完把编号、6 份原文和豆包抽好的字段存过来，这里重新核对，换回一个能打开的链接。同一编号和内容只存一次。
  router.on('POST', '/api/agent/checks', async ({ req, res }) => {
    const { runId, caseId = null, stage = 'upload', bundle, parts = '' } = await readJson(req);
    if (typeof runId !== 'string' || !/^\d{8}-\d{6}-[0-9a-f]{8}$/.test(runId)) throw badRequest('核对编号不对。');
    if (typeof bundle !== 'string' || !bundle.trim() || bundle.length > MAX_BUNDLE) throw badRequest('没收到 6 份文件的原文，或者原文太长。');
    if (typeof parts !== 'string' || parts.length > MAX_BUNDLE) throw badRequest('字段传得不对，或者太长。');
    if (!allow(agentLimits)) throw new AppError(429, 'TOO_MANY', '存得太频繁，过几分钟再试。');
    const id = `s${hash(runId, bundle, parts).slice(0, 40)}`;
    if (!await store.getCheck(AGENT, id)) {
      const trace = createTrace();
      const known = Object.hasOwn(STAGE_LABELS, String(stage)) ? stage : 'upload';
      const read = await trace.run('读智能体传来的文件', () => readText(bundle, knownParts(parts)), ({ model }) => (Object.keys(model).length ? `${Object.keys(model).length} 份用智能体抽好的字段` : '模板格式，直接读'));
      if (!Object.keys(read.sources).length) throw badRequest('原文里没读出能核对的文件。');
      const caseData = JSON.parse(assembleFiles({ files: read, case_id: caseId && String(caseId).slice(0, 80), stage: known }).case_json);
      const readBy = Object.fromEntries(Object.keys(read.model).map((type) => [type, 'doubao']));
      await store.saveCheck(AGENT, { case: caseData, sources: read.sources, check: await newCheck(caseData, trace, { id, readBy }) });
    }
    sendJson(res, 201, { path: `/#share-${id}` });
  });

  router.on('POST', '/api/shared/:id', async ({ res, visitor, params }) => {
    const shared = await store.getCheck(AGENT, params.id);
    if (!shared) throw notFound('没找到这条核对记录。');
    const id = `${newId(new Date(shared.check.createdAt)).slice(0, 16)}${hash(visitor, shared.check.id).slice(0, 8)}`;
    const { explanation, ...copy } = shared;
    if (!await store.getCheck(visitor, id)) await store.saveCheck(visitor, { ...copy, check: { ...shared.check, id } });
    sendJson(res, 200, view(await store.getCheck(visitor, id)));
  });

  router.on('POST', '/api/extract', async ({ req, res, visitor }) => {
    const { files, baseId, draftId: earlier, case: submitted, assign } = await readJson(req);
    const base = earlier ? mergeEdits(await requireDraft(visitor, earlier), submitted) : baseId ? await requireCheck(visitor, baseId) : null;
    const { documents, failures } = assignTypes(await readUploads(files), assign);
    const stream = openStream(res);
    try {
      for (const { type, name } of documents) stream.send('progress', { docType: type, name, state: 'reading' });
      for (const { type, name, message } of failures) stream.send('progress', { docType: type, name, state: 'failed', message });
      const result = await extractDocuments(documents, {
        ...modelFor({ req, res, visitor }), onProgress: (item) => stream.send('progress', item),
        base: base && { parts: partsOf(base.case), sources: base.sources, readBy: base.readBy ?? base.check?.readBy },
      });
      const notes = [...failures.map((item) => item.message), ...result.notes];
      if (!Object.keys(result.sources).length && !result.unknown.length) throw badRequest(notes.join(' '), 'NOTHING_READ');
      const reread = new Set(Object.keys(result.sources).filter((type) => result.sources[type] !== base?.sources[type]));
      const edits = (base?.edits ?? []).filter((item) => !reread.has(item.docType));
      const draft = { ...result, id: newId(), notes, edits, steps: [...(base?.steps ?? []), ...result.steps] };
      await store.saveDraft(visitor, draft);
      stream.send('result', { ...draft, draftId: draft.id });
    } catch (error) {
      if (!(error instanceof AppError)) console.error(error);
      const known = error instanceof AppError ? error : new AppError(500, 'INTERNAL', '读文件时出错了，请再传一次。');
      stream.send('error', { code: known.code, message: known.message });
    }
    stream.end();
  });

  router.on('GET', '/api/drafts/:id', async ({ res, visitor, params }) => {
    const draft = await requireDraft(visitor, params.id);
    sendJson(res, 200, { ...draft, draftId: draft.id });
  });

  router.on('POST', '/api/checks', async ({ req, res, visitor }) => {
    const { draftId, case: submitted } = await readJson(req);
    const draft = mergeEdits(await requireDraft(visitor, draftId), submitted);
    const caseData = { ...draft.case, case_id: draft.case.event.event_id ?? '未编号' };
    const trace = createTrace(draft.steps);
    if (draft.edits.length) trace.add({ name: '改字段', by: 'person', ms: null, result: `改了 ${draft.edits.length} 处` });
    const edits = placeEdits(draft.sources, draft.edits);
    const record = { case: caseData, sources: draft.sources, check: await newCheck(caseData, trace, { edits, readBy: draft.readBy }) };
    await store.saveCheck(visitor, record);
    sendJson(res, 201, view(record));
  });

  router.on('GET', '/api/checks', async ({ res, visitor }) => {
    sendJson(res, 200, { items: await store.listChecks(visitor) });
  });

  router.on('GET', '/api/checks/:id', async ({ res, visitor, params }) => {
    const record = await requireCheck(visitor, params.id);
    const next = await store.findNext(visitor, params.id);
    sendJson(res, 200, { ...view(record), nextId: next?.check.id ?? null });
  });

  router.on('POST', '/api/checks/:id/plan', async ({ req, res, visitor, params }) => {
    const { answers, revisions } = await readJson(req);
    const { check, case: caseData, sources } = await requireCheck(visitor, params.id);
    if (!['advice', 'draft'].includes(check.resolution?.kind)) throw new AppError(409, 'NO_PLAN', '这次核对没有要改的地方。');
    if (await store.findNext(visitor, check.id)) throw new AppError(409, 'ALREADY_REPAIRED', '这份方案已经确认并复跑过了。');
    const { changes, open, hold, problem } = draftPlan(caseData, sources, { answers: answers ?? {}, revisions: revisions ?? {}, today: beijingTime().slice(0, 10) });
    if (open.length) throw badRequest(`先定下来：${open[0].title}。`, 'QUESTION_OPEN');
    if (problem) throw badRequest(problem, 'FIELD_INVALID');
    if (!changes.length) throw badRequest('先选好要改成什么。', 'NOTHING_TO_CHANGE');
    check.resolution = {
      ...check.resolution, id: `RES-${randomBytes(4).toString('hex').toUpperCase()}`, kind: 'draft', changes, total: totalOf(changes), hold, rest: remainingAdvice(caseData, sources, changes),
    };
    check.approvals = [];
    await store.saveResolution(check.id, check.resolution);
    sendJson(res, 200, { check });
  });

  async function repair(visitor, { check, case: caseData, sources }) {
    const trace = createTrace(check.approvals.map(({ role, at }) => ({ name: `${ROLE_LABELS[role]}同意方案`, by: 'person', ms: null, at, result: check.resolution.id })));
    // 检验记录不改，等重新检验以后把新记录传上来。
    const changes = fileChanges(check.resolution.changes);
    const repaired = await trace.run('按方案改文件', () => applyResolution(caseData, sources, { changes }, check.edits), () => `改了 ${changes.length} 处`);
    const extra = { parentId: check.id, readBy: check.readBy, repair: { ...check.resolution, edits: check.edits, approvals: check.approvals } };
    const next = { ...repaired, check: await newCheck(repaired.case, trace, extra) };
    return await store.saveCheck(visitor, next) ? next : store.findNext(visitor, check.id);
  }

  router.on('POST', '/api/checks/:id/confirm', async ({ req, res, visitor, params }) => {
    const { role, decision, reason, planId } = await readJson(req);
    if (!Object.hasOwn(ROLE_LABELS, String(role))) throw badRequest('没有这个角色。');
    if (!['APPROVED', 'REJECTED'].includes(decision)) throw badRequest('只能选同意或不同意。');
    const record = await requireCheck(visitor, params.id);
    const { check } = record;
    if (!check.resolution?.changes) throw new AppError(409, 'NO_PLAN', '这次核对没有可以确认的修改方案。');
    const done = await store.findNext(visitor, check.id);
    if (done) {
      sendJson(res, 200, { check, next: view(done) });
      return;
    }
    if (planId !== undefined && planId !== check.resolution.id) throw new AppError(409, 'PLAN_CHANGED', '方案已经换过了，刷新页面看新的方案再确认。');
    const why = decision === 'REJECTED' ? String(reason ?? '').trim().slice(0, MAX_REASON) : '';
    if (decision === 'REJECTED' && !why) throw badRequest('写一下不同意的理由。');
    check.approvals = await store.saveApproval(check.id, { role, decision, reason: why || null, at: new Date().toISOString() });
    const agreed = check.approvals.length === 2 && check.approvals.every((item) => item.decision === 'APPROVED');
    sendJson(res, 200, { check, next: agreed ? view(await repair(visitor, record)) : null });
  });

  async function sendText(stream, reply) {
    const start = performance.now();
    let text = '';
    for await (const { text: part, replace } of reply.parts()) {
      if (stream.closed) return null;
      text = replace ? part : text + part;
      stream.send(replace ? 'replace' : 'delta', { text: part });
    }
    return { text, by: reply.by, ms: since(start) };
  }

  router.on('GET', '/api/checks/:id/explain', async ({ req, res, visitor, params }) => {
    const { check, explanation } = await requireCheck(visitor, params.id);
    const stream = openStream(res);
    let written = explanation;
    if (explanation) stream.send('delta', { text: explanation.text });
    else {
      written = await sendText(stream, explainCheck(check, modelFor({ req, res, visitor })));
      // 只存豆包写完整的，代码拼的下次打开再请豆包写。
      if (written?.by === 'doubao') await store.saveExplanation(check.id, written);
    }
    stream.send('done', { by: written?.by, ms: written?.ms });
    stream.end();
  });

  router.on('GET', '/api/chat', async ({ res, visitor, url }) => {
    const messages = await store.listMessages(visitor, url.searchParams.get('checkId'), HISTORY);
    sendJson(res, 200, { messages: messages.map(({ role, content }) => ({ role, content })) });
  });

  router.on('POST', '/api/chat', async ({ req, res, visitor }) => {
    const { checkId = null, messages, trial } = await readJson(req);
    const question = Array.isArray(messages) ? String(messages.at(-1)?.content ?? '').trim() : '';
    if (!question) throw badRequest('还没写问题。');
    if (question.length > MAX_QUESTION) throw badRequest(`问题最多 ${MAX_QUESTION} 字。`);
    const record = checkId ? withTrial(await requireCheck(visitor, checkId), trial) : null;
    const history = await store.listMessages(visitor, checkId, HISTORY);
    const { model } = await llm.status();
    const { reply } = answerQuestion(
      { check: record?.check, caseData: record?.case, glossary, accuracy: await (accuracy ??= loadAccuracy()), history, question }, { ...modelFor({ req, res, visitor }), model },
    );
    const stream = openStream(res);
    const written = await sendText(stream, reply);
    if (written?.text) {
      await store.addMessage(visitor, checkId, { role: 'user', content: question });
      await store.addMessage(visitor, checkId, { role: 'assistant', content: written.text, tried: reply.tried });
    }
    stream.send('done', { by: written?.by, read: reply.read, terms: reply.terms.map(({ id, title, text, example }) => ({ id, title, text, example })) });
    stream.end();
  });

  router.on('GET', '/api/checks/:id/files.xlsx', async ({ res, visitor, params }) => {
    const { check, sources } = await requireCheck(visitor, params.id);
    const name = `${check.change.id ?? check.caseId}_${STAGE_LABELS[check.stage]}.xlsx`;
    const { INSPECTION_RECORD: record, ...others } = sources;
    sendFile(res, { name, type: XLSX, body: await writeWorkbook(awaitsRecord(check) ? others : sources) });
  });

  router.on('GET', '/api/checks/:id/files/:type', async ({ res, visitor, params }) => {
    const { sources } = await requireCheck(visitor, params.id);
    if (!Object.hasOwn(sources, params.type)) throw notFound('没有这份文件。');
    const body = `\uFEFF${sources[params.type].lines.join('\r\n')}\r\n`;
    sendFile(res, { name: `${DOC_LABELS[params.type]}.csv`, type: 'text/csv; charset=utf-8', body });
  });

  router.on('GET', '/api/checks/:id/notice', async ({ res, visitor, params }) => {
    const { check } = await requireCheck(visitor, params.id);
    if (!(check.repair ?? check.resolution)?.changes) throw notFound('这次核对没有修改方案，出不了通知单。');
    sendFile(res, { name: `修改通知单_${check.change.id ?? check.caseId}.html`, type: 'text/html; charset=utf-8', body: toNotice(check), inline: true });
  });

  router.on('GET', '/api/checks/:id/report', async ({ res, visitor, params, url }) => {
    const { check, sources } = await requireCheck(visitor, params.id);
    const html = url.searchParams.get('format') === 'html';
    const name = `核对报告_${check.change.id ?? check.caseId}_${check.id}.${html ? 'html' : 'csv'}`;
    sendFile(res, { name, type: `text/${html ? 'html' : 'csv'}; charset=utf-8`, body: html ? toHtmlReport(check, sources) : toCsvReport(check), inline: html });
  });

  const built = builtPages();
  const serveStatic = createStatic([
    ...(built ? [{ prefix: '/', directory: built }] : []),
    { prefix: '/core/', directory: directory('../core/') },
    { prefix: '/', directory: directory('../../public/') },
  ]);

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = router.match(req.method, url.pathname);
      if (route) await route.handler({ req, res, url, params: route.params, visitor: visitorOf(req, res) });
      else if (url.pathname.startsWith('/api/')) throw notFound('没有这个接口。');
      else if (!['GET', 'HEAD'].includes(req.method) || !await serveStatic(req, res, url.pathname)) throw notFound('没有这个页面。');
    } catch (error) {
      sendError(req, res, error);
    }
  });
}
