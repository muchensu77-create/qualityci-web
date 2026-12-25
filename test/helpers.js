import { readFileSync, readdirSync } from 'node:fs';
import { parseDocument, assembleCase, toLines } from '../src/core/parse.js';
import { DOC_TYPES } from '../src/core/constants.js';

export { applyMutation } from '../src/core/bench.js';

const root = new URL('../data/', import.meta.url);
const FILES = {
  CHANGE: 'change', PROCESS_FLOW: 'process-flow', PFMEA: 'pfmea', CONTROL_PLAN: 'control-plan', SOP: 'sop',
  INSPECTION_RECORD: 'inspection-record',
};

export const readJson = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
export const m001Text = (stage, type) => readFileSync(new URL(`m001/${stage}/${FILES[type]}.csv`, root), 'utf8');

export function m001Texts(stage) {
  return Object.fromEntries(DOC_TYPES.map((type) => [type, m001Text(stage, type)]));
}

// M001 的变更单写明了上限改到 0；换成 plain 就是没写明的，要人来定以哪个为准。
export const SUMMARY = '螺母座面焊渣上限由 1 颗改为 0 颗，统一装防飞溅挡板，螺母座面 100% 目视检查';
export const plain = (texts) => ({ ...texts, CHANGE: texts.CHANGE.replace(SUMMARY, '统一装防飞溅挡板') });

export function buildCase(texts, options = { caseId: 'M001', stage: 'before' }) {
  const parts = Object.fromEntries(Object.entries(texts).map(([type, text]) => [type, parseDocument(type, text).partial]));
  const sources = Object.fromEntries(Object.entries(texts).map(([type, text]) => [type, { name: `${FILES[type]}.csv`, lines: toLines(text) }]));
  return { ...assembleCase(parts, options), sources };
}

export function mutations() {
  return readdirSync(new URL('bench/mutations/', root)).sort().map((name) => readJson(`bench/mutations/${name}`));
}

export function statuses(rules) {
  return Object.fromEntries(rules.map((item) => [item.rule, item.status]));
}

export function editLine(text, number, edit) {
  const lines = text.trimEnd().split('\n');
  lines[number - 1] = edit(lines[number - 1]);
  return `${lines.join('\n')}\n`;
}
