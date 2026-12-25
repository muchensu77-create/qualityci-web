import { DOC_LABELS, DOC_TYPES } from '../core/constants.js';
import { RECHECK } from '../core/recheck.js';

export const SEND_FILES = '把 6 份文件发来：装进一个 Excel 一份一张表，或者一份一份发都行；也可以直接粘贴，每份前面写一行 ===作业指导书=== 这样的名字。';

// 6 份原文接成一段文字，每份前面一行 ===名字===。存库、在节点之间传、给网页，都用这个样子。
export const toBundle = (sources) => DOC_TYPES.filter((type) => sources[type]).map((type) => `===${DOC_LABELS[type]}===\n${sources[type].lines.join('\n')}`).join('\n');

export function parseJson(text, fallback = null) {
  try {
    return (typeof text === 'string' ? JSON.parse(text) : text) ?? fallback;
  } catch {
    return fallback;
  }
}

// 同类文件收到两份时没核对的那份、等着重新检验的检验记录，和没过的规则存在同一格里。
export const uncheckedIn = (row) => (row?.failed_rules ?? '').split('、').filter((item) => item === RECHECK || item.endsWith('没核对'));
export const waitsRecord = (row) => uncheckedIn(row).includes(RECHECK);
