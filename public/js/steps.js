import { STEP_BY } from '/core/constants.js';
import { clock, h } from './dom.js';
import { openDrawer } from './drawer.js';

function duration(ms) {
  if (ms === null || ms === undefined) return '';
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} 毫秒`;
}

export function showSteps(check, explanation) {
  const steps = [...(check.steps ?? [])];
  if (explanation) steps.push({ name: '写说明', by: explanation.by, ms: explanation.ms, result: explanation.by === 'doubao' ? '照 7 条结果写成一段话' : '豆包没回答，用规则的说明拼成' });
  const rows = steps.map(({ name, by, ms, at, result }) => h('tr', { data: { by } },
    h('td', {}, name, h('small', {}, result)), h('td', {}, STEP_BY[by]), h('td', {}, at ? clock(at) : duration(ms))));
  openDrawer('steps', '运行记录', clock(check.createdAt, true), h('div', { className: 'drawer-body' }, h('table', { className: 'steps' },
    h('thead', {}, h('tr', {}, ['步骤', '谁做的', '用时'].map((name) => h('th', { scope: 'col' }, name)))), h('tbody', {}, rows))));
}
