import { awaitsRecord } from '/core/breaks.js';
import { DOC_LABELS, ROLE_LABELS } from '/core/constants.js';
import { spaced } from '/core/normalize.js';
import { draftPlan, remainingAdvice } from '/core/plan.js';
import { fileChanges, RECHECK } from '/core/recheck.js';
import { api } from './api.js';
import { button, clock, h, prose, showError } from './dom.js';

const ROLES = Object.keys(ROLE_LABELS);
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

// 检验记录记的是做过的检验，不能改，只能重新检验后另出一份。
function groupName(type, changes) {
  const version = changes.find((change) => change.docType === type && change.path === 'revision');
  if (type === 'PFMEA' && version) return `风险分析，先重新评一遍再发 ${version.to} 版`;
  if (type !== 'INSPECTION_RECORD') return DOC_LABELS[type];
  return version ? `检验记录，重新检验后新出，原 ${version.from ?? ''} 版留存` : DOC_LABELS[type];
}

const holdNote = (hold) => (hold ? h('p', { className: 'hold' }, '隔离复检 ', h('b', {}, `${hold.from} 至 ${hold.to}`), ' 按旧版做的零件') : '');

function changeTable(changes, before = '现在') {
  const types = [...new Set(changes.map((change) => change.docType))];
  return h('table', { className: 'plan' },
    h('thead', {}, h('tr', {}, ['项目', before, '改成'].map((name) => h('th', { scope: 'col' }, name)))),
    types.map((type) => h('tbody', {}, h('tr', {}, h('th', { colSpan: 3, scope: 'rowgroup' }, groupName(type, changes))),
      changes.filter((change) => change.docType === type).map((change) => h('tr', {},
        h('td', {}, change.label), h('td', { className: 'from' }, String(change.from ?? '空')), h('td', { className: 'to' }, String(change.to)))))));
}

function signer({ role, approval, next, onDecide }) {
  const choice = (label, decision, className, act) => button(label, act, {
    className, disabled: !onDecide, 'aria-pressed': String(approval?.decision === decision), 'aria-label': `${ROLE_LABELS[role]}${label}`,
  });
  const reason = h('input', { type: 'text', required: true, maxLength: 200, value: approval?.reason ?? '', 'aria-label': `${ROLE_LABELS[role]}不同意的理由` });
  const refusal = h('form', { className: 'refusal', hidden: true, onsubmit: (event) => {
    event.preventDefault();
    onDecide(role, 'REJECTED', reason.value);
  } }, h('label', {}, '理由', reason), h('button', { type: 'submit', className: 'button' }, '提交'));
  const refuse = () => {
    refusal.hidden = false;
    reason.focus();
  };
  return h('li', { className: 'signer' },
    h('span', {}, ROLE_LABELS[role], approval && h('small', {}, [clock(approval.at), approval.reason].filter(Boolean).join(' '))),
    choice(approval?.decision === 'APPROVED' ? '已同意' : '同意', 'APPROVED', next ? 'button main' : 'button', () => onDecide(role, 'APPROVED')), choice('不同意', 'REJECTED', 'button refuse', refuse), refusal);
}

function adviceItem(item, openLine) {
  const places = item.where ?? (item.docType ? [item] : []);
  const links = places.map(({ docType, line }) => (line
    ? button(spaced(`${DOC_LABELS[docType]}第 ${line} 行`), () => openLine(docType, line), { className: null })
    : h('b', {}, DOC_LABELS[docType])));
  return h('li', {}, links.flatMap((link) => [link, ' ']), prose(item.action));
}

const adviceList = (items, openLine) => h('ul', { className: 'advice' }, items.map((item) => adviceItem(item, openLine)));

const noticeLink = (check, className) => h('a', { className, href: api.noticeUrl(check.id), target: '_blank' }, '修改通知单');
const filesLink = (check) => h('a', { className: 'button', href: api.filesUrl(check.id) }, awaitsRecord(check) ? '下载改好的 5 份' : '下载 6 份文件');

function repaired(check, onOpen) {
  const { id, changes, hold, edits = [], approvals } = check.repair;
  const unplaced = edits.filter((item) => !item.column && !item.inline);
  const files = (id, list = changes) => [...new Set(list.map((item) => item.docType))].flatMap((type) => [h('a', { href: api.fileUrl(id, type) }, `${DOC_LABELS[type]}.csv`), ' ']);
  return [h('h2', {}, `按 ${id} 改好`), changeTable(changes, '原来'), holdNote(hold),
    h('ul', { className: 'signed' }, approvals.map(({ role, at }) => h('li', {}, `${ROLE_LABELS[role]} 同意`, h('span', {}, clock(at))))),
    unplaced.length ? h('div', { className: 'rest' }, h('h3', {}, '核对前改过、没能写进文件的'), h('ul', { className: 'advice' }, unplaced.map((item) => h('li', {}, spaced(`${DOC_LABELS[item.docType]}${item.label}：${item.to}`))))) : '',
    h('p', { className: 'buttons' }, check.resolution && !awaitsRecord(check) ? [noticeLink(check, 'button'), filesLink(check)] : '', button('看改之前的核对', () => onOpen(check.parentId))),
    h('p', { className: 'downloads' }, ...(fileChanges(changes).length ? ['改过的 ', ...files(check.id, fileChanges(changes))] : []), '原来的 ', files(check.parentId))];
}

export function createPlan({ check, sources, caseData, nextId, openLine, onReplace, onRepaired, onOpen }) {
  const proposal = h('section', { className: 'chit' });
  // 智能体改好以后存过来的核对没带方案，底栏只给下载。
  const fixed = check.stage === 'after' && !check.repair
    ? [h('p', { className: 'waiting' }, '文件改好了'), h('a', { className: 'button main', href: api.filesUrl(check.id) }, '下载 6 份文件')] : [];
  // 签字和下一步要点的按钮固定在窗口底部，不随页面滚走。
  const dock = h('section', { className: 'dock', 'aria-label': '签字' });
  const answers = {};
  const revisions = {};

  function reveal() {
    if (check.resolution) proposal.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  // 重画以后原来的按钮没了，把焦点放到还没表态的负责人上。
  function focusSigner(role) {
    dock.querySelector(`[aria-label="${ROLE_LABELS[role]}同意"]`)?.focus({ preventScroll: true });
  }

  async function decide(role, decision, reason) {
    for (const item of [proposal, dock].flatMap((part) => [...part.querySelectorAll('button')])) item.disabled = true;
    try {
      const { check: updated, next } = await api.confirm(check.id, check.resolution.id, role, decision, reason);
      check.approvals = updated.approvals;
      paintProposal(Boolean(next));
      if (next) await onRepaired(next);
      else focusSigner(ROLES.find((item) => !check.approvals.some((done) => done.role === item)) ?? role);
    } catch (error) {
      showError(error);
      paintProposal(false);
      focusSigner(role);
    }
  }

  function paintDock(closed) {
    const { id, changes } = check.resolution;
    const waiting = ROLES.find((role) => !check.approvals.some((item) => item.role === role));
    const refused = check.approvals.filter((item) => item.decision === 'REJECTED').map((item) => ROLE_LABELS[item.role]);
    const stands = refused.length ? `${refused.join('、')}不同意，方案先不改` : check.approvals.length && waiting ? `还差${ROLE_LABELS[waiting]}` : '';
    const places = [...new Set(changes.map((item) => item.docType))].map((type) => `${DOC_LABELS[type]}改 ${changes.filter((item) => item.docType === type).length} 处`);
    dock.replaceChildren(
      h('button', { type: 'button', className: 'plain', onclick: reveal }, `修改方案 ${id}`, h('span', {}, `，${places.join('、')}`)),
      stands && h('p', { className: 'waiting' }, stands),
      h('ul', { className: 'signers' }, ROLES.map((role) => signer({
        role, approval: check.approvals.find((item) => item.role === role), next: !refused.length && role === waiting, onDecide: closed ? null : decide,
      }))),
      nextId ? button('看改之后的核对', () => onOpen(nextId), { className: 'button main' }) : '',
    );
  }

  function paintProposal(locked) {
    const { id, kind, changes, hold, rest = [] } = check.resolution;
    const closed = locked || nextId;
    paintDock(closed);
    proposal.replaceChildren(h('h2', {}, `修改方案 ${id}`), changeTable(changes), holdNote(hold),
      rest.length ? h('div', { className: 'rest' }, h('h3', {}, '方案改不到的'), adviceList(rest, openLine)) : '',
      kind === 'draft' && !closed ? h('p', { className: 'buttons' }, button('重新选', paintChoices)) : '');
  }

  async function propose(event) {
    event.preventDefault();
    const { open } = draftPlan(caseData, sources, { answers, revisions, today: today() });
    if (open.length) {
      const field = [...proposal.querySelectorAll('.question')].find((item) => item.dataset.key === open[0].key);
      field.classList.add('wrong');
      field.querySelector('input').focus();
      return;
    }
    const submit = event.submitter;
    submit.disabled = true;
    try {
      const { check: updated } = await api.plan(check.id, answers, revisions);
      Object.assign(check, updated);
      paintProposal(false);
      reveal();
    } catch (error) {
      showError(error);
      submit.disabled = false;
    }
  }

  function question({ key, title, options }, repaint) {
    const choose = (event) => {
      answers[key] = event.target.value;
      event.target.closest('.question').classList.remove('wrong');
      repaint();
    };
    if (!options) {
      return h('label', { className: 'question', data: { key } }, h('span', {}, prose(title)), h('input', { type: 'text', value: answers[key] ?? '', oninput: choose }));
    }
    return h('fieldset', { className: 'question', data: { key } }, h('legend', {}, prose(title)), options.map(({ value, text, docs }) => h('label', {},
      h('input', { type: 'radio', name: key, value, checked: answers[key] === value, onchange: choose }), h('b', {}, text), docs.join('、'))));
  }

  function revisionRow({ docType, from, revision, date }) {
    const set = (key) => (event) => { revisions[docType] = { ...revisions[docType], [key]: event.target.value }; };
    return h('tr', {}, h('th', { scope: 'row' }, DOC_LABELS[docType]), h('td', {}, from ?? '空'),
      h('td', {}, h('input', { type: 'text', value: revision, 'aria-label': `${DOC_LABELS[docType]}的新版本`, oninput: set('revision') })),
      h('td', {}, h('input', { type: 'text', value: date, inputMode: 'numeric', 'aria-label': `${DOC_LABELS[docType]}的修订日期`, oninput: set('date') })));
  }

  function paintChoices() {
    const draft = () => draftPlan(caseData, sources, { answers, revisions, today: today() });
    const { questions, revised, changes } = draft();
    const asked = new Set(questions.map((item) => item.key));
    const items = remainingAdvice(caseData, sources, changes).filter((item) => !asked.has(item.key));
    const versions = h('tbody', {}, revised.map(revisionRow));
    const table = h('table', { className: 'versions', hidden: !revised.length },
      h('thead', {}, h('tr', {}, ['换版', '现在', '新版本', '修订日期'].map((name) => h('th', { scope: 'col' }, name)))), versions);
    const submit = h('button', { type: 'submit', className: 'button main', hidden: !revised.length }, '生成修改方案');
    const repaint = () => {
      const next = draft();
      versions.replaceChildren(...next.revised.map(revisionRow));
      table.hidden = !next.revised.length;
      submit.hidden = !next.revised.length;
    };
    dock.replaceChildren(...fixed);
    proposal.replaceChildren(h('h2', {}, '要改的地方'), items.length ? adviceList(items, openLine) : '',
      h('form', { className: 'choices', onsubmit: propose }, questions.map((item) => question(item, repaint)), table,
        h('p', { className: 'buttons' }, submit, onReplace && button('重传改好的文件', () => onReplace(null)))));
  }

  // 只等新的检验记录时，没有别的要改，不再出方案。
  const waits = awaitsRecord(check);
  if (waits) dock.replaceChildren(h('p', { className: 'waiting' }, RECHECK), filesLink(check), noticeLink(check, 'button'), button('上传新的检验记录', () => onReplace('INSPECTION_RECORD'), { className: 'button main' }));
  else if (check.resolution?.changes) paintProposal(false);
  else if (check.resolution) paintChoices();
  else dock.replaceChildren(...fixed);
  const done = check.repair && h('section', { className: 'chit' }, repaired(check, onOpen));
  if (done && !check.resolution) dock.replaceChildren(h('p', { className: 'waiting' }, `按 ${check.repair.id} 改好了`), filesLink(check), noticeLink(check, 'button main'));
  return { element: check.resolution && !waits ? h('div', { className: 'plans' }, proposal, done) : done ?? proposal, dock, reveal };
}
