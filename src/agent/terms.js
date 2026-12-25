import { identity } from '../core/normalize.js';

const ASKS = [/^(?:请问|问一下|想问|那)?[，,\s]*(?:什么是|啥是|什么叫|啥叫|解释一下|介绍一下)\s*(.+)$/, /^(?:请问|问一下|想问|那)?[，,\s]*(.+?)\s*(?:是(?:个)?(?:什么|啥)(?:意思|东西)?|指(?:的是)?什么|(?:是)?什么意思|是干(?:什么|嘛|啥)(?:用)?的|有什么用|(?:要|得|应该)?写(?:哪|什么|啥)(?:些|几项)?)$/];
// 问的是这次核对，不是问名词。
const NOT_TERM = /的|这|那|你|它|问题|结果|下一步|方案|规则|原因|错误|哪|R\s*00\d/i;

// “什么是特殊特性”“CPK 是什么意思”：取出问的那个词，不是问名词的返回空。
export function askedTerm(said) {
  const text = said.replace(/[?？。！!吗呢啊呀\s]+$/, '');
  const word = ASKS.map((pattern) => pattern.exec(text)?.[1]).find(Boolean)?.replace(/^[“"「]|[”"」]$/g, '').trim() ?? '';
  return word.length <= 20 && !NOT_TERM.test(word) ? word : '';
}

const namesOf = (title) => title.replace(/[）)]\s*$/, '').split(/[（(]也叫|、|[（(]/).map((name) => identity(name)).filter(Boolean);

// 在平台上改过的段落，换行会存成 <br>。
const linesOf = (text) => String(text ?? '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<\/?(?:p|span|div)[^>]*>/gi, '').replace(/^#+\s*/, '').trim().split(/\r?\n/).filter((line) => line.trim());

// 知识库检索按意思找，可能给回不相干的段落。段落第一行写着这个词和它的别名，对得上才用，原样回，不改写。
export function explainTerm(word, segments) {
  const asked = identity(word);
  const read = (segments ?? []).map((item) => linesOf(item?.output)).filter((lines) => lines.length > 1);
  const found = read.find(([title]) => namesOf(title).includes(asked)) ?? read.find(([title]) => namesOf(title).some((name) => name.length > 1 && (asked.includes(name) || name.includes(asked)) && asked.length > 1));
  if (!found) return `“${word}”这个词我没收。和这六份文件有关的词可以问，例如“什么是特殊特性”“控制计划是什么”。`;
  const [title, ...rest] = found;
  return [`**${title}**`, ...rest].join('\n\n');
}
