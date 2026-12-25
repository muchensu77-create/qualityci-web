import { DOC_LABELS } from '/core/constants.js';
import { parseCsv } from '/core/csv.js';
import { placeOf } from '/core/parse.js';
import { button, h } from './dom.js';
import { openDrawer } from './drawer.js';

const COLUMN_KEYS = {
  revision: 'revision', revision_date: 'revision_date', status: 'status', step: 'process_steps', listed: 'process_step_id',
  special: 'special_characteristic', reference: 'revision', evidence: 'result', risk: 'risk_level', approval: 'decision',
};

function columnOf(type, lines, row, line) {
  const kind = row.key.split(':')[0];
  let key = COLUMN_KEYS[kind] ?? kind;
  if (type === 'CHANGE') key = { revision_date: 'approved_at', process_steps: 'affected_process_steps' }[key] ?? key;
  return placeOf(type, lines, line, key)?.column ?? -1;
}

function lineCells(text, column = -1) {
  const cells = parseCsv(text)[0]?.cells ?? [''];
  return h('div', {}, cells.map((cell, index) => h('span', {}, index === column ? h('mark', {}, cell || '空') : cell)));
}

// 同一项在每份文件里写的那一行，上下挨着放，点一份就看它的全文。
function comparedLines({ check, sources, row, type, open }) {
  const places = check.matrix.columns.filter((key) => row.cells[key].line).map((key) => ({ key, cell: row.cells[key], line: row.cells[key].line }));
  const waiver = row.cells[type].waiver;
  if (waiver?.line) places.push({ key: 'CHANGE', cell: { state: 'ok' }, line: waiver.line, label: `豁免 ${waiver.id}` });
  if (places.length < 2) return null;
  const weight = ({ key, label }) => (label ? 1 : key === type ? 0 : 2);
  places.sort((a, b) => weight(a) - weight(b));
  return h('ul', { className: 'compared' }, places.map(({ key, cell, line, label }) => {
    const lines = sources[key]?.lines ?? [];
    return h('li', {}, h('button', { type: 'button', 'aria-pressed': String(key === type && !label), data: { state: cell.state }, onclick: () => open(key, line) },
      h('b', {}, `${DOC_LABELS[key]} 第 ${line} 行${label ? ` ${label}` : ''}`), lineCells(lines[line - 1] ?? '', label ? -1 : columnOf(key, lines, row, line))));
  }));
}

export function showSource(options) {
  const { check, sources, type, row = null, onReplace } = options;
  const cell = row?.cells[type];
  const target = options.line ?? cell?.line ?? null;
  const doc = type === 'CHANGE' ? { doc: check.change.id, rev: check.change.revision } : check.impact.documents.find((item) => item.docType === type);
  const lines = sources[type]?.lines ?? [];
  const list = h('ol', { className: 'source' }, lines.map((text, index) => {
    const hit = index + 1 === target;
    return h('li', { className: hit ? `hit ${cell?.state ?? ''}` : null }, lineCells(text, hit && row ? columnOf(type, lines, row, target) : -1));
  }));
  const compared = row && comparedLines({ check, sources, row, type, open: (key, line) => showSource({ ...options, type: key, line }) });

  openDrawer('source', [DOC_LABELS[type], row?.label].filter(Boolean).join(' '), doc?.doc ? `${doc.doc} ${doc.rev ?? ''} 版` : '没有这份文件',
    compared, h('div', { className: 'drawer-body' }, list, onReplace && h('p', { className: 'buttons' }, button(`换一份${DOC_LABELS[type]}`, () => onReplace(type)))));
  list.querySelector('.hit')?.scrollIntoView({ block: 'center' });
}
