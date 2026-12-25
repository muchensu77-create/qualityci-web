import { toDate } from './normalize.js';

const DATE = /\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}(?:\s*日)?/g;
const escaped = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 值写在句子里、不在表格格子里时，在这一行里找它。只有一处才算数，有两处就分不清改哪个，返回空。
export function findInline(line, key, from) {
  const text = String(from ?? '');
  if (!line || !text) return null;
  const one = (matches) => (matches.length === 1 ? { start: matches[0].index, length: matches[0][0].length } : null);
  if (toDate(text) === text) return one([...line.matchAll(DATE)].filter((found) => toDate(found[0]) === text));
  if (/^-?\d+(?:\.\d+)?$/.test(text) && key !== 'revision') return one([...line.matchAll(new RegExp(`(?<![\\d.-])${escaped(text)}(?![\\d.]*\\d)`, 'g'))]);
  const named = [...line.matchAll(new RegExp(`(?<![\\w-])${escaped(text)}(?=\\s*版)|(?<=(?:版次?|版本号?|修订|Rev\\.?)\\s*[:：]?\\s*)${escaped(text)}(?![\\w-])`, 'gi'))];
  return key === 'revision' ? one(named) : one([...line.matchAll(new RegExp(`(?<![\\w-])${escaped(text)}(?![\\w-])`, 'g'))]);
}

export const replaceInline = (line, { start, length }, value) => line.slice(0, start) + String(value ?? '') + line.slice(start + length);
