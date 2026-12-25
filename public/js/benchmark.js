import { RULES, STATUS_LABELS } from '/core/constants.js';
import { spaced } from '/core/normalize.js';
import { api } from './api.js';
import { button, clock, h, prose } from './dom.js';

const RULE_IDS = Object.keys(RULES);
const REVEAL_STEP = 45;

function detail(group) {
  const failed = group.rules.filter((item) => item.status !== 'PASS');
  return [h('h2', {}, spaced(`${group.id} ${group.description}`)), failed.length
    ? h('ul', {}, failed.map((item) => h('li', {}, h('b', {}, `${item.rule} ${STATUS_LABELS[item.status]}`), ' ', prose(item.summary))))
    : h('p', {}, '7 条都对得上')];
}

const shown = (value) => {
  if (value === null || value === '') return '空';
  return value === true ? '是' : value === false ? '否' : [value].flat().join('、');
};

function readingTable({ model, at, total, right, cases }) {
  return h('section', { className: 'reading-score' }, h('h2', {}, '豆包读文件'),
    h('p', { className: 'score' }, h('strong', {}, `${cases.length} 份写法不同的文件，${total} 个字段，对 ${right} 个`), ` ${model}，${clock(at, true)} 跑的`),
    h('table', {}, h('thead', {}, h('tr', {}, ['文件', '字段', '读错的'].map((name) => h('th', { scope: 'col' }, name)))),
      h('tbody', {}, cases.map(({ name, fields }) => {
        const wrong = fields.filter((field) => !field.right);
        return h('tr', {}, h('td', {}, name), h('td', {}, `${fields.length - wrong.length} / ${fields.length}`),
          h('td', { className: wrong.length ? 'error' : null }, wrong.map((field) => spaced(`${field.label}应为${shown(field.expected)}，读成${shown(field.got)}${field.flagged ? '，已标出' : ''}`)).join('；')));
      }))));
}

export async function renderBenchmark(view) {
  const score = h('p', { className: 'score', 'aria-live': 'polite' });
  const grid = h('div', { className: 'bench-scroll' });
  const picked = h('section', { className: 'picked' });
  const again = button('再跑一遍', () => run(true), { className: 'button main' });
  view.replaceChildren(h('div', { className: 'opening' }, h('h1', {}, '30 组评测'), again), score, grid, picked);

  const say = (total, right, ms = null) => score.replaceChildren(h('strong', {}, `${total} 个结果，对 ${right} 个`), ms === null ? '' : ` 用时 ${ms} 毫秒`);

  // 从第 1 组到第 30 组一列一列盖上新结果，看得出每组都重跑了。
  async function reveal({ groups, total, right, ms }) {
    const columns = groups.map((group, index) => [...grid.querySelectorAll(`.states tbody td:nth-child(${index + 2})`)]);
    for (const cell of columns.flat()) cell.classList.add('blank');
    score.setAttribute('aria-live', 'off');
    let [done, good] = [0, 0];
    for (const [index, cells] of columns.entries()) {
      done += cells.length;
      good += groups[index].rules.filter((item) => item.status === item.expected).length;
      say(done, good);
      for (const cell of cells) cell.classList.remove('blank');
      await new Promise((resolve) => { setTimeout(resolve, REVEAL_STEP); });
    }
    score.setAttribute('aria-live', 'polite');
    say(total, right, ms);
  }

  function paint({ groups, total, right, ms }) {
    say(total, right, ms);
    const choose = (group, cell) => {
      for (const item of grid.querySelectorAll('[aria-pressed="true"]')) item.setAttribute('aria-pressed', 'false');
      cell.setAttribute('aria-pressed', 'true');
      picked.replaceChildren(...detail(group));
    };
    const heads = groups.map((group) => {
      const cell = button(group.id.slice(1), () => choose(group, cell), { className: 'pick-group', 'aria-pressed': 'false', 'aria-label': `${group.id} ${group.description}` });
      return cell;
    });
    grid.replaceChildren(h('table', { className: 'states' },
      h('thead', {}, h('tr', {}, h('td'), heads.map((cell) => h('th', { scope: 'col' }, cell)))),
      h('tbody', {}, RULE_IDS.map((rule, index) => h('tr', {}, h('th', { scope: 'row' }, `${rule} ${RULES[rule].name}`), groups.map((group) => {
        const { status, expected } = group.rules[index];
        return h('td', { onclick: () => choose(group, heads[groups.indexOf(group)]), data: { status }, className: status === expected ? null : 'wrong', title: `${group.id} ${STATUS_LABELS[status]}` },
          h('span', { className: 'sr-only' }, STATUS_LABELS[status]));
      }))))));
    const legend = Object.entries(STATUS_LABELS).map(([status, label]) => h('span', { data: { status } }, label));
    grid.append(h('p', { className: 'legend' }, legend));
    choose(groups[0], heads[0]);
  }

  async function run(rerun = false) {
    again.disabled = true;
    try {
      const result = await api.bench();
      paint(result);
      if (rerun && !matchMedia('(prefers-reduced-motion: reduce)').matches) await reveal(result);
    } finally {
      again.disabled = false;
    }
  }
  await run();
  const reading = await api.reading();
  if (reading && view.contains(picked)) view.append(readingTable(reading));
}
