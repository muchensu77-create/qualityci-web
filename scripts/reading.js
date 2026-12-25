import { readFile, writeFile } from 'node:fs/promises';
import { buildPartial } from '../src/core/parse.js';
import { scoreReading } from '../src/core/reading.js';
import { createDoubao } from '../src/server/llm/client.js';
import { extractRecord } from '../src/server/llm/extract.js';

const data = new URL('../data/bench/', import.meta.url);
const cases = JSON.parse(await readFile(new URL('reading.json', data), 'utf8'));
const doubao = createDoubao();
const { llm, model } = await doubao.status();
if (!llm) {
  console.error('豆包没接通，跑不了这份评测');
  process.exit(1);
}

async function read(item) {
  const start = performance.now();
  const base = { name: item.name, type: item.type };
  try {
    const record = await extractRecord(item.type, item.text.split('\n'), doubao, {});
    const fields = scoreReading(item, buildPartial(item.type, record));
    return { ...base, ms: Math.round(performance.now() - start), fields };
  } catch (error) {
    console.error(`${item.name}：${error.message}`);
    const fields = item.expected.map(([label, , expected]) => ({ label, expected, got: null, right: false, flagged: true }));
    return { ...base, ms: Math.round(performance.now() - start), fields };
  }
}

// 读对的只记名字，读错的才把标准答案和读成的值都留下。
const brief = ({ label, right, ...detail }) => (right ? { label, right } : { label, right, ...detail });

const results = [];
for (let i = 0; i < cases.length; i += 4) results.push(...await Promise.all(cases.slice(i, i + 4).map(read)));
const fields = results.flatMap((item) => item.fields);
const summary = {
  model, at: new Date().toISOString(), total: fields.length, right: fields.filter((item) => item.right).length,
  cases: results.map((item) => ({ ...item, fields: item.fields.map(brief) })),
};
await writeFile(new URL('reading-result.json', data), `${JSON.stringify(summary, null, 1)}\n`);
console.log(`${model}：${results.length} 份文件，${summary.total} 个字段，对 ${summary.right} 个`);
for (const item of results) {
  const wrong = item.fields.filter((field) => !field.right);
  console.log(`${item.name}，${item.ms} 毫秒，${wrong.length ? wrong.map((field) => `${field.label}应为 ${field.expected}，读成 ${field.got}`).join('；') : '全对'}`);
}
