import { DOC_LABELS, GATE_LABELS, RISK_LABELS, STATUS_LABELS } from '/core/constants.js';
import { awaitsRecord } from '/core/breaks.js';
import { describeCheck } from '/core/describe.js';
import { setPath } from '/core/fields.js';
import { buildMatrix } from '/core/matrix.js';
import { spaced } from '/core/normalize.js';
import { RECHECK, recordNote } from '/core/recheck.js';
import { api } from './api.js';
import { createBench } from './bench.js';
import { button, clearError, h, prose, writer } from './dom.js';
import { closeDrawer, drawerKind } from './drawer.js';
import { createPlan } from './plan.js';
import { showSource } from './source.js';
import { showSteps } from './steps.js';
import { countFailed, createTrial } from './trial.js';

let session = null;

const reports = (id) => h('details', { className: 'menu' }, h('summary', { className: 'button' }, '报告和表格'), h('ul', {},
  h('li', {}, h('a', { href: api.reportUrl(id, 'html'), target: '_blank' }, '打开报告')),
  h('li', {}, h('a', { href: api.reportUrl(id, 'csv') }, '导出表格'))));

function closeMenu({ type, key, target }) {
  const menu = document.querySelector('.menu[open]');
  if (menu && (type === 'keydown' ? key === 'Escape' : !menu.contains(target) || target.closest('a'))) menu.open = false;
}
addEventListener('click', closeMenu);
addEventListener('keydown', closeMenu);

function createVerdict(check, explanation, { tools, openLine }) {
  const headline = h('h1', { tabIndex: -1 });
  const count = h('p');
  const text = h('p', { className: 'explain', 'aria-live': 'polite' });
  const cautions = h('ul', { className: 'cautions' });
  const { change } = check;
  const facts = [
    [change.id ?? '没有变更编号', change.revision ? `第 ${change.revision} 版` : ''],
    ['风险', RISK_LABELS[change.risk] ?? '没写'], ['批准', change.approvedAt ?? '没写'],
  ];
  const element = h('section', { className: 'verdict' },
    h('div', { className: 'tag' }, headline, count),
    h('div', { className: 'summary' }, h('p', { className: 'case-title' }, check.title),
      h('p', { className: 'facts' }, facts.map(([name, value]) => h('span', {}, `${name} `, h('strong', {}, value)))), cautions, text),
    h('div', { className: 'tools' }, tools));

  function paint(shown, trial = false) {
    element.dataset.gate = shown.gate;
    element.toggleAttribute('data-trial', trial);
    const waits = awaitsRecord(shown);
    headline.textContent = waits ? '先不放行' : GATE_LABELS[shown.gate];
    // 不影响放行、但要去办的事，和没过的规则分开写。
    const notes = [...(waits ? [{ text: recordNote(shown.repair.changes) }] : []), ...(shown.cautions ?? [])];
    cautions.replaceChildren(...notes.map(({ docType, line, text: said }) => h('li', {}, prose(said), ' ',
      line ? button(spaced(`${DOC_LABELS[docType]}第 ${line} 行`), () => openLine(docType, line), { className: 'plain' }) : '')));
    count.textContent = [trial && '按你改的', waits ? RECHECK : countFailed(shown)].filter(Boolean).join('，');
  }

  let written = explanation;
  function say(value, by) {
    text.replaceChildren(...prose(value), by ? writer(by) : '');
  }

  async function explain(shown, trial) {
    if (trial) say(describeCheck(shown), 'code');
    else if (awaitsRecord(shown)) say('');
    else if (shown.gate === 'CLEAR') say(shown.rules.filter((item) => item.summary.includes('豁免')).map((item) => item.summary).join(''));
    else if (written) say(written.text, written.by);
    else {
      try {
        const { text: full, by, ms } = await api.explain(check.id, (value) => say(value));
        written = { text: full, by, ms };
      } catch {
        written = { text: describeCheck(check), by: 'code', ms: null };
      }
      if (!element.hasAttribute('data-trial')) say(written.text, written.by);
    }
  }
  return { element, paint, explain, focus: () => headline.focus({ preventScroll: true }), written: () => written };
}

function createRules(onPick) {
  const list = h('ul', { className: 'rules' });
  let picked = null;

  function pick(rule) {
    picked = picked === rule ? null : rule;
    for (const item of list.querySelectorAll('.rule')) item.setAttribute('aria-pressed', String(item.dataset.rule === picked));
    onPick(picked);
  }

  function paint(rules) {
    list.replaceChildren(...rules.map((item) => h('li', {}, h('button', {
      type: 'button', className: 'rule', 'aria-pressed': String(item.rule === picked), data: { status: item.status, rule: item.rule }, onclick: () => pick(item.rule),
    }, h('span', {}, item.rule), h('b', {}, item.name), h('span', { className: 'state' }, STATUS_LABELS[item.status]),
    h('span', { className: 'why' }, prose(item.summary))))));
  }
  return { element: h('section', {}, h('h2', {}, '7 条规则'), list), paint, pick: (rule) => { if (picked !== rule) pick(rule); } };
}

// 把方案改过的几处放回原值再对一遍，就知道原来断的是哪几行。
function brokenBefore({ repair }, caseData) {
  if (!repair) return [];
  const before = structuredClone(caseData);
  for (const { docType, path, from } of repair.changes) setPath(before.documents.find((doc) => doc.document_type === docType), path, from);
  return buildMatrix(before).rows.filter((row) => row.status === 'bad').map((row) => row.key);
}

export function renderCheck(view, record, { onReplace, onOpen }) {
  const { check, sources, case: caseData, explanation, nextId = null } = record;
  const replace = check.stage === 'upload' || (check.stage === 'after' && check.gate === 'BLOCK') ? onReplace : null;
  const trial = createTrial({ check, caseData, onChange: show, onExit: () => setTrying(false), onLeave: () => plan.reveal() });
  const bench = createBench(check, {
    caseOf: trial.caseOf,
    mended: brokenBefore(check, caseData),
    onEdit: (...args) => {
      clearError();
      trial.edit(...args);
    },
    onCell: (row, type) => showSource({ check, sources, type, row, onReplace: replace }),
    onDocument: (type) => showSource({ check, sources, type, onReplace: replace }),
  });
  const rules = createRules(bench.focusRule);
  const tryButton = button('换你出题', () => (tryButton.getAttribute('aria-pressed') === 'true' ? trial.stop() : ask()), { 'aria-pressed': 'false' });
  const top = createVerdict(check, explanation, { openLine, tools: [
    tryButton, button('运行记录', () => showSteps(check, top.written())), reports(check.id),
  ] });

  function show(trialCheck) {
    const shown = trialCheck ?? check;
    top.paint(shown, Boolean(trialCheck));
    top.explain(shown, Boolean(trialCheck));
    rules.paint(shown.rules);
    bench.update(shown, Boolean(trialCheck));
  }

  function setTrying(on) {
    tryButton.setAttribute('aria-pressed', String(on));
    plan.element.hidden = on;
    plan.dock.hidden = on;
    if (on) {
      closeDrawer();
      trial.start();
    }
    bench.setEditing(on);
    if (!on) show(null);
  }

  function ask() {
    setTrying(true);
    bench.editFirst();
  }

  function openLine(type, line) {
    const row = check.matrix.rows.find((item) => item.cells[type].line === line && item.cells[type].state === 'bad')
      ?? check.matrix.rows.find((item) => item.cells[type].line === line);
    showSource({ check, sources, type, row, line, onReplace: replace });
  }

  async function showRepair(next) {
    if (drawerKind() === 'source') closeDrawer();
    const { top: offset } = bench.element.getBoundingClientRect();
    if (offset < 0 || offset > innerHeight / 2) bench.element.scrollIntoView({ behavior: 'smooth' });
    await bench.mend(next.check);
    onOpen(next);
    scrollTo({ top: 0, behavior: 'smooth' });
  }

  const plan = createPlan({ check, sources, caseData, nextId, openLine, onReplace: replace, onRepaired: showRepair, onOpen });
  session = { openLine, pickRule: rules.pick, trialEdits: trial.edits, ask };
  top.paint(check);
  rules.paint(check.rules);
  view.replaceChildren(top.element, h('div', { className: 'layout' }, bench.element, h('div', { className: 'rail' }, rules.element, plan.element)), trial.element, plan.dock);
  bench.showFirstBreak();
  top.explain(check, false);
  top.focus();
}

export const currentSession = () => session;
export function endSession() {
  session = null;
}
