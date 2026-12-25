import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDoubao, pickModel } from '../src/server/llm/client.js';
import { readModelJson } from '../src/core/extracting.js';

function fakeSdk({ apiKey = 'test-token', models = ['doubao-seed-2-0-lite-260215', 'doubao-seed-2-1-turbo-261101'], delay = 0, calls = [] } = {}) {
  return {
    Config: class {
      apiKey = apiKey;

      validate() {
        if (!apiKey) throw new Error('API key is required');
      }
    },
    HeaderUtils: { extractForwardHeaders: (headers) => ({ 'x-tt-logid': headers['x-tt-logid'] }) },
    LLMClient: class {
      constructor(config, headers) {
        this.headers = headers;
      }

      async* stream(messages, options) {
        calls.push({ messages, options, headers: this.headers });
        for (const content of ['上限', '', '写错了']) {
          await new Promise((resolve) => { setTimeout(resolve, delay); });
          yield { content };
        }
      }
    },
    listModels: async () => {
      if (!models) throw new Error('连不上');
      return models.map((model_id) => ({ model_id }));
    },
  };
}

const ask = [{ role: 'user', content: '哪里错了' }];
const doubao = (options, env = {}) => createDoubao({ loadSdk: async () => fakeSdk(options), env });

test('优先用 2.1 turbo，其次 2.0 lite，再次任意豆包', () => {
  const pick = (...ids) => pickModel(ids.map((model_id) => ({ model_id })));
  assert.equal(pick('doubao-seed-2-0-lite-260215', 'doubao-seed-2-1-turbo-261101'), 'doubao-seed-2-1-turbo-261101');
  assert.equal(pick('doubao-seed-1-8-251228', 'doubao-seed-2-0-lite-260215'), 'doubao-seed-2-0-lite-260215');
  assert.equal(pick('other', 'doubao-seed-1-8-251228'), 'doubao-seed-1-8-251228');
  assert.equal(pick('other'), null);
});

test('关掉思考，透传请求头，把分段拼起来', async () => {
  const calls = [];
  const text = await doubao({ calls }).complete(ask, { headers: { 'x-tt-logid': 'L1', cookie: 'qci_sid=1' }, temperature: 0.1 });
  assert.equal(text, '上限写错了');
  assert.deepEqual(calls[0].options, { model: 'doubao-seed-2-1-turbo-261101', thinking: 'disabled', caching: 'disabled', temperature: 0.1 });
  assert.deepEqual(calls[0].headers, { 'x-tt-logid': 'L1' });
});

test('取不到模型列表时用默认模型，环境变量能指定模型', async () => {
  assert.deepEqual(await doubao({ models: null }).status(), { llm: true, model: 'doubao-seed-2-0-lite-260215' });
  assert.equal((await doubao({}, { QCI_MODEL: 'doubao-x' }).status()).model, 'doubao-x');
});

test('超时、没有令牌、没装 SDK 都报错，不卡住', async () => {
  await assert.rejects(doubao({ delay: 50 }).complete(ask, { timeout: 20 }), /没有按时回复/);
  await assert.rejects(doubao({ apiKey: '' }).complete(ask), /API key/);
  assert.deepEqual(await doubao({ apiKey: '' }).status(), { llm: false, model: null });
  const missing = createDoubao({ loadSdk: async () => { throw new Error('找不到模块'); }, env: {} });
  await assert.rejects(missing.complete(ask), /没装上/);
  assert.deepEqual(await missing.status(), { llm: false, model: null });
});

test('模型返回的 JSON：去掉代码框，行号转数字，不合规的值丢掉', () => {
  const record = readModelJson('好的\n```json\n{"document_id":"SOP-1","process_steps":["W1",{}],"rows":{"document_id":"1","revision":"第3行"},"items":[{"target":0,"row":"8"},"x"],"references":null}\n```');
  assert.deepEqual(record, {
    document_id: 'SOP-1', process_steps: ['W1', ''], rows: { document_id: 1, revision: null }, items: [{ target: 0, row: 8 }], references: [],
  });
  assert.throws(() => readModelJson('我看不懂这份文件'), /没有返回 JSON/);
});

test('编号和名称连着抄时只留编号，单独的名称不动', () => {
  const { items, process_steps: steps } = readModelJson(JSON.stringify({
    process_steps: ['OP30 卡钳螺栓拧紧', 'WELD-10', '焊后自检'],
    items: [{ process_step_id: 'WELD-10 后桥螺母座焊接', characteristic_id: 'CTQ-NUT-SEAT-SPATTER，螺母座面焊渣' }, { process_step_id: 'OP20', characteristic_id: '扭矩' }],
  }));
  assert.deepEqual(steps, ['OP30', 'WELD-10', '焊后自检']);
  assert.deepEqual(items.map((item) => [item.process_step_id, item.characteristic_id]), [['WELD-10', 'CTQ-NUT-SEAT-SPATTER'], ['OP20', '扭矩']]);
});
