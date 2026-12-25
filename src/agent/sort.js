import { extractMessages } from '../core/extracting.js';
import { parseJson } from './bundle.js';
import { sectionsOf } from './sections.js';

const MOST = 12;
const LONGEST = 24000;

// 哪几份要请豆包抽字段，一份一段提示词。顺序和后面“读文件”里数到的一样，豆包答的按顺序对回去。
export function run({ text, parts }) {
  const jobs = sectionsOf(text, parseJson(parts, {})).filter((item) => item.free).slice(0, MOST).map(({ type, lines }) => {
    const [system, user] = extractMessages(type, lines);
    return { system: system.content, user: user.content.slice(0, LONGEST) };
  });
  return { has_free: jobs.length > 0, jobs };
}
