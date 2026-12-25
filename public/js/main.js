import { api } from './api.js';
import { renderBenchmark } from './benchmark.js';
import { currentSession, endSession, renderCheck } from './check.js';
import { showChat } from './chat.js';
import { clearError, showError } from './dom.js';
import { closeDrawer, drawerKind } from './drawer.js';
import { showHistory } from './history.js';
import { renderReading, renderReview, renderStart } from './upload.js';

const DRAFT = 'draft-';
const UPLOAD = 'upload';
// 从别处点进来的链接：直接打开演示案例，或打开智能体存过来的那次核对。
const LINKS = {
  'demo-': (caseId) => api.loadDemo(caseId),
  'share-': (id) => api.openShared(id),
};
const view = document.getElementById('view');
const fileInput = document.getElementById('file-input');
const dropmark = document.getElementById('dropmark');

let intro = null;
let currentId = null;
let wanted = { type: null, base: {} };
// 每换一次页面加一，读文件途中切走了，读完的结果就不再盖上来。
let visit = 0;

const guard = (action) => async (...args) => {
  clearError();
  try {
    await action(...args);
  } catch (error) {
    showError(error);
  }
};

function enter(page, address = '') {
  visit += 1;
  if (page !== 'intro') {
    intro?.close();
    document.getElementById('intro')?.setAttribute('hidden', '');
  }
  document.body.dataset.page = page;
  if (location.hash.slice(1) !== address) history.pushState(null, '', address ? `#${address}` : location.pathname);
  if (page !== 'check') {
    currentId = null;
    endSession();
  }
}

// 首屏的查案，只在地址里没有 # 时出现。脚本在这时才下载，下不来就直接去上传页。
async function showIntro() {
  enter('intro');
  clearError();
  closeDrawer();
  view.replaceChildren();
  const started = visit;
  if (!document.getElementById('intro')) document.body.prepend(document.getElementById('intro-template').content.cloneNode(true));
  document.getElementById('intro').hidden = false;
  try {
    intro ??= await import('./intro/main.js');
  } catch {
    if (visit === started) showStart();
    return;
  }
  if (visit === started) intro.open({ onUpload: showStart, onAsk: askFromIntro });
}

function showStart() {
  enter('start', UPLOAD);
  closeDrawer();
  renderStart(view, { onDemo: loadDemo, onPick: pick });
}

function showRecord(record) {
  currentId = record.check.id;
  enter('check', currentId);
  if (['source', 'chat', 'steps'].includes(drawerKind())) closeDrawer();
  renderCheck(view, record, { onOpen: open, onReplace: (type) => pick(type, { baseId: record.check.id }) });
}

function showDraft(draft, files = []) {
  enter('upload', `${DRAFT}${draft.draftId}`);
  closeDrawer();
  renderReview(view, draft, {
    onPick: () => pick(null),
    onAdd: (type, caseData) => pick(type, { draftId: draft.draftId, case: caseData }),
    onAssign: (assign, caseData) => {
      wanted = { type: null, base: { draftId: draft.draftId, case: caseData, assign } };
      readFiles(files);
    },
    onSubmit: guard(async (caseData) => showRecord(await api.submitCase(draft.draftId, caseData))),
  });
}

async function load(request) {
  const started = visit;
  const result = await request;
  return visit === started ? result : null;
}

const open = guard(async (target) => {
  const record = typeof target === 'string' ? await load(api.getCheck(target)) : target;
  if (record) showRecord(record);
});

const loadDemo = guard(async (caseId, { ask = false } = {}) => {
  const record = await load(api.loadDemo(caseId));
  if (!record) return;
  closeDrawer();
  showRecord(record);
  scrollTo(0, 0);
  if (ask) currentSession().ask();
});

// 案例没载进来就去上传页，报错写在那里；首屏盖着整页，写在下面看不见。
async function askFromIntro() {
  const started = visit;
  await loadDemo('M001', { ask: true });
  if (visit === started) showStart();
}

function pick(type, base = {}) {
  wanted = { type, base };
  fileInput.multiple = !type;
  fileInput.value = '';
  fileInput.click();
}

const readFiles = guard(async (files) => {
  if (!files.length) return;
  if (document.body.dataset.page === 'intro') showStart();
  const { base } = wanted;
  const type = files.length === 1 ? wanted.type : null;
  const before = { page: document.body.dataset.page, nodes: [...view.childNodes] };
  closeDrawer();
  visit += 1;
  const started = visit;
  document.body.dataset.page = 'upload';
  const progress = renderReading(view, files);
  try {
    const draft = await api.extract(files, { type, base, onProgress: progress });
    if (visit === started) showDraft(draft, files);
  } catch (error) {
    if (visit !== started) return;
    document.body.dataset.page = before.page;
    view.replaceChildren(...before.nodes);
    throw error;
  }
});

async function route() {
  const address = location.hash.slice(1);
  if (!address) showIntro();
  else if (address === UPLOAD) showStart();
  else if (address === 'bench') {
    enter('bench', address);
    closeDrawer();
    await guard(renderBenchmark)(view);
  } else if (address !== currentId) {
    const started = visit;
    const link = Object.keys(LINKS).find((prefix) => address.startsWith(prefix));
    await guard(async () => {
      if (link) {
        // 这条地址只用一次，返回键不会再把人带回来重新建一条。
        history.replaceState(null, '', location.pathname);
        await open(await load(LINKS[link](address.slice(link.length))));
      } else if (!address.startsWith(DRAFT)) await open(address);
      else {
        const draft = await load(api.getDraft(address.slice(DRAFT.length)));
        if (draft) showDraft(draft);
      }
    })();
    if (visit === started) showStart();
  }
}

for (const item of document.querySelectorAll('[data-case]')) item.addEventListener('click', () => loadDemo(item.dataset.case));
document.getElementById('open-upload').addEventListener('click', () => pick(null));
document.getElementById('open-history').addEventListener('click', guard(() => showHistory({ onOpen: open, onDemo: () => loadDemo('M001') })));
document.getElementById('open-chat').addEventListener('click', guard(() => showChat(currentId)));
fileInput.addEventListener('change', () => readFiles([...fileInput.files]));
addEventListener('popstate', route);

addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  dropmark.hidden = false;
});
addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) dropmark.hidden = true;
});
addEventListener('drop', (event) => {
  event.preventDefault();
  dropmark.hidden = true;
  wanted = { type: null, base: {} };
  readFiles([...event.dataTransfer.files]);
});

route();
