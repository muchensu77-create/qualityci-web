import { readdir, readFile } from 'node:fs/promises';
import { runBench } from '../core/bench.js';
import { DOC_LABELS, DOC_TYPES } from '../core/constants.js';
import { assembleCase, parseDocument, templateLines, toLines } from '../core/parse.js';

const FILES = {
  CHANGE: 'change.csv', PROCESS_FLOW: 'process-flow.csv', PFMEA: 'pfmea.csv', CONTROL_PLAN: 'control-plan.csv', SOP: 'sop.csv',
  INSPECTION_RECORD: 'inspection-record.csv',
};
const DATA = new URL('../../data/', import.meta.url);

export const DEMOS = {
  M001: { folder: 'm001/before', stage: 'before' },
  M018: { folder: 'm018', stage: 'sample' },
  K001: { folder: 'k001', stage: 'sample' },
};

export async function loadCase(caseId, { folder, stage }) {
  const parts = {};
  const sources = {};
  for (const type of DOC_TYPES) {
    const text = await readFile(new URL(`${folder}/${FILES[type]}`, DATA), 'utf8');
    const { partial, issues } = parseDocument(type, text);
    if (issues.length) throw new Error(`${folder}/${FILES[type]}：${issues[0].message}`);
    parts[type] = partial;
    sources[type] = { name: `${DOC_LABELS[type]}.csv`, lines: toLines(text) };
  }
  return { case: assembleCase(parts, { caseId, stage }).case, sources };
}

export async function loadBench() {
  const read = async (path) => JSON.parse(await readFile(new URL(path, DATA), 'utf8'));
  const names = (await readdir(new URL('bench/mutations/', DATA))).filter((name) => name.endsWith('.json')).sort();
  return { baseline: await read('bench/baseline.json'), mutations: await Promise.all(names.map((name) => read(`bench/mutations/${name}`))) };
}

// 规则评测现算；first-run.json 是 8 份新文件第一次读的成绩，那以后改过代码，不再更新。
export async function loadAccuracy() {
  const { baseline, mutations } = await loadBench();
  const states = runBench(baseline, mutations).flatMap((group) => group.rules);
  const firstRun = JSON.parse(await readFile(new URL('bench/first-run.json', DATA), 'utf8'));
  return { groups: mutations.length, states: states.length, right: states.filter((item) => item.status === item.expected).length, ...firstRun };
}

// 豆包读文件的评测要花调用次数，跑一次存下来，页面读存好的结果。
export async function loadReading() {
  try {
    return JSON.parse(await readFile(new URL('bench/reading-result.json', DATA), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const SAMPLES = {
  'M001.xlsx': async () => ['M001_6份文件.xlsx', (await loadCase('M001', DEMOS.M001)).sources],
  'K001.xlsx': async () => ['K001_6份文件.xlsx', (await loadCase('K001', DEMOS.K001)).sources],
  'prose.xlsx': async () => {
    const { sources } = await loadCase('M001', DEMOS.M001);
    const lines = toLines(await readFile(new URL('samples/sop-prose.txt', DATA), 'utf8'));
    return ['M001_作业指导书是一段文字.xlsx', { ...sources, SOP: { name: '作业指导书', lines } }];
  },
  'template.xlsx': async () => ['空模板_6份文件.xlsx', Object.fromEntries(DOC_TYPES.map((type) => [type, { lines: templateLines(type) }]))],
};

export async function loadSample(name) {
  return Object.hasOwn(SAMPLES, name) ? SAMPLES[name]() : null;
}
