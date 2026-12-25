import { DOC_LABELS, DOC_TYPES } from '../../core/constants.js';
import { extractMessages, hasContent, readModelJson } from '../../core/extracting.js';
import { assembleCase, buildPartial, findMissing, parseDocument, requirement } from '../../core/parse.js';
import { fillSteps } from '../../core/scope.js';
import { affectedPairs, requirementsOf } from '../../core/rules.js';
import { pairKey, spaced } from '../../core/normalize.js';
import { verifyAgainstSource } from '../../core/verify.js';
import { badRequest } from '../errors.js';
import { since } from '../trace.js';
import { classifyMessages, requirementMessages } from './prompts.js';

const TIMEOUT = 60000;
const ATTEMPTS = 2;

export async function extractRecord(type, lines, llm, options) {
  let lastError;
  for (let attempt = 0; attempt < ATTEMPTS && !options.signal?.aborted; attempt += 1) {
    try {
      const text = await llm.complete(extractMessages(type, lines), { ...options, temperature: 0.1, timeout: TIMEOUT });
      const record = readModelJson(text);
      if (!record.document_id && !record.event_id && !record.items?.length) throw new Error('模型没有抽出字段');
      return record;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function classify(document, llm, options) {
  try {
    const answer = await llm.complete(classifyMessages(document.name, document.lines), { ...options, temperature: 0, timeout: 20000 });
    return DOC_TYPES.find((type) => new RegExp(`\\b${type}\\b`).test(answer)) ?? null;
  } catch {
    return null;
  }
}

async function readDocument(type, document, llm, options) {
  const strict = parseDocument(type, document.text);
  if (!strict.issues.length) return { partial: strict.partial, by: 'template' };
  try {
    return { partial: buildPartial(type, await extractRecord(type, document.lines, llm, options)), by: 'doubao' };
  } catch {
    const loose = parseDocument(type, document.text, { loose: true });
    return hasContent(loose.partial) ? { partial: loose.partial, by: 'aliases' } : null;
  }
}

async function sortByType(documents, { llm, options, onProgress, notes }) {
  const byType = new Map();
  const unknown = [];
  for (const document of documents) {
    const type = document.type ?? await classify(document, llm, options);
    if (!type) {
      unknown.push(document.name);
      onProgress({ docType: null, name: document.name, state: 'failed' });
    } else if (byType.has(type)) {
      notes.push(`${DOC_LABELS[type]}收到两份，用的是 ${byType.get(type).name}，没用 ${document.name}。`);
    } else byType.set(type, document);
  }
  return { byType, unknown };
}

const DIGITS = /\d+(?:\.\d+)?/g;

// 变更内容写了要改到多少、代码又认不准时请豆包读。读出来的数必须在原话里有，填进字段表由人确认。
async function readRequirement(caseData, llm, options) {
  const { event } = caseData;
  const summary = event.change_summary ?? '';
  const pairs = affectedPairs(event);
  const numbers = summary.replace(/\d+(?:\.\d+)?\s*%/g, '').match(DIGITS) ?? [];
  const { byPair, unclear } = requirementsOf(caseData);
  const known = byPair.size > 0 && !unclear.length;
  if (!numbers.length || !pairs.length || known) return null;

  const start = performance.now();
  const units = (pair) => caseData.documents.flatMap((doc) => doc.fields.characteristics ?? [])
    .find((item) => pairKey(item.process_step_id, item.characteristic_id) === pair.key)?.specification.unit;
  const step = (by, result) => ({ name: '读变更要求', by, ms: since(start), result });
  try {
    const named = pairs.map((pair) => ({ name: `${pair.process_step_id} ${pair.characteristic_id}`, unit: units(pair) }));
    const { items = [] } = readModelJson(await llm.complete(requirementMessages(summary, named), { ...options, temperature: 0.1, timeout: 30000 }));
    const written = items.flatMap((item) => {
      const pair = pairs[Number(item.index) - 1];
      const quoted = [item.target, item.minimum, item.maximum, item.spec_text].flatMap((value) => String(value ?? '').match(DIGITS) ?? []);
      const { specification } = requirement(item);
      return pair && specification && quoted.every((value) => numbers.includes(value)) ? [{ pair, specification }] : [];
    });
    for (const link of event.affected_links) {
      const own = written.find(({ pair }) => pair.key === pairKey(link.process_step_id, link.characteristic_id));
      if (own) Object.assign(link, { specification: { ...own.specification, unit: own.specification.unit ?? units(own.pair) ?? null }, locator: event.loc?.change_summary ?? link.locator });
    }
    return step('doubao', written.length ? `读出 ${written.length} 个特性的新规格` : '没有和规格有关的数');
  } catch {
    return step('code', '豆包没回答，按固定说法认');
  }
}

const MAX_AFFECTED = 50;

function assertScale({ event }) {
  const sizes = { 受影响工序: event.affected_process_steps, 受影响特性: event.affected_characteristics, 受影响组合: event.affected_links };
  for (const [name, list] of Object.entries(sizes)) {
    if (list.length > MAX_AFFECTED) throw badRequest(`变更单写了 ${list.length} 个${name}，一次最多核对 ${MAX_AFFECTED} 个。`, 'TOO_MANY_LINKS');
  }
}

const READ_RESULT = { template: '模板格式，直接读', doubao: '抽出字段', aliases: '豆包没回答，按表头对照读' };

export async function extractDocuments(documents, { llm, headers = {}, signal, onProgress = () => {}, base = null }) {
  const notes = [];
  const options = { headers, signal };
  const { byType, unknown } = await sortByType(documents, { llm, options, onProgress, notes });
  const parts = { ...base?.parts };
  const sources = { ...base?.sources };
  const readBy = { ...base?.readBy };
  const steps = {};

  await Promise.all([...byType].map(async ([type, document]) => {
    const start = performance.now();
    onProgress({ docType: type, name: document.name, state: 'extracting' });
    const outcome = await readDocument(type, document, llm, options);
    const ms = since(start);
    if (outcome) {
      parts[type] = outcome.partial;
      sources[type] = { name: document.name, lines: document.lines };
      readBy[type] = outcome.by;
    } else notes.push(`${document.name} 没读出字段。`);
    steps[type] = {
      name: spaced(`读${DOC_LABELS[type]}`), by: outcome?.by === 'doubao' ? 'doubao' : 'code', ms, result: outcome ? READ_RESULT[outcome.by] : '没读出字段',
    };
    onProgress({ docType: type, name: document.name, state: outcome ? 'done' : 'failed', by: outcome?.by ?? null, ms });
  }));

  const { case: caseData } = assembleCase(fillSteps(parts, sources, Object.keys(readBy).filter((type) => readBy[type] === 'doubao')), { stage: 'upload', infer: readBy.CHANGE === 'doubao' });
  const { scope_from: found } = caseData.event;
  if (found) notes.push(`变更单没单列受影响特性，按变更内容里写到的“${found.join('、')}”核对。`);
  assertScale(caseData);
  const asked = byType.has('CHANGE') && parts.CHANGE ? await readRequirement(caseData, llm, options) : null;
  const missing = findMissing(caseData);
  const start = performance.now();
  const checked = verifyAgainstSource(caseData, sources);
  const unverified = checked.filter((item) => !item.found);
  const verified = {
    name: '拿原文核对编号、版本、日期和数值', by: 'code', ms: since(start),
    result: unverified.length ? `${checked.length} 个里有 ${unverified.length} 个在原文没找到` : `${checked.length} 个都在原文找到`,
  };
  return { case: caseData, sources, missing, unverified, notes, unknown, readBy, steps: [...DOC_TYPES.map((type) => steps[type]), asked, verified].filter(Boolean) };
}
