const PREFERRED = [/seed-2[-.]1-turbo/, /seed-2[-.]0-lite/, /doubao/];
const FALLBACK_MODEL = 'doubao-seed-2-0-lite-260215';
const LIST_TIMEOUT = 5000;
const MAX_PROMPT = 60000;

function withTimeout(promise, ms, message) {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer));
}

export function pickModel(models) {
  const ids = models.map((item) => item.model_id).filter(Boolean);
  for (const pattern of PREFERRED) {
    const match = ids.find((id) => pattern.test(id));
    if (match) return match;
  }
  return null;
}

export function createDoubao({ loadSdk = () => import('coze-coding-dev-sdk'), env = process.env } = {}) {
  let sdkPromise;
  let modelPromise;

  const sdk = () => (sdkPromise ??= loadSdk().catch(() => null));

  async function findModel({ listModels }) {
    try {
      return pickModel(await withTimeout(listModels(), LIST_TIMEOUT, '取模型列表超时')) ?? FALLBACK_MODEL;
    } catch {
      modelPromise = null;
      return FALLBACK_MODEL;
    }
  }

  const model = async (loaded) => env.QCI_MODEL || (modelPromise ??= findModel(loaded));

  async function* stream(messages, { headers = {}, temperature = 0.3, timeout = 60000, signal } = {}) {
    if (messages.reduce((sum, item) => sum + item.content.length, 0) > MAX_PROMPT) throw new Error('内容太长，没发给豆包');
    const loaded = await sdk();
    if (!loaded) throw new Error('豆包 SDK 没装上');
    const { Config, HeaderUtils, LLMClient } = loaded;
    const config = new Config({ timeout });
    config.validate();
    const client = new LLMClient(config, HeaderUtils.extractForwardHeaders(headers));
    const options = { model: await model(loaded), thinking: 'disabled', caching: 'disabled', temperature };
    const chunks = client.stream(messages, options)[Symbol.asyncIterator]();
    const deadline = Date.now() + timeout;
    try {
      while (true) {
        signal?.throwIfAborted();
        const { done, value } = await withTimeout(chunks.next(), Math.max(deadline - Date.now(), 1), '豆包没有按时回复');
        if (done) return;
        const text = value.content?.toString() ?? '';
        if (text) yield text;
      }
    } finally {
      chunks.return?.().catch(() => {});
    }
  }

  async function complete(messages, options) {
    let text = '';
    for await (const part of stream(messages, options)) text += part;
    return text;
  }

  async function status() {
    const loaded = await sdk();
    if (!loaded || !new loaded.Config().apiKey) return { llm: false, model: null };
    return { llm: true, model: await model(loaded) };
  }

  return { stream, complete, status };
}
