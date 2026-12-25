import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluateCase } from '../src/core/index.js';
import { loadBench, loadCase } from '../src/server/demo.js';
import { runBench } from '../src/core/bench.js';
import { bundle } from './bundle.js';

const root = new URL('../', import.meta.url);
const scripts = ['src', 'public', 'scripts'].flatMap((folder) => readdirSync(new URL(`${folder}/`, root), { recursive: true })
  .filter((name) => name.endsWith('.js')).map((name) => `${folder}/${name}`));
for (const path of scripts) execFileSync(process.execPath, ['--check', fileURLToPath(new URL(path, root))], { stdio: 'inherit' });

const data = new URL('data/', root);
const terms = JSON.parse(readFileSync(new URL('terms.json', data), 'utf8'));
if (terms.length !== 20 || terms.some((term) => !term.title || !term.text)) throw new Error('术语要有 20 条，每条都有标题和正文');

const cases = [['M001', 'm001/before', 'before', 'BLOCK'], ['M001', 'm001/after', 'after', 'CLEAR'], ['M018', 'm018', 'sample', 'CLEAR'], ['K001', 'k001', 'sample', 'BLOCK']];
for (const [id, folder, stage, gate] of cases) {
  const { case: caseData } = await loadCase(id, { folder, stage });
  if (evaluateCase(caseData).gate !== gate) throw new Error(`${folder} 的结论不对`);
}

const { baseline, mutations } = await loadBench();
const states = runBench(baseline, mutations).flatMap((group) => group.rules);
const wrong = states.filter((item) => item.status !== item.expected).length;
if (states.length !== 210 || wrong) throw new Error(`评测应有 210 个状态全对，现在有 ${states.length} 个，错 ${wrong} 个`);
console.log(`检查了 ${scripts.length} 个脚本、${terms.length} 条术语、${cases.length} 组案例文件和 ${states.length} 个评测状态`);
console.log(await bundle());
