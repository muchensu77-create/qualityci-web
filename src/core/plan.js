import { CONTROL_FIELDS, DOC_LABELS, DOC_TYPES, SPEC_FIELDS } from './constants.js';
import { recordAt } from './csv.js';
import { getPath } from './fields.js';
import { findInline } from './inline.js';
import { buildMatrix } from './matrix.js';
import { partOf } from './names.js';
import { identity, lineOf, pairKey, spaced, textOrNull, toDate, toNumber } from './normalize.js';
import { placeOf } from './parse.js';
import { applyResolution, holdPeriod, proposeResolution, specOptions } from './resolve.js';
import { isNewer, suggestRevision } from './revision.js';
import { affectedPairs, controlRow, currentDocument, referenceMatches, runRules, specProblem, validSpec } from './rules.js';

const SPEC_KEYS = SPEC_FIELDS.map(({ key }) => key);
const CONTROL_KEYS = CONTROL_FIELDS.map(({ key }) => key);

// 版本号旧的是文件、新的是引用时，代码分不清谁错了，让人来选。
function referenceQuestion(row, rows) {
  const type = row.key.split(':')[1];
  const [current, cited] = [row.cells[type]?.text, row.cells.INSPECTION_RECORD.text];
  const otherwiseBroken = rows.some((item) => !item.key.startsWith('reference') && item.cells[type]?.state === 'bad');
  if (!row.cells[type] || otherwiseBroken || !isNewer(cited, current)) return [];
  const name = DOC_LABELS[type];
  return [{
    key: row.key, title: spaced(`检验记录引用${name} ${cited} 版，现行是 ${current} 版，哪边对`),
    options: [
      { value: 'document', text: spaced(`${name}该换成 ${cited} 版`), docs: [] },
      { value: 'record', text: spaced(`记录填错了，按 ${current} 版重新检验`), docs: [] },
    ],
  }];
}

const isSpec = (row) => SPEC_KEYS.includes(row.key.split(':')[0]);

// 变更单写明了改到多少，是批准过的，照它改，不用再问。
const settledByChange = ({ rows }) => rows.filter((row) => row.status === 'bad' && isSpec(row) && row.cells.CHANGE?.text)
  .map((row) => [row.key, row.cells.CHANGE.raw ?? row.cells.CHANGE.text]);

// 要人来定的地方：变更单没写明时规格以哪个值为准，控制计划里空着的内容填什么，引用和现行版本哪边对。
function planQuestions({ rows }) {
  return rows.filter((row) => row.status === 'bad').flatMap((row) => {
    const [kind] = row.key.split(':');
    const label = spaced(partOf(row.group, row.label));
    if (kind === 'reference') return referenceQuestion(row, rows);
    if (isSpec(row)) return row.cells.CHANGE?.text ? [] : [{ key: row.key, title: `${label}以哪个为准`, options: specOptions(row) }];
    if (CONTROL_KEYS.includes(kind) && row.cells.CONTROL_PLAN.line) return [{ key: row.key, title: label }];
    return [];
  });
}

// 返回的 column 从 1 数起；写在句子里的返回 inline，是这一行里的位置；都定位不到返回 null。
function locate(sources, { docType, key, line, from }) {
  const lines = sources[docType]?.lines ?? [];
  if (!line || line > lines.length) return null;
  const place = placeOf(docType, lines, line, key);
  if (place) return { column: place.column + 1, meta: place.meta };
  const matches = recordAt(lines, line).cells.flatMap((cell, index) => (from !== null && identity(cell) === identity(from) ? [index + 1] : []));
  if (matches.length === 1) return { column: matches[0], meta: false };
  const inline = findInline(lines[line - 1], key, from);
  return inline && { column: null, inline };
}

export function placeEdits(sources, edits) {
  return edits.map((edit) => {
    const key = edit.path.split('.').at(-1);
    return { ...edit, ...(locate(sources, { docType: edit.docType, key, line: edit.line, from: edit.from || null }) ?? { column: null }) };
  });
}

function changeMaker(caseData, sources) {
  return function change({ docType, key, label, path, locator, to }) {
    const index = caseData.documents.findIndex((doc) => doc.document_type === docType);
    const full = `documents.${index}.${path}`;
    const from = getPath(caseData, full) ?? null;
    const line = lineOf(locator);
    // 控制计划的表里没有这一列，原来也空着的，写在那一行末尾。
    const added = from === null && line && CONTROL_KEYS.includes(key) ? { column: null, append: label } : null;
    const place = from === to ? null : locate(sources, { docType, key, line, from }) ?? added;
    return place ? [{ docType, doc: caseData.documents[index].document_id, label, path, line, ...place, from, to }] : [];
  };
}

function contentChanges(caseData, answers, change) {
  return answers.flatMap(([rowKey, given]) => {
    const answer = textOrNull(given);
    if (!answer || rowKey.startsWith('reference')) return [];
    const split = rowKey.indexOf(':');
    const [key, pair] = [rowKey.slice(0, split), rowKey.slice(split + 1)];
    const ofSpec = SPEC_KEYS.includes(key);
    const types = ofSpec ? ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD'] : ['CONTROL_PLAN'];
    const { label } = [...SPEC_FIELDS, ...CONTROL_FIELDS].find((field) => field.key === key);
    return types.flatMap((docType) => {
      const rows = currentDocument(caseData, docType)?.fields.characteristics ?? [];
      const at = rows.findLastIndex((row) => pairKey(row.process_step_id, row.characteristic_id) === pair);
      if (at < 0) return [];
      const path = `fields.characteristics.${at}.${ofSpec ? 'specification.' : ''}${key}`;
      return change({ docType, key, label, path, locator: rows[at].locator, to: ofSpec && key !== 'unit' ? toNumber(answer) : answer });
    });
  });
}

function referenceChanges(caseData, versionOf, change) {
  const record = currentDocument(caseData, 'INSPECTION_RECORD');
  return ['SOP', 'CONTROL_PLAN'].flatMap((type) => {
    const reference = record?.fields.references?.[type];
    const target = currentDocument(caseData, type);
    if (!reference || !target?.document_id) return [];
    const wanted = { document_id: target.document_id, revision: versionOf(type) ?? target.revision };
    if (!wanted.revision || referenceMatches(reference, wanted)) return [];
    const base = { docType: 'INSPECTION_RECORD', locator: reference.locator };
    const path = `fields.references.${type}`;
    return [
      ...change({ ...base, key: 'document_id', label: spaced(`引用的${DOC_LABELS[type]}编号`), path: `${path}.document_id`, to: wanted.document_id }),
      ...change({ ...base, key: 'revision', label: spaced(`引用的${DOC_LABELS[type]}版本`), path: `${path}.revision`, to: wanted.revision }),
    ];
  });
}

// 几个规格分开选，合起来可能上下限颠倒，出方案前先看一遍。
function brokenSpec(caseData, sources, changes) {
  const { case: next } = applyResolution(caseData, sources, { changes });
  for (const type of new Set(changes.map((item) => item.docType))) {
    const doc = currentDocument(next, type);
    for (const pair of affectedPairs(next.event)) {
      const row = ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD'].includes(type) && controlRow(doc, pair);
      const before = row && controlRow(currentDocument(caseData, type), pair);
      if (row && !validSpec(row) && validSpec(before)) return `照这样选，${DOC_LABELS[type]}的${specProblem(row)}。`;
    }
  }
  return null;
}

export const draftPlan = (caseData, sources, options) => draftOn(buildMatrix(caseData), caseData, sources, options);

export function draftOn(matrix, caseData, sources, { answers = {}, revisions = {}, today }) {
  const questions = planQuestions(matrix);
  const change = changeMaker(caseData, sources);
  const content = contentChanges(caseData, [...settledByChange(matrix), ...questions.map(({ key }) => [key, answers[key]])], change);
  const dates = matrix.rows.find((row) => row.key === 'revision_date').cells;
  const touched = new Set(content.map((item) => item.docType));
  for (const type of DOC_TYPES) if (type !== 'CHANGE' && dates[type].state === 'bad') touched.add(type);
  const open = questions.filter((item) => !textOrNull(answers[item.key]));
  for (const type of ['SOP', 'CONTROL_PLAN']) if (answers[`reference:${type}`] === 'document' && currentDocument(caseData, type)) touched.add(type);

  const cited = currentDocument(caseData, 'INSPECTION_RECORD')?.fields.references ?? {};
  const chosen = (type) => {
    const doc = currentDocument(caseData, type);
    return {
      docType: type, from: doc.revision,
      revision: textOrNull(revisions[type]?.revision) ?? suggestRevision(doc.revision, cited[type]?.revision),
      date: textOrNull(revisions[type]?.date) ?? today,
    };
  };
  const undecided = new Set(open.map((item) => item.key));
  const references = referenceChanges(caseData, (type) => (touched.has(type) ? chosen(type).revision : null), change)
    .filter((item) => !undecided.has(`reference:${item.path.split('.')[2]}`));
  // 新版本号和检验记录引用的不一样，才要按新版重新检验、另出记录；已批准的记录写得对就不动它。
  if (references.length) touched.add('INSPECTION_RECORD');

  const revised = DOC_TYPES.filter((type) => touched.has(type)).map(chosen);
  const problem = revised.map(({ docType, from, revision, date }) => {
    if (revision === from) return `${DOC_LABELS[docType]}的新版本不能还是 ${from}。`;
    if (isNewer(from, revision)) return `${DOC_LABELS[docType]}现行 ${from} 版，新版本不能往回写成 ${revision}。`;
    if (!toDate(date)) return `${DOC_LABELS[docType]}的修订日期要写成 2024-02-01 这样。`;
    const basis = revised.filter((item) => ['SOP', 'CONTROL_PLAN'].includes(item.docType) && toDate(item.date) > toDate(date));
    if (docType === 'INSPECTION_RECORD' && basis.length) return `检验记录要在${DOC_LABELS[basis[0].docType]}换版以后重新检验，日期不能早于 ${basis[0].date}。`;
    if (toDate(date) < caseData.event.approved_at) return `${DOC_LABELS[docType]}的修订日期不能早于批准日期 ${caseData.event.approved_at}。`;
    return null;
  }).find(Boolean) ?? null;

  const changes = revised.flatMap(({ docType, revision, date }) => {
    const { loc } = currentDocument(caseData, docType);
    return [
      ...change({ docType, key: 'revision', label: '版本', path: 'revision', locator: loc?.revision, to: revision }),
      ...change({ docType, key: 'revision_date', label: '修订日期', path: 'revision_date', locator: loc?.revision_date, to: toDate(date) ?? date }),
      ...[...content, ...references].filter((item) => item.docType === docType),
    ];
  });
  const trouble = problem ?? brokenSpec(caseData, sources, changes);
  return { questions, open, revised, changes, hold: holdPeriod(caseData.event, changes), problem: trouble && spaced(trouble) };
}

export function remainingAdvice(caseData, sources, changes) {
  const next = applyResolution(caseData, sources, { changes });
  return proposeResolution(next.case, runRules(next.case))?.items ?? [];
}
