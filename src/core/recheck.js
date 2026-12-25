// 检验记录记的是做过的检验。方案里写的是重新检验以后新记录该写什么，改文件时不动它，等人检完把新记录交来。
export const RECHECK = '检验记录要重新检验';

const isRecord = (item) => item.docType === 'INSPECTION_RECORD';
export const fileChanges = (changes) => changes.filter((item) => !isRecord(item));
export const needsRecheck = (changes = []) => changes.some(isRecord);
// 剩下对不上的地方是不是都在检验记录上。
export const onlyRecord = (breaks) => breaks.length > 0 && breaks.every(isRecord);

// 新记录里要写的几项。版本和日期等检验完才有。
export function recordNote(changes) {
  const own = changes.filter(isRecord);
  const items = own.filter((item) => !['revision', 'revision_date'].includes(item.path)).map(({ label, to }) => `${label} ${to}`);
  const old = own.find((item) => item.path === 'revision')?.from;
  return `检验记录等重新检验以后另出${items.length ? `，新记录写：${items.join('，')}` : ''}。原来的${old ? ` ${old} 版` : '记录'}留存。`;
}

// 风险分析只换了版本和日期，内容要人重新评。
export function pfmeaNote(changes) {
  const version = changes.find((item) => item.docType === 'PFMEA' && item.path === 'revision');
  return version ? `风险分析要先重新评一遍，再发 ${version.to} 版。` : '';
}
