import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPROVAL, buildNodes, FLOWS, flowsFor, RESULT, SITE } from './agent.js';

// 把两条工作流拼成扣子画布能粘贴的样子，输入、输出、连线和代码一次带齐：node scripts/agent-canvas.js 输出文件夹。
// 一条一个文件，内容就是在画布上按 cmd+C 得到的那段文字。
const START = '100001';
const END = '900001';
const SPACE = '7573917555149996086';
const MAIN = '7721262919514980367';
const CHECK = { id: '7721257043373834281', version: 'v0.0.11' };
const CODES = { string: 1, boolean: 3, object: 6, list: 103 };
// 一串文字、一串文件和一串对象的类型码不一样，写错了平台会把里面的 JSON 文字拆成对象。
const codeOf = (type, schema) => (type !== 'list' || schema?.type !== 'string' ? CODES[type] : schema.assistType ? 105 : 99);
// 两张表和字段在扣子里的编号，从画布上复制出来的。建表时的字段连着编，后来加的列编号另起，写在 later 里。
const TABLES = {
  result: { id: '7721244523971559466', first: 1840892228609, fields: RESULT, later: { parts_json: 1841290692609 }, sort: 'run_id', limit: 20 },
  approval: { id: '7721220817786454042', first: 1840892274689, fields: APPROVAL, later: {}, sort: 'signed_at', limit: 20 },
};
const fieldId = ({ first, fields, later }, name) => later[name] ?? first + fields.indexOf(name);

const literal = (content, type = 'string') => ({ type, value: { type: 'literal', content, rawMeta: { type: CODES[type] ?? 1 } } });
const ref = (blockID, name, type = 'string', more = {}) => ({ type, ...more, value: { type: 'ref', content: { source: 'block-output', blockID, name }, rawMeta: { type: codeOf(type, more.schema) } } });
const text = (name) => ({ type: 'string', name });
const meta = (title, description = '') => ({ title, description });
// 出错就用设定的内容顶上，流程照走。
const onError = (fallback, timeoutMs = 60000) => ({ processType: 2, switch: true, timeoutMs, retryTimes: 1, dataOnErr: JSON.stringify(fallback) });

// 输出怎么写：'名字' 是文字，has_ 开头的是真假，{ 名字: [字段] } 是对象，{ 名字: 'text' } 是一串文字；jobs 和 outputList 是一串对象。
const LISTS = { jobs: true, outputList: true };
const variable = (item) => {
  if (typeof item === 'string') return { type: item.startsWith('has_') ? 'boolean' : 'string', name: item };
  const [[name, fields]] = Object.entries(item);
  if (fields === 'text') return { type: 'list', name, schema: { type: 'string' } };
  const schema = fields.map(text);
  return LISTS[name] ? { type: 'list', name, schema: { type: 'object', schema } } : { type: 'object', name, schema };
};
const nameOf = (item) => (typeof item === 'string' ? item : Object.keys(item)[0]);
const blankOf = (item) => {
  const { name, type } = variable(item);
  return [name, { string: '', boolean: false, list: [], object: {} }[type]];
};

function codeNode(id, { title, about, code, language = 5, inputs, outputs, fallback = {} }) {
  return {
    id, type: '5',
    data: {
      nodeMeta: meta(title, about), version: 'v2', outputs: outputs.map(variable),
      inputs: { inputParameters: inputs, code, language, settingOnError: onError({ ...Object.fromEntries(outputs.map(blankOf)), ...fallback }) },
    },
  };
}

// 查不到或出错都当作没有记录，核对照常往下走。
const queryNode = (id, title, table) => ({
  id, type: '43',
  data: {
    nodeMeta: meta(title),
    inputs: {
      databaseInfoList: [{ databaseInfoID: table.id }],
      selectParam: {
        condition: { conditionList: [], logic: 'AND' }, limit: table.limit, orderByList: [{ fieldID: fieldId(table, table.sort), isAsc: false }],
        fieldList: table.fields.map((name) => ({ fieldID: fieldId(table, name), isDistinct: false })),
      },
      settingOnError: onError({ outputList: [], rowNum: 0 }),
    },
    outputs: [{ type: 'list', name: 'outputList', schema: { type: 'object', schema: table.fields.map(text) } }, { type: 'integer', name: 'rowNum' }],
  },
});

const DONE = [{ type: 'object', name: 'errorBody', schema: [text('errorMessage'), text('errorCode')], readonly: true }, { type: 'boolean', name: 'isSuccess', readonly: true }];
const insertNode = (id, title, table, from, group) => ({
  id, type: '46',
  data: {
    nodeMeta: meta(title),
    inputs: {
      databaseInfoList: [{ databaseInfoID: table.id }],
      insertParam: {
        fieldInfo: table.fields.map((name) => [
          { name: 'fieldID', input: { type: 'string', value: { type: 'literal', content: String(fieldId(table, name)) } } },
          { name: 'fieldValue', input: ref(from, `${group}.${name}`) },
        ]),
      },
      settingOnError: onError({ outputList: [], rowNum: 0 }),
    },
    outputs: [{ type: 'list', name: 'outputList', schema: { type: 'object', schema: [] } }, { type: 'integer', name: 'rowNum' }, ...DONE],
  },
});

// 子工作流按发布过的版本引用，qci_check 重新发布后要改 CHECK.version。
const callNode = (id, title, inputs, outputs) => ({
  id, type: '9',
  data: {
    nodeMeta: { ...meta(title), isImageflow: false },
    inputs: {
      workflowId: CHECK.id, spaceId: SPACE, workflowVersion: CHECK.version, type: 0, settingOnError: onError(Object.fromEntries(outputs.map((name) => [name, '']))),
      inputDefs: inputs.map(({ name, input }) => ({ input: {}, name, required: false, type: input.type, ...(input.schema ? { schema: input.schema } : {}) })), inputParameters: inputs,
    },
    outputs: outputs.map((name) => ({ ...text(name), required: false })),
  },
});

const FILES = { type: 'list', schema: { type: 'string', assistType: 1 } };
const startNode = (outputs) => ({ id: START, type: '1', data: { nodeMeta: meta('开始'), outputs, trigger_parameters: [] } });

// 子工作流把结果交回去；主工作流直接把拼好的回复发给用户，不再过一遍模型。
const returnNode = (from, name) => ({
  id: END, type: '2', data: { nodeMeta: meta('结束'), inputs: { terminatePlan: 'returnVariables', inputParameters: [{ name, input: ref(from, name) }] } },
});
const endNode = (from, name) => ({
  id: END, type: '2',
  data: {
    nodeMeta: meta('结束'),
    inputs: { terminatePlan: 'useAnswerContent', streamingOutput: false, inputParameters: [{ name, input: ref(from, name) }], content: { type: 'string', value: { type: 'literal', content: `{{${name}}}` } } },
  },
});

const IS_TRUE = 11;
const branchNode = (id, title, from, name) => ({
  id, type: '8', data: { nodeMeta: meta(title), inputs: { branches: [{ condition: { logic: 2, conditions: [{ operator: IS_TRUE, left: { input: ref(from, name, 'boolean') } }] } }] } },
});

const IDS = {
  qci_check: Object.fromEntries(FLOWS.qci_check.nodes.map(({ id }, index) => [id, String(200001 + index)])),
  qci_main: {
    history: '300001', signed: '300002', prepare: '300003', route: '300004', check: '300005', draft: '300006', recheck: '300007', reply: '300008',
    has_approval: '300009', save_approval: '300010', has_result: '300011', save_result: '300012',
    has_term: '300019', lookup: '300020', has_pdf: '300013', pdf: '300014', sort: '300015', has_free: '300016', ask: '300017', saved: '300018', share: '300021',
  },
};

const declared = new Map(Object.entries(FLOWS).flatMap(([flow, { nodes }]) => nodes.flatMap(({ id, outputs }) => outputs.map((item) => [`${flow}.${id}.${nameOf(item)}`, variable(item)]))));
const STRINGS = { type: 'list', schema: { type: 'string' } };
const STARTS = { drafts: STRINGS };

// 主工作流的开始节点只有 query 和 file，文件原文和历史记录由“读文件和记录”节点给。
function source(flow, given) {
  if (given.startsWith('=')) return literal(given.slice(1));
  const [node, name] = given.split('.');
  if (name === 'isSuccess') return ref(IDS[flow][node], name, 'boolean');
  if (node === 'share') return ref(IDS[flow].share, name);
  if (node === 'start' && flow === 'qci_main' && name === 'pdf_texts') return ref(IDS.qci_main.pdf, 'texts', 'list', { schema: STRINGS.schema });
  if (node === 'start') return flow === 'qci_main' && name !== 'query' ? ref(IDS.qci_main.prepare, name) : ref(START, name, STARTS[name]?.type, STARTS[name] && { schema: STARTS[name].schema });
  const { type, schema } = declared.get(`${flow}.${node}.${name}`);
  return ref(IDS[flow][node], name, type, schema && { schema });
}
export const inputsOf = (flow, { inputs }) => Object.entries(inputs).map(([name, given]) => ({ name, input: source(flow, given) }));

const chain = (ids) => ids.slice(1).map((id, index) => ({ sourceNodeID: ids[index], targetNodeID: id }));
// 四个一行往下排，像读文章一样。只在一条分支上的节点抬高一点，另一条分支的线从它下面过；带批处理的行留出放循环体的地方。
const COLUMNS = 4;
const place = (nodes, raised = []) => {
  const tops = [];
  for (let row = 0, y = 0; row * COLUMNS < nodes.length; row += 1) {
    tops.push(y);
    y += nodes.slice(row * COLUMNS, (row + 1) * COLUMNS).some((node) => node.blocks) ? 680 : 360;
  }
  return nodes.map((node, index) => {
    const x = (index % COLUMNS) * 440;
    const y = tops[Math.floor(index / COLUMNS)] - (raised.includes(node.id) ? 120 : 0);
    const inside = node.blocks ? { canvasPosition: { x: x + 180, y: y + 330 } } : {};
    return { ...node, meta: { position: { x: x + 180, y }, ...inside }, _temp: { bounds: { x, y, width: 360, height: 130 } } };
  });
};

const integer = (content) => ({ type: 'integer', value: { type: 'literal', content, rawMeta: { type: 2 } } });
// 批处理：对 list 里的每一项跑一遍 inner，把每次的 from 收成一串，叫 output。
function batchNode(id, { title, list, inner, output, from }) {
  return {
    id, type: '28',
    data: {
      nodeMeta: meta(title),
      inputs: { batchSize: integer('12'), concurrentSize: integer('10'), inputParameters: [list] },
      outputs: [{ name: output, input: { type: 'list', schema: { type: 'string' }, value: ref(inner.id, from).value } }],
    },
    blocks: [{ ...inner, meta: { position: { x: 0, y: 100 } }, _temp: { bounds: { x: 0, y: 0, width: 360, height: 130 } } }],
    edges: [
      { sourceNodeID: id, targetNodeID: inner.id, sourcePortID: 'batch-function-inline-output' },
      { sourceNodeID: inner.id, targetNodeID: id, targetPortID: 'batch-function-inline-input' },
    ],
  };
}

// 豆包 2.1 turbo，温度 0.1，深度思考关。编号从画布上复制出来的。
// 出错要返回设定内容，平台就只许输出 JSON，所以让豆包把抽到的字段放进 output 里。
const MODEL = { name: '豆包·2.1·turbo', type: '539644310' };
const float = (content) => ({ type: 'float', value: { type: 'literal', content, rawMeta: { type: 4 } } });
const flag = (content) => ({ type: 'boolean', value: { type: 'literal', content, rawMeta: { type: 3 } } });
const named = (values) => Object.entries(values).map(([name, input]) => ({ name, input }));
const modelNode = (id, title, batch) => ({
  id, type: '3',
  data: {
    nodeMeta: meta(title), version: '3',
    inputs: {
      inputParameters: ['system', 'user'].map((name) => ({ name, input: ref(batch, `jobs.${name}`) })),
      llmParam: named({
        apiMode: integer('0'), modelType: integer(MODEL.type), modleName: literal(MODEL.name), generationDiversity: literal('customize'), temperature: float('0.1'), topP: float('1'), frequencyPenalty: float('0'),
        maxTokens: integer('8192'), spCurrentTime: flag(false), spAntiLeak: flag(false), thinkingType: literal('disabled'), responseFormat: integer('2'),
        parameters: { type: 'object', value: { type: 'object_ref' }, schema: named({ max_completion_tokens: integer('0'), reasoning_effort: literal('minimal') }) },
        systemPrompt: literal('{{system}}'), prompt: literal('{{user}}\n\n把那段 JSON 放进 output 里：{"output": {…}}'),
        enableChatHistory: flag(false), chatHistoryRound: integer('3'), stableSystemPrompt: literal(''), canContinue: flag(false), loopPromptVersion: literal(''), loopPromptName: literal(''), loopPromptId: literal(''),
      }),
      fcParamVar: { knowledgeFCParam: {} }, settingOnError: onError({ output: '' }),
    },
    outputs: [text('output'), ...DONE],
  },
});

const pluginNode = (id, title, batch) => ({
  id, type: '4',
  data: {
    nodeMeta: meta(title),
    inputs: {
      apiParam: Object.entries({ apiID: '7379227817307029513', apiName: 'LinkReaderPlugin', pluginID: '7379227817307013129', pluginName: '链接读取', pluginVersion: '', tips: '', outDocLink: '' }).map(([name, content]) => ({ name, input: literal(content) })),
      inputParameters: [{ name: 'url', input: ref(batch, 'pdfs') }], settingOnError: onError({ pdf_content: '' }),
    },
    outputs: [text('pdf_content')],
  },
});

// 名词由知识库检索节点查。评委用的是自己的账号，所以不能只查个人文档。
const TERMS = '7721122201012994067';
const lookupNode = (id, { title, inputs }) => ({
  id, type: '6',
  data: {
    nodeMeta: meta(title), outputs: [{ type: 'list', name: 'outputList', schema: { type: 'object', schema: [text('output'), text('documentId')] } }],
    inputs: {
      inputParameters: inputs,
      datasetParam: named({
        datasetList: { type: 'list', schema: { type: 'string' }, value: { type: 'literal', content: [TERMS] } }, topK: integer('5'), useRerank: flag(true), useRewrite: flag(false), isPersonalOnly: flag(false),
        datasetType: integer('0'), minScore: float('0.1'), strategy: integer('1'),
      }),
      settingOnError: onError({ outputList: [] }),
    },
  },
});

// 把这次核对存到网页，换回一个打开它的地址。网页没开、报错都用空的顶上，流程照走；最多等 5 秒，不重试。
const EMPTY = { body: '', statusCode: 0, headers: '' };
const shareNode = (id, title, site, page) => ({
  id, type: '45',
  data: {
    nodeMeta: meta(title), inputParameters: [],
    inputs: {
      apiInfo: { method: 'POST', url: `${site}/api/agent/checks` }, headers: [], params: [], auth: { authType: 'BEARER_AUTH', authData: { customData: { addTo: 'header' } }, authOpen: false },
      body: { bodyType: 'RAW_TEXT', bodyData: { rawText: `{{block_output_${page}}}` } },
      setting: { timeout: 5, retryTimes: 0 }, settingOnError: { switch: true, dataOnErr: JSON.stringify(EMPTY) },
    },
    outputs: [text('body'), { type: 'integer', name: 'statusCode' }, text('headers'), DONE[0]],
    settingOnError: { settingOnErrorIsOpen: true, settingOnErrorJSON: JSON.stringify(EMPTY) },
  },
});

export async function canvas(site = SITE) {
  const built = await buildNodes(flowsFor(site));
  const codesOf = (flow) => built.filter((node) => node.owner === flow).map((node) => codeNode(IDS[flow][node.id], { ...node, inputs: inputsOf(flow, node) }));
  const [begin, ...others] = codesOf('qci_check');
  const check = [
    startNode(FLOWS.qci_check.inputs.map((name) => ({ ...(STARTS[name] ?? { type: 'string' }), name, required: false }))), begin, ...others, returnNode(others.at(-1).id, 'outcome'),
  ];
  const id = IDS.qci_main;
  const rowsOf = (from, fields) => ref(from, 'outputList', 'list', { schema: { type: 'object', schema: fields.map(text) } });
  const prepare = codeNode(id.prepare, {
    title: '读文件和记录', about: '下载用户发来的文件，读成文字；把以前的记录转成文字', language: 3, code: readFileSync(new URL('../agent/read_file.py', import.meta.url), 'utf8'),
    inputs: [{ name: 'file', input: ref(START, 'file', 'list', { schema: FILES.schema }) }, { name: 'history', input: rowsOf(id.history, RESULT) }, { name: 'signed', input: rowsOf(id.signed, APPROVAL) }],
    outputs: ['file_text', 'file_error', 'has_pdf', { pdfs: 'text' }, 'pdf_names', 'history', 'signed'], fallback: { file_error: '文件没读出来，请再发一次。', history: '[]', signed: '[]', pdf_names: '[]' },
  });
  const pdf = batchNode(id.pdf, {
    title: '读 PDF', list: { name: 'pdfs', input: ref(id.prepare, 'pdfs', 'list', STRINGS) }, inner: pluginNode('310014', '链接读取', id.pdf), output: 'texts', from: 'pdf_content',
  });
  const ask = batchNode(id.ask, {
    title: '请豆包抽字段', list: { name: 'jobs', input: source('qci_main', 'sort.jobs') }, inner: modelNode('310017', '抽一份的字段', id.ask), output: 'drafts', from: 'output',
  });
  const main = FLOWS.qci_main.nodes;
  const calls = main.filter((node) => node.flow).map((node) => callNode(id[node.id], node.title, inputsOf('qci_main', node), node.outputs));
  const made = new Map([...codesOf('qci_main'), ...calls].map((node) => [node.id, node]));
  const lookup = lookupNode(id.lookup, { title: '查术语', inputs: inputsOf('qci_main', main.find((node) => node.lookup)) });
  const share = site ? [shareNode(id.share, '存到网页', site, `${id.reply}.page`)] : [];
  const either = (from, yes, no) => [{ sourceNodeID: from, sourcePortID: 'true', targetNodeID: yes }, { sourceNodeID: from, sourcePortID: 'false', targetNodeID: no }];
  return {
    qci_check: { nodes: place(check), edges: chain(check.map((node) => node.id)) },
    qci_main: {
      nodes: place([
        startNode([{ ...text('query'), required: true }, { ...FILES, name: 'file', required: false }]), queryNode(id.history, '查最近的核对', TABLES.result), queryNode(id.signed, '查负责人意见', TABLES.approval), prepare, branchNode(id.has_pdf, '有 PDF？', id.prepare, 'has_pdf'), pdf,
        made.get(id.route), branchNode(id.has_term, '问名词？', id.route, 'has_term'), lookup, made.get(id.sort), branchNode(id.has_free, '有自由格式？', id.sort, 'has_free'), ask, ...['check', 'draft', 'recheck', 'reply'].map((name) => made.get(id[name])),
        branchNode(id.has_approval, '有人表态？', id.reply, 'has_approval'), insertNode(id.save_approval, '存负责人意见', TABLES.approval, id.reply, 'approval'),
        branchNode(id.has_result, '有新结果？', id.reply, 'has_result'), insertNode(id.save_result, '存核对记录', TABLES.result, id.reply, 'result'), ...share, made.get(id.saved), endNode(id.saved, 'reply'),
      ], [id.pdf, id.lookup, id.ask, id.save_approval, id.save_result, id.share]),
      edges: [
        ...chain([START, id.history, id.signed, id.prepare, id.has_pdf]), ...either(id.has_pdf, id.pdf, id.route), { sourceNodeID: id.pdf, sourcePortID: 'batch-output', targetNodeID: id.route },
        ...chain([id.route, id.has_term]), ...either(id.has_term, id.lookup, id.sort), ...chain([id.lookup, id.sort, id.has_free]), ...either(id.has_free, id.ask, id.check), { sourceNodeID: id.ask, sourcePortID: 'batch-output', targetNodeID: id.check },
        ...chain([id.check, id.draft, id.recheck, id.reply, id.has_approval]), ...either(id.has_approval, id.save_approval, id.has_result),
        ...chain([id.save_approval, id.has_result]), ...either(id.has_result, id.save_result, id.saved), ...chain([id.save_result, ...share.map((node) => node.id), id.saved, END]),
      ],
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, json] of Object.entries(await canvas())) {
    const { y, height } = json.nodes.at(-1)._temp.bounds;
    const source = { workflowId: name === 'qci_check' ? CHECK.id : MAIN, flowMode: 0, spaceId: SPACE, isDouyin: false, host: 'lite.trae.cn' };
    writeFileSync(join(process.argv[2], `${name}.json`), JSON.stringify({ type: 'coze-workflow-clipboard-data', source, json, bounds: { x: 0, y: 0, width: COLUMNS * 440, height: y + height } }));
  }
}
