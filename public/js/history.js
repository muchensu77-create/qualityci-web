import { GATE_LABELS, STAGE_LABELS } from '/core/constants.js';
import { api } from './api.js';
import { button, clock, h } from './dom.js';
import { closeDrawer, openDrawer } from './drawer.js';

export async function showHistory({ onOpen, onDemo }) {
  const items = await api.listChecks();
  const open = (id) => {
    closeDrawer();
    onOpen(id);
  };
  const list = h('ul', { className: 'records' }, items.map((item) => h('li', {}, h('button', { type: 'button', onclick: () => open(item.id) },
    h('b', {}, item.title), h('span', { className: 'gate', data: { gate: item.gate } }, GATE_LABELS[item.gate]),
    h('small', {}, `${item.caseId} ${STAGE_LABELS[item.stage]}`), h('small', {}, clock(item.createdAt, true))))));
  const empty = h('div', {}, h('p', { style: 'margin-bottom:12px' }, '还没有核对记录。'), button('看焊渣案例', () => onDemo()));
  openDrawer('history', '核对记录', null, h('div', { className: 'drawer-body' }, items.length ? list : empty));
}
