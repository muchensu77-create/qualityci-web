import { readFile, writeFile } from 'node:fs/promises';
import { cellsOf, listCells, listTried, settleReading } from '../src/core/asked.js';
import { evaluateCase } from '../src/core/check.js';
import { DOC_LABELS } from '../src/core/constants.js';
import { readValue, showValue } from '../src/core/fields.js';
import { DEMOS, loadCase } from '../src/server/demo.js';
import { cleanReading } from '../src/server/llm/ask.js';
import { createDoubao } from '../src/server/llm/client.js';
import { askMessages } from '../src/server/llm/prompts.js';

// 豆包读问句的评测：读出来的意思落到格子上，和人标的比。用法：npm run asks，可加题目文件和结果文件。
const [file = new URL('../data/bench/asks.json', import.meta.url), output] = process.argv.slice(2);
const questions = JSON.parse(await readFile(file, 'utf8'));
const doubao = createDoubao();
const { llm, model } = await doubao.status();
if (!llm) {
  console.error('豆包没接通，跑不了这份评测');
  process.exit(1);
}
const { case: caseData } = await loadCase('M001', DEMOS.M001);
const check = evaluateCase(caseData);
const cells = listCells(caseData);
const plan = check.resolution.changes;

const nameOf = (cell) => `${DOC_LABELS[cell.docType]} ${cell.name}`;
const shown = ({ cell, value }) => `${nameOf(cell)}=${showValue(cell.kind, value) || '空'}`;
// 题目里写的“作业指导书 上限=0”换成格子和值。
const triedOf = (items) => items.map((item) => {
  const [name, value] = item.split('=');
  const cell = cellsOf(caseData).find((one) => nameOf(one) === name);
  return { path: cell.path, value: readValue(cell.kind, value).value };
});

const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

async function readOne(item) {
  const tried = triedOf(item.after?.tried ?? []);
  const before = item.after && { question: item.after.question, tried: listTried(caseData, tried) };
  const start = performance.now();
  const raw = await doubao.complete(askMessages({ cells, plan, before, question: item.question }), { temperature: 0, timeout: 20000 }).catch((error) => error.message);
  const ms = Math.round(performance.now() - start);
  try {
    const reading = cleanReading(raw);
    const more = reading.more || (reading.kind === 'status' && tried.length > 0);
    const { changes, problems, mentions } = settleReading(caseData, check, `${more ? item.after?.question : ''}\n${item.question}`, { ...reading, more }, tried);
    const edits = changes.map(shown);
    const kindOk = item.kind === undefined || [item.kind].flat().includes(reading.kind);
    const right = kindOk && (!['change', 'status'].includes(reading.kind) || item.edits === undefined || (item.open ? problems.length > 0 : !problems.length && same(edits, item.edits) && (item.notes ?? []).every((name) => mentions.includes(name))));
    return { question: item.question, right, ms, kind: reading.kind, edits, problems, mentions, reading };
  } catch (error) {
    return { question: item.question, right: false, ms, error: error.message, raw };
  }
}

const results = [];
const queue = questions.map((item, index) => [item, index]);
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) results[next[1]] = await readOne(next[0]);
}));
for (const { right, question, kind, edits, problems, mentions, error } of results) {
  if (!right) console.log(`✗ ${question}\n  ${error ?? [kind, ...edits, ...problems, ...mentions].join('｜')}`);
}
const times = results.map((item) => item.ms).sort((a, b) => a - b);
console.log(`${model}：${questions.length} 句，读对 ${results.filter((item) => item.right).length} 句，一句中位 ${times[Math.floor(times.length / 2)]} 毫秒，最慢 ${times.at(-1)} 毫秒`);
if (output) await writeFile(output, JSON.stringify({ model, results }, null, 1));
