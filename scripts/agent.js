import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { toBundle } from '../src/agent/bundle.js';
import { DEMOS, loadAccuracy, loadCase } from '../src/server/demo.js';

const root = fileURLToPath(new URL('../', import.meta.url));
// 扣子一个代码节点的代码超过约 30,000 字节就报“参数无效”。
export const LIMIT = 30000;

export const RESULT = ['run_id', 'checked_at', 'case_no', 'stage_no', 'change_no', 'change_title', 'gate', 'failed_rules', 'r001', 'r002', 'r003', 'r004', 'r005', 'r006', 'r007', 'bundle_text', 'plan_json', 'parent_run_id', 'parts_json'];
export const APPROVAL = ['run_id', 'plan_no', 'quality_opinion', 'process_opinion', 'refuse_reason', 'signed_at'];

// 两条工作流怎么连：inputs 写“节点.输出名”，带等号的是固定值。搭在扣子里的和测试里跑的是同一份。
// fallback 是节点出错时顶上的输出，流程照走，用户总能收到一句话。
const FAILED = '这次没核对成，请再发一遍。';
// 网页部署以后的网址，照“https://名字.coze.site”写，末尾不带斜杠。空着的时候，画布里没有请求节点，回复里也没有链接。
export const SITE = 'https://wf7qmq3qmd.coze.site';
export const flowsFor = (site) => ({
  qci_check: {
    inputs: ['text', 'parts', 'drafts', 'previous', 'previous_parts', 'case_id', 'stage'],
    nodes: [
      { id: 'read', title: '读文件', about: '按标记拆成 6 份，模板格式直接读；豆包抽出来的字段拿原文核对，找不到的不用', inputs: { text: 'start.text', parts: 'start.parts', drafts: 'start.drafts', previous: 'start.previous', previous_parts: 'start.previous_parts' }, outputs: ['files'] },
      { id: 'assemble', title: '拼案例', about: '把 6 份文件的字段拼成一个案例', inputs: { files: 'read.files', case_id: 'start.case_id', stage: 'start.stage' }, outputs: ['case_json'] },
      { id: 'judge', title: '判 7 条规则', about: 'R001 到 R007 逐条判：对得上、对不上、缺证据', inputs: { case_json: 'assemble.case_json' }, outputs: ['verdict'] },
      { id: 'arrange', title: '排对照台', about: '同一项在 6 份文件里各写了什么，排成一行', inputs: { case_json: 'assemble.case_json' }, outputs: ['matrix'] },
      { id: 'advise', title: '找断口写建议', about: '哪份文件第几行没跟上，要改什么', inputs: { files: 'read.files', case_json: 'assemble.case_json', verdict: 'judge.verdict', matrix: 'arrange.matrix' }, outputs: ['outcome'] },
    ],
    outputs: { outcome: 'advise.outcome' },
  },
  qci_main: {
    inputs: ['query', 'file_text', 'file_error', 'pdf_names', 'pdf_texts', 'history', 'signed'],
    nodes: [
      { id: 'route', title: '分流', about: '看这句话要核对、确认、查记录还是问规则', demos: true, inputs: { query: 'start.query', file_text: 'start.file_text', file_error: 'start.file_error', pdf_names: 'start.pdf_names', pdf_texts: 'start.pdf_texts', history: 'start.history', signed: 'start.signed' }, outputs: ['turn', 'has_term', 'term', 'text', 'parts', 'previous', 'previous_parts', 'case_id', 'stage'], fallback: { turn: JSON.stringify({ kind: 'say', reply: FAILED }) } },
      { id: 'lookup', lookup: true, title: '查术语', inputs: { Query: 'route.term' }, outputs: [{ outputList: ['output'] }] },
      { id: 'sort', title: '分拣', about: '模板格式的直接读，自由格式的挑出来请豆包抽字段', inputs: { text: 'route.text', parts: 'route.parts' }, outputs: ['has_free', { jobs: ['system', 'user'] }], fallback: { has_free: false, jobs: [] } },
      { id: 'ask', model: true, title: '请豆包抽字段', inputs: { jobs: 'sort.jobs' }, outputs: [{ drafts: 'text' }] },
      { id: 'check', flow: 'qci_check', title: '核对', inputs: { text: 'route.text', parts: 'route.parts', drafts: 'ask.drafts', previous: 'route.previous', previous_parts: 'route.previous_parts', case_id: 'route.case_id', stage: 'route.stage' }, outputs: ['outcome'] },
      { id: 'draft', title: '拟方案和改文件', about: '拟修改方案；两位负责人都同意后按方案改好', inputs: { turn: 'route.turn', outcome: 'check.outcome' }, outputs: ['draft', 'next_text', 'next_parts'], fallback: { draft: '{"failed":true}' } },
      { id: 'recheck', flow: 'qci_check', title: '改好后再核对', inputs: { text: 'draft.next_text', parts: 'draft.next_parts', case_id: 'route.case_id', stage: '=after' }, outputs: ['outcome'] },
      {
        id: 'reply', title: '拼回复', about: '第一行写结论，下面列哪份文件第几行；算出要存的记录',
        inputs: { turn: 'route.turn', outcome: 'check.outcome', draft: 'draft.draft', next_outcome: 'recheck.outcome', segments: 'lookup.outputList' },
        outputs: ['reply', 'has_result', 'has_approval', { result: RESULT }, { approval: APPROVAL }, 'page'],
        fallback: { reply: FAILED, has_result: false, has_approval: false },
      },
    ],
    last: {
      id: 'saved', title: '存上了没有', about: site ? '两张表有没存上的说一声；存上了的，末尾给网页链接' : '两张表有没存上的，在回复末尾说一声',
      inputs: { reply: 'reply.reply', has_result: 'reply.has_result', has_approval: 'reply.has_approval', result_saved: 'save_result.isSuccess', approval_saved: 'save_approval.isSuccess', ...(site && { site: `=${site}`, page: 'reply.page', shared: 'share.body' }) },
      outputs: ['reply'], fallback: { reply: FAILED },
    },
    outputs: Object.fromEntries(['reply', 'has_result', 'has_approval', 'result', 'approval', 'page'].map((name) => [name, `reply.${name}`])),
  },
});
export const FLOWS = flowsFor(SITE);

export async function loadDemoTexts() {
  const entries = Object.keys(DEMOS).map(async (id) => [id, toBundle((await loadCase(id, DEMOS[id])).sources)]);
  return Object.fromEntries(await Promise.all(entries));
}

async function bundleNode({ id, demos }) {
  const { outputFiles: [{ text }] } = await build({
    stdin: { contents: `export { run } from './src/agent/${id}.js';`, resolveDir: root },
    bundle: true, minify: true, charset: 'utf8', format: 'iife', globalName: 'QCI', target: 'es2022', write: false, logLevel: 'error',
  });
  const extra = demos ? `, ${JSON.stringify(await loadDemoTexts())}, ${JSON.stringify(await loadAccuracy())}` : '';
  return `async function main({ params }) {\n${text.trim()}\nreturn QCI.run(params${extra});\n}\n`;
}

// 每个代码节点一段代码，只有一个 main，用到的规则都包在里面。
export async function buildNodes(flows = FLOWS) {
  const nodes = Object.entries(flows).flatMap(([flow, { nodes: list, last }]) => [...list, last].filter(Boolean).filter((node) => !node.flow && !node.model && !node.lookup).map((node) => ({ ...node, owner: flow })));
  return Promise.all(nodes.map(async (node) => ({ ...node, code: await bundleNode(node) })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = new URL('../agent/代码节点/', import.meta.url);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  for (const { id, owner, title, code } of await buildNodes()) {
    const size = Buffer.byteLength(code);
    writeFileSync(new URL(`${owner}_${id}.js`, folder), code);
    console.log(`${owner} ${title} ${size} 字节${size > LIMIT ? '，超过上限' : ''}`);
  }
}
