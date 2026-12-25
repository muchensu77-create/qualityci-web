import { DOC_TYPES } from '../core/constants.js';
import { lineOf } from '../core/normalize.js';
import { buildPartial } from '../core/parse.js';

const MOST = 500;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const records = (value) => (Array.isArray(value) ? value.filter(isRecord).slice(0, MOST) : []);
const own = (value) => (isRecord(value) ? value : {});
// 写了但读不懂的值另放在 unread 里，拆开时放回原处。
const plain = (value) => ({ ...own(value), ...own(own(value).unread) });
const rowsOf = (loc) => Object.fromEntries(Object.entries(own(loc)).filter(([key]) => /^[a-z]+(?:_[a-z]+)*$/.test(key)).map(([key, place]) => [key, lineOf(place)]));

// 规格是从“42±3 N·m”这样的原话算出来的，交回原话重算。
const specOf = (spec) => (own(spec).written ? { unit: spec.unit, spec_text: spec.written } : plain(spec));

function recordOf(type, partial) {
  if (type === 'CHANGE') {
    const event = plain(partial.event);
    const noted = (list) => records(list).map((item) => ({ ...item, row: lineOf(item.src) }));
    return {
      ...event, rows: rowsOf(event.loc), validation_evidence: noted(event.validation_evidence), approvals: noted(event.approvals), waivers: noted(partial.waivers),
      affected_links: records(event.affected_links).map((link) => ({ ...link, ...plain(link.specification), row: lineOf(link.locator) })),
    };
  }
  const document = plain(partial.document);
  const fields = own(document.fields);
  return {
    ...document, rows: rowsOf(document.loc), process_steps: fields.process_steps,
    items: records(fields.risks ?? fields.characteristics).map((item) => ({ ...plain(item), ...specOf(item.specification), row: lineOf(item.locator) })),
    references: Object.entries(own(fields.references)).slice(0, MOST).filter(([, item]) => isRecord(item)).map(([name, item]) => ({ ...item, document_type: name, row: lineOf(item.locator) })),
  };
}

// 智能体请豆包抽好的字段。接口是公开的，收到的东西不直接用：拆成一项一项的值，再照平时读文件的办法拼起来，类型和形状由那边把关。
export function readParts(text) {
  if (!text) return {};
  const parts = own(JSON.parse(text));
  return Object.fromEntries(DOC_TYPES.filter((type) => isRecord(own(parts[type])[type === 'CHANGE' ? 'event' : 'document'])).map((type) => [type, buildPartial(type, recordOf(type, parts[type]))]));
}
