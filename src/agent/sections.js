import { detectType, parseDocument, splitBundle, toLines } from '../core/parse.js';

// 把发来的文字按 ===名字=== 拆成一份一份，每份先按模板读。
// known 是以前请豆包读过、存下来的字段，同一类就不用再读一遍。
// free 为真的是模板读不全的，要请豆包抽字段；认不出是哪类文件的 type 为空。
export function sectionsOf(text, known = {}) {
  const marked = splitBundle(text ?? '');
  const sections = marked.length ? marked : [{ label: '', type: null, text: text ?? '' }];
  return sections.filter((item) => item.text.trim()).map(({ label, type: named, text: body }) => {
    const type = detectType(body, named);
    const lines = toLines(body);
    if (type && known[type]) return { label, type, lines, partial: known[type], byModel: true, free: false };
    const strict = type && parseDocument(type, body);
    return { label, type, lines, partial: strict?.partial ?? null, free: !strict || strict.issues.length > 0 };
  });
}
