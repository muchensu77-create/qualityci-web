async function request(path, body) {
  let response;
  try {
    response = await fetch(path, body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error('连不上服务器，请检查网络后再试。');
  }
  if (response.ok) return response;
  const detail = await response.json().catch(() => null);
  throw new Error(detail?.error?.message ?? `服务器返回 ${response.status}，请再试一次。`);
}

const json = async (path, body) => (await request(path, body)).json();

function readBlock(block) {
  const lines = block.split('\n');
  const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
  const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
  return event && data ? { event, data: JSON.parse(data) } : null;
}

async function* events(path, body) {
  const response = await request(path, body);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop();
    for (const block of blocks) {
      const message = readBlock(block);
      if (message?.event === 'error') throw new Error(message.data.message);
      if (message) yield message;
    }
  }
}

async function readText(stream, onText) {
  let text = '';
  for await (const { event, data } of stream) {
    if (event === 'delta' || event === 'replace') {
      text = event === 'replace' ? data.text : text + data.text;
      onText(text);
    } else if (event === 'done') return { text, ...data };
  }
  return { text };
}

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => reject(new Error(`${file.name} 读不出来，请重新选择。`));
    reader.readAsDataURL(file);
  });
}

export const api = {
  loadDemo: (caseId) => json('/api/checks/demo', { caseId }),
  bench: () => json('/api/bench'),
  reading: async () => (await json('/api/bench/reading')).result,
  listChecks: async () => (await json('/api/checks')).items,
  getDraft: (id) => json(`/api/drafts/${encodeURIComponent(id)}`),
  openShared: (id) => json(`/api/shared/${encodeURIComponent(id)}`, {}),
  getCheck: (id) => json(`/api/checks/${encodeURIComponent(id)}`),
  submitCase: (draftId, caseData) => json('/api/checks', { draftId, case: caseData }),
  confirm: (id, planId, role, decision, reason) => json(`/api/checks/${id}/confirm`, { planId, role, decision, reason }),
  plan: (id, answers, revisions) => json(`/api/checks/${id}/plan`, { answers, revisions }),
  explain: (id, onText) => readText(events(`/api/checks/${id}/explain`), onText),
  messages: async (checkId) => (await json(`/api/chat${checkId ? `?checkId=${checkId}` : ''}`)).messages,
  ask: (checkId, content, trial, onText) => readText(events('/api/chat', { checkId, trial, messages: [{ role: 'user', content }] }), onText),
  filesUrl: (id) => `/api/checks/${id}/files.xlsx`,
  fileUrl: (id, type) => `/api/checks/${id}/files/${type}`,
  noticeUrl: (id) => `/api/checks/${id}/notice`,
  reportUrl: (id, format) => `/api/checks/${id}/report?format=${format}`,

  async extract(files, { type = null, base = {}, onProgress }) {
    const payload = await Promise.all(files.map(async (file) => ({ name: file.name, type, base64: await toBase64(file) })));
    for await (const { event, data } of events('/api/extract', { files: payload, ...base })) {
      if (event === 'progress') onProgress(data);
      if (event === 'result') return data;
    }
    throw new Error('文件没读完，请再传一次。');
  },
};
