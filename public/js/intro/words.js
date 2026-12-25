// 首屏的字幕都在这里，换行照样换行。通知单上的字在 public/index.html，画面上的字在 /media/ 的图和影片里，三处要说同一件事。
export const WORDS = {
  clue: '这份还允许 1 颗，照它做螺母会松。',
  askFirst: '是哪一份？点它。',
  found: '作业指导书漏改了。',
  askNext: '还有一处，版本对不上。',
  mismatch: '记录写 B 版，\n指导书却是 A 版。',
  propose: 'B 版一直没发，\nQualityCI 已经拟好。',
  sign: '六份都对上了，盖章。',
  // 正式作品从上传这六份文件到出结果，本机量 20 次，中位 0.02 秒，最慢 0.15 秒。
  closing: '规定一改，哪份没跟上，\nQualityCI 不到 1 秒查出来。',
};

// 翻开每份文件时说的话：first 是找“1 颗”时，then 是找第二份时。
export const SHEET_WORDS = {
  change: { first: '变更单，1 颗改成 0 颗。', then: '变更单，没问题。' },
  flow: { first: '流程图，没写颗数。', then: '流程图，没问题。' },
  pfmea: { first: '风险分析，没写颗数。', then: '风险分析，没问题。' },
  control: { first: '控制计划，写着 0 颗。', then: '控制计划，没问题。' },
  record: { first: '检验记录，写着 0 颗。' },
  sop: { then: '作业指导书，是 A 版。' },
};
