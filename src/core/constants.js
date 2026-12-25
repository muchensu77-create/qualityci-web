export const DOC_TYPES = ['CHANGE', 'PROCESS_FLOW', 'PFMEA', 'CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD'];

export const DOC_LABELS = {
  CHANGE: '变更单',
  PROCESS_FLOW: '过程流程图',
  PFMEA: '风险分析',
  CONTROL_PLAN: '控制计划',
  SOP: '作业指导书',
  INSPECTION_RECORD: '检验记录',
};

// 行里常说的缩写，跟在中文名后面写。
export const DOC_ABBR = { PFMEA: 'PFMEA', SOP: 'SOP' };

export const ROLE_LABELS = { QUALITY_MANAGER: '质量负责人', PROCESS_OWNER: '工艺负责人' };

export const DECISION_LABELS = { APPROVED: '批准', REJECTED: '驳回', CHANGES_REQUESTED: '要求修改' };

export const RISK_LABELS = { HIGH: '高', MEDIUM: '中', LOW: '低' };

export const STATUS_LABELS = { PASS: '对得上', CONTRADICTED: '对不上', UNVERIFIABLE: '缺证据' };

export const GATE_LABELS = { BLOCK: '不放行', CLEAR: '7 条都对得上' };

export const STAGE_LABELS = { before: '改之前', after: '改之后', upload: '上传', sample: '案例' };

export const STEP_BY = { code: '代码', doubao: '豆包', person: '人' };

export const SPEC_FIELDS = [
  { key: 'target', label: '目标值' },
  { key: 'minimum', label: '下限' },
  { key: 'maximum', label: '上限' },
  { key: 'unit', label: '单位' },
];

export const CONTROL_FIELDS = [
  { key: 'control_method', label: '控制方法' },
  { key: 'frequency', label: '频次' },
  { key: 'reaction_plan', label: '反应计划' },
];

export const RULES = {
  R001: { name: '受影响工序覆盖', fix: '在缺的文件里补上工序，或补上这个组合的风险行、控制项。' },
  R002: { name: '规格一致', fix: '先定以哪个为准：变更单写明的照变更单，没写明的由工艺、质量负责人定。再改没跟上的那几份；检验记录写错的，重新检验后另出。' },
  R003: { name: '特殊特性有控制', fix: '在控制计划补齐控制方法、频次、反应计划，或在风险分析里补上风险行。' },
  R004: { name: '修订日期不早于批准', fix: '重新修订这份文件，或在变更单里补一条写全的修订日期豁免。' },
  R005: { name: '检验记录引用现行版本', fix: '先查清是哪边旧了：文件没换版的，给文件换版；记录引错的，按现行版本重新检验，另出记录，原记录留存。' },
  R006: { name: '变更有效性验证', fix: '补上验证报告的结果和章节位置；没通过的先整改，再验证。' },
  R007: { name: '高风险变更审批', fix: '质量负责人、工艺负责人对当前版本重新审批。' },
};
