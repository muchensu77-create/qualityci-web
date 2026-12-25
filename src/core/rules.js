import { CONTROL_FIELDS, DOC_LABELS, DOC_TYPES, DECISION_LABELS, ROLE_LABELS, RULES, SPEC_FIELDS } from './constants.js';
import { characteristicName, pairName, partOf, stepName, unitName } from './names.js';
import { cleanText, identity, lineOf, pairKey, revisionKey, spaced, unitKey } from './normalize.js';
import { readRequirements } from './required.js';
import { isNewer } from './revision.js';

const REQUIRED_ROLES = ['QUALITY_MANAGER', 'PROCESS_OWNER'];

export function currentDocument(caseData, type) {
  const approved = caseData.documents.filter((doc) => doc.document_type === type && doc.status === 'APPROVED');
  return approved.length === 1 ? { ...approved[0], fields: approved[0].fields ?? {} } : null;
}

const distinct = (values) => [...new Set((values ?? []).filter((value) => cleanText(value)))];

export function affectedSteps(event) {
  return distinct(event.affected_process_steps);
}

export function affectedCharacteristics(event) {
  return distinct(event.affected_characteristics);
}

export function affectedPairs(event) {
  return (event.affected_links ?? [])
    .filter((link) => cleanText(link.process_step_id) && cleanText(link.characteristic_id))
    .map((link) => ({ ...link, key: pairKey(link.process_step_id, link.characteristic_id) }));
}

export function unlinkedCharacteristics(event) {
  const linked = new Set(affectedPairs(event).map((pair) => identity(pair.characteristic_id)));
  return affectedCharacteristics(event).filter((item) => !linked.has(identity(item)));
}

function scopeComplete(event) {
  return affectedPairs(event).length > 0 && unlinkedCharacteristics(event).length === 0;
}

const rowsOf = (doc) => (doc.document_type === 'PFMEA' ? doc.fields.risks : doc.fields.characteristics) ?? [];

export function rowsForPair(doc, pair) {
  return rowsOf(doc).filter((row) => cleanText(row.process_step_id) && pairKey(row.process_step_id, row.characteristic_id) === pair.key);
}

// 已经对应另一个受影响组合的行是写对的，不算写错了位置。
export function misboundRows(doc, pair, event) {
  const others = new Set(affectedPairs(event).map((item) => item.key).filter((key) => key !== pair.key));
  return rowsOf(doc).filter((row) => cleanText(row.process_step_id) && !others.has(pairKey(row.process_step_id, row.characteristic_id))
    && (identity(row.process_step_id) === identity(pair.process_step_id)
      || identity(row.characteristic_id) === identity(pair.characteristic_id)));
}

// 同一组合写了多行时以最后一行为准，和 CSV 里后写的覆盖先写的一致。
export const controlRow = (doc, pair) => rowsForPair(doc, pair).at(-1) ?? null;

export function validSpec(row) {
  const spec = row?.specification;
  if (!spec) return null;
  const numbers = [spec.target, spec.minimum, spec.maximum];
  if (!numbers.every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  if (!cleanText(spec.unit) || spec.minimum > spec.target || spec.target > spec.maximum) return null;
  return spec;
}

const versionText = (revision) => (revision ? `是 ${revision} 版` : '没写版本');

function evidence(doc, field, value, locator) {
  const loc = locator ?? doc.loc?.[field] ?? field;
  return { docType: doc.document_type, doc: doc.document_id, rev: doc.revision, loc, line: lineOf(loc), field, value };
}

function changeEvidence(event, field, value, locator) {
  return evidence({ document_type: 'CHANGE', document_id: event.event_id, revision: event.revision, loc: event.loc }, field, value, locator);
}

function result(status, summary, items = []) {
  return { status, summary: spaced(summary), evidence: items };
}
const pass = (summary, items) => result('PASS', summary, items);
const conflict = (summary, items) => result('CONTRADICTED', summary, items);
const unverifiable = (summary, items) => result('UNVERIFIABLE', summary, items);

function requireDocuments(caseData, types) {
  const docs = Object.fromEntries(types.map((type) => [type, currentDocument(caseData, type)]));
  const absent = types.filter((type) => !docs[type]);
  const found = (type) => caseData.documents.find((doc) => doc.document_type === type);
  const lost = absent.filter((type) => !found(type));
  const unsure = absent.filter((type) => found(type)?.unread?.status);
  const pending = absent.filter((type) => !lost.includes(type) && !unsure.includes(type));
  const label = (types) => types.map((type) => DOC_LABELS[type]).join('、');
  const reasons = [lost.length && `缺${label(lost)}`, pending.length && `${label(pending)}还没批准`,
    ...unsure.map((type) => `${DOC_LABELS[type]}的状态写的是“${found(type).unread.status}”，看不出批没批准`)].filter(Boolean);
  return { docs, absent, message: `${reasons.join('，')}，没法核对。` };
}

function scopeGap(event) {
  const loose = unlinkedCharacteristics(event);
  const summary = loose.length ? `变更单没写${loose.map(characteristicName).join('、')}在哪道工序。` : '变更单没写受影响的工序和特性组合。';
  return unverifiable(summary, [changeEvidence(event, 'affected_links', null)]);
}

const specText = (spec) => `目标 ${spec.target}，下限 ${spec.minimum}，上限 ${spec.maximum}，${unitName(spec.unit)}`;

function checkCoverage(caseData) {
  const { event } = caseData;
  const steps = affectedSteps(event);
  const { docs, absent, message } = requireDocuments(caseData, ['PROCESS_FLOW', 'PFMEA', 'CONTROL_PLAN']);
  if (absent.length) return unverifiable(message);
  if (!steps.length) return unverifiable('变更单没写受影响工序。', [changeEvidence(event, 'affected_process_steps', null)]);

  const listed = Object.values(docs).map((doc) => evidence(doc, 'process_steps', (doc.fields.process_steps ?? []).join('；')));
  const gaps = Object.values(docs).flatMap((doc) => {
    const known = new Set((doc.fields.process_steps ?? []).map(identity));
    const lacking = steps.filter((step) => !known.has(identity(step)));
    return lacking.length ? [`${DOC_LABELS[doc.document_type]}的工序清单里没有${lacking.map(stepName).join('、')}`] : [];
  });
  if (gaps.length) return conflict(`${gaps.join('；')}。`, listed);
  if (!scopeComplete(event)) return scopeGap(event);

  const rowEvidence = [];
  for (const pair of affectedPairs(event)) {
    for (const [doc, name] of [[docs.PFMEA, '风险行'], [docs.CONTROL_PLAN, '控制项']]) {
      const rows = rowsForPair(doc, pair);
      const shown = rows.length ? rows : misboundRows(doc, pair, event);
      rowEvidence.push(...shown.map((row) => evidence(doc, name, pairName(row), row.locator)));
      if (!rows.length) gaps.push(`${DOC_LABELS[doc.document_type]}没有${partOf(pairName(pair), name)}`);
    }
  }
  if (gaps.length) return conflict(`${gaps.join('；')}。`, [...listed, ...rowEvidence]);
  return pass(`过程流程图、风险分析、控制计划都写了${steps.map(stepName).join('、')}。`, [...listed, ...rowEvidence]);
}

const names = (docs) => docs.map((doc) => DOC_LABELS[doc.document_type]).join('、');

const SPEC_DOCS = ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD'];

// 变更单要求这一对改成的规格，没有要求就是 null。
export function requirementsOf(caseData) {
  const docs = SPEC_DOCS.map((type) => currentDocument(caseData, type)).filter(Boolean);
  return readRequirements(caseData.event, affectedPairs(caseData.event), (pair) => docs.map((doc) => validSpec(controlRow(doc, pair))).filter(Boolean));
}

export const sameSpecValue = (key, a, b) => (key === 'unit' ? unitKey(unitName(a)) === unitKey(unitName(b)) : a === b);

function describeSpecConflict(pair, specs, required) {
  const name = characteristicName(pair.characteristic_id);
  return SPEC_FIELDS.flatMap(({ key, label }) => {
    const shown = (value, unit) => (key === 'unit' ? unitName(value) : `${value} ${unitName(unit)}`);
    const wanted = required?.values[key];
    if (wanted !== undefined) {
      const late = specs.filter(({ spec }) => !sameSpecValue(key, spec[key], wanted));
      if (!late.length) return [];
      const unit = required.values.unit ?? late[0].spec.unit;
      const written = late.map(({ doc, spec }) => `${DOC_LABELS[doc.document_type]}是${shown(spec[key], spec.unit)}`);
      return [`变更单要求${name}的${label}改到${shown(wanted, unit)}，${written.join('，')}`];
    }
    const groups = [];
    for (const item of specs) {
      const group = groups.find((other) => sameSpecValue(key, other[0].spec[key], item.spec[key]));
      if (group) group.push(item);
      else groups.push([item]);
    }
    if (groups.length < 2) return [];
    const parts = groups.sort((one, other) => one.length - other.length).map((users, index) => {
      const { spec } = users[0];
      return `${names(users.map(({ doc }) => doc))}${index ? '' : `里${name}的${label}`}是${shown(spec[key], spec.unit)}`;
    });
    return [parts.join('，')];
  }).join('；');
}

export function specProblem(row) {
  const spec = row.specification ?? {};
  for (const { key, label } of SPEC_FIELDS) {
    if (spec.unread?.[key]) return `${label}写的是“${spec.unread[key]}”，不是数字`;
    if (spec[key] === null || spec[key] === undefined) return `${label}没写`;
  }
  if (spec.minimum > spec.target) return `下限 ${spec.minimum} 高于目标值 ${spec.target}`;
  return `目标值 ${spec.target} 高于上限 ${spec.maximum}`;
}

function checkSpecs(caseData) {
  const { event } = caseData;
  const { docs, absent, message } = requireDocuments(caseData, ['CONTROL_PLAN', 'SOP', 'INSPECTION_RECORD']);
  if (absent.length) return unverifiable(message);
  if (!affectedCharacteristics(event).length) {
    return unverifiable('变更单没写受影响特性。', [changeEvidence(event, 'affected_characteristics', null)]);
  }
  if (!scopeComplete(event)) return scopeGap(event);

  const found = [];
  const conflicts = [];
  const misbound = [];
  const missing = [];
  const { byPair, unclear } = requirementsOf(caseData);
  for (const pair of affectedPairs(event)) {
    const specs = [];
    for (const doc of Object.values(docs)) {
      const row = controlRow(doc, pair);
      const spec = validSpec(row);
      if (spec) {
        specs.push({ doc, spec });
        found.push(evidence(doc, '规格', specText(spec), row.locator));
        continue;
      }
      const name = DOC_LABELS[doc.document_type];
      missing.push(row ? `${name}的${specProblem(row)}` : `${name}没有${partOf(pairName(pair), '规格行')}`);
      if (row) found.push(evidence(doc, '规格', specProblem(row), row.locator));
      else {
        const others = misboundRows(doc, pair, event);
        if (others.length) misbound.push(`${DOC_LABELS[doc.document_type]}把${pairName(pair)}写成了${pairName(others[0])}`);
        found.push(...others.map((other) => evidence(doc, '规格', pairName(other), other.locator)));
      }
    }
    const required = byPair.get(pair.key);
    const text = describeSpecConflict(pair, specs, required);
    if (text) conflicts.push(text);
    if (text && required) found.unshift(changeEvidence(event, '要求的规格', Object.values(required.values).join('，'), required.locator));
  }
  if (conflicts.length) return conflict(`${conflicts.join('；')}。`, found);
  if (misbound.length) return conflict(`${misbound.join('；')}。`, found);
  if (missing.length) return unverifiable(`${missing.join('；')}。`, found);
  if (unclear.length) {
    const quoted = [...new Set(unclear.map(({ text }) => `“${text}”`))].join('、');
    return unverifiable(`变更内容写了${quoted}，分不清是哪个特性的哪一项。`, [changeEvidence(event, 'change_summary', event.change_summary), ...found]);
  }
  return pass('控制计划、作业指导书、检验记录的目标值、上下限和单位相同。', found);
}

const flagText = (risk) => {
  if (risk.special_characteristic === true) return '是';
  return risk.special_characteristic === false ? '否' : risk.unread?.special_characteristic ?? null;
};

function checkSpecialControl(caseData) {
  const { event } = caseData;
  const { docs, absent, message } = requireDocuments(caseData, ['PFMEA', 'CONTROL_PLAN']);
  if (absent.length) return unverifiable(message);
  if (!scopeComplete(event)) return scopeGap(event);

  const { PFMEA: pfmea, CONTROL_PLAN: plan } = docs;
  const pairs = affectedPairs(event);
  const withoutRisk = pairs.filter((pair) => !rowsForPair(pfmea, pair).length);
  if (withoutRisk.length) {
    const others = withoutRisk.flatMap((pair) => misboundRows(pfmea, pair, event));
    const items = others.map((row) => evidence(pfmea, '风险行', pairName(row), row.locator));
    const names = withoutRisk.map((pair) => partOf(pairName(pair), '风险行')).join('、');
    return others.length
      ? conflict(`风险分析把${names}写到了${others.map(pairName).join('、')}。`, items)
      : unverifiable(`风险分析没有${names}。`, items);
  }

  const items = [];
  const gaps = [];
  const unknown = [];
  for (const pair of pairs) {
    const risks = rowsForPair(pfmea, pair);
    const special = risks.some((risk) => risk.special_characteristic);
    const unclear = risks.find((risk) => typeof risk.special_characteristic !== 'boolean');
    items.push(...risks.map((risk) => evidence(pfmea, '特殊特性', flagText(risk), risk.locator)));
    if (!special && unclear) unknown.push(`风险分析${unclear.unread ? `的特殊特性写的是“${unclear.unread.special_characteristic}”，认不出是不是` : `没写${pairName(pair)}是不是特殊特性`}`);
    if (!special) continue;
    const row = controlRow(plan, pair);
    if (!row) {
      gaps.push(`控制计划没有${partOf(pairName(pair), '控制项')}`);
      continue;
    }
    items.push(...CONTROL_FIELDS.map(({ key, label }) => evidence(plan, label, row[key], row.locator)));
    const empty = CONTROL_FIELDS.filter(({ key }) => !cleanText(row[key])).map(({ label }) => label);
    if (empty.length) gaps.push(`控制计划里${partOf(pairName(pair), empty.join('、'))}是空的`);
  }
  if (gaps.length) return conflict(`${gaps.join('；')}。`, items);
  if (unknown.length) return unverifiable(`${unknown.join('；')}。`, items);
  return pass('特殊特性在控制计划里都有控制方法、频次和反应计划。', items);
}

export function waiverCovers(doc, event) {
  const waiver = doc.approved_waiver;
  if (!waiver) return false;
  return Boolean(cleanText(waiver.waiver_id) && cleanText(waiver.locator))
    && waiver.document_id === doc.document_id
    && revisionKey(waiver.event_revision) === revisionKey(event.revision)
    && waiver.scope === 'REVISION_DATE_EXCEPTION'
    && REQUIRED_ROLES.every((role) => (waiver.approved_roles ?? []).includes(role))
    && Boolean(waiver.valid_from && waiver.valid_until)
    && waiver.valid_from <= event.approved_at && event.approved_at <= waiver.valid_until;
}

const dateProblem = (node, key, label) => (node.unread?.[key] ? `的${label}写的是“${node.unread[key]}”，认不出日期` : `没写${label}`);

function checkRevisionDates(caseData) {
  const { event } = caseData;
  if (!event.approved_at) return unverifiable(`变更单${dateProblem(event, 'approved_at', '批准日期')}。`, [changeEvidence(event, 'approved_at', event.unread?.approved_at ?? null)]);
  const approved = caseData.documents.filter((doc) => doc.status === 'APPROVED');
  const items = [changeEvidence(event, 'approved_at', event.approved_at)];
  const undated = approved.filter((doc) => !doc.revision_date);
  if (undated.length) {
    return unverifiable(`${undated.map((doc) => `${DOC_LABELS[doc.document_type]}${dateProblem(doc, 'revision_date', '修订日期')}`).join('；')}。`,
      undated.map((doc) => evidence(doc, 'revision_date', doc.unread?.revision_date ?? null)));
  }
  const stale = [];
  const waived = [];
  for (const doc of approved) {
    items.push(evidence(doc, 'revision_date', doc.revision_date));
    if (doc.revision_date >= event.approved_at) continue;
    if (waiverCovers(doc, event)) {
      waived.push(doc);
      items.push(changeEvidence(event, '豁免', doc.approved_waiver.waiver_id, doc.approved_waiver.src ?? doc.approved_waiver.locator));
    } else stale.push(doc);
  }
  if (stale.length) {
    const list = stale.map((doc) => `${DOC_LABELS[doc.document_type]}是 ${doc.revision_date} 修订的`).join('，');
    return conflict(`${list}，早于变更批准日期 ${event.approved_at}，没有豁免。`, items);
  }
  if (waived.length) {
    const list = waived.map((doc) => `${DOC_LABELS[doc.document_type]}是 ${doc.revision_date} 修订的，早于变更批准日期 ${event.approved_at}，豁免 ${doc.approved_waiver.waiver_id} 有效，所以算过`).join('；');
    return pass(`${list}。其余文件都不早于批准日期。`, items);
  }
  return pass(`文件修订日期都不早于批准日期 ${event.approved_at}。`, items);
}

export const identityText = ({ document_id: id, revision }) => [id, revision].filter(Boolean).join(' ') || '没写编号和版本';

export function referenceMatches(reference, doc) {
  return identity(reference.document_id) === identity(doc.document_id) && revisionKey(reference.revision) === revisionKey(doc.revision);
}

function checkReferences(caseData) {
  const { docs, absent, message } = requireDocuments(caseData, ['INSPECTION_RECORD', 'SOP', 'CONTROL_PLAN']);
  if (absent.length) return unverifiable(message);
  const { INSPECTION_RECORD: record } = docs;
  const references = record.fields.references ?? {};
  const lacking = ['SOP', 'CONTROL_PLAN'].filter((type) => !references[type]);
  if (lacking.length) {
    return unverifiable(`检验记录没写引用的${lacking.map((type) => DOC_LABELS[type]).join('、')}版本。`, [evidence(record, 'references', null)]);
  }
  const items = [];
  const problems = [];
  for (const type of ['SOP', 'CONTROL_PLAN']) {
    const reference = references[type];
    const doc = docs[type];
    items.push(evidence(record, `引用${DOC_LABELS[type]}`, identityText(reference), reference.locator));
    items.push(evidence(doc, 'revision', identityText(doc)));
    if (!referenceMatches(reference, doc)) {
      const ahead = reference.document_id === doc.document_id && isNewer(reference.revision, doc.revision);
      problems.push(ahead ? `检验记录已经按${DOC_LABELS[type]} ${reference.revision} 版写了，${DOC_LABELS[type]}还停在 ${doc.revision} 版` : reference.document_id === doc.document_id
        ? `检验记录引用的${DOC_LABELS[type]}${versionText(reference.revision)}，现行的${versionText(doc.revision)}`
        : `检验记录引用的${DOC_LABELS[type]}是 ${reference.document_id ?? '没写编号'}，现行的是 ${doc.document_id ?? '没写编号'}`);
    }
  }
  for (const [key, reference] of Object.entries(references)) {
    if (key === 'SOP' || key === 'CONTROL_PLAN') continue;
    const name = DOC_LABELS[key.replace(/_\d+$/, '')] ?? key;
    items.push(evidence(record, `引用${name}`, identityText(reference), reference.locator));
    problems.push(`检验记录多引用了一份${name} ${identityText(reference)}`);
  }
  if (problems.length) return conflict(`${problems.join('；')}。`, items);
  return pass('检验记录引用的作业指导书、控制计划都是现行版本。', items);
}

const evidenceName = (item) => item.evidence_id ?? '没写编号的证据';

function checkValidation(caseData) {
  const { event } = caseData;
  const list = event.validation_evidence ?? [];
  if (!list.length) return unverifiable('变更单没有验证证据。', [changeEvidence(event, 'validation_evidence', null)]);
  const items = list.map((item) => changeEvidence(event, '验证证据', [item.evidence_id, item.result, item.locator].filter(Boolean).join(' '), item.src));
  const problems = list.flatMap((item) => [
    ...(item.result === 'PASS' ? [] : [item.result ? `${evidenceName(item)} 的结果是 ${item.result}` : `${evidenceName(item)} 没写结果`]),
    ...(cleanText(item.locator) ? [] : [`${evidenceName(item)} 没写报告位置`]),
  ]);
  if (problems.length) return conflict(`${problems.join('；')}。`, items);
  return pass(`${list.map(evidenceName).join('、')} 通过，写了报告位置。`, items);
}

export function currentApprovals(event) {
  return (event.approvals ?? []).filter((item) => revisionKey(item.event_revision) === revisionKey(event.revision));
}

const approvalText = (item) => [
  DECISION_LABELS[item.decision] ?? item.decision ?? '没写决定', item.event_revision ? `第 ${item.event_revision} 版` : '没写版本',
].join(' ');

function checkApprovals(caseData) {
  const { event } = caseData;
  const level = event.risk_level;
  const risk = changeEvidence(event, 'risk_level', level ?? null);
  if (!['LOW', 'MEDIUM', 'HIGH'].includes(level)) return unverifiable(level ? `变更单的风险等级写的是“${level}”，要写高、中或低。` : '变更单没写风险等级。', [risk]);
  if (level !== 'HIGH') return pass('不是高风险变更，不要求两位负责人审批。', [risk]);

  const current = currentApprovals(event);
  const items = [risk, ...(event.approvals ?? []).map((item) => changeEvidence(
    event, ROLE_LABELS[item.role] ?? item.role ?? '没写角色', approvalText(item), item.src,
  ))];
  const refused = current.filter((item) => item.decision && item.decision !== 'APPROVED');
  if (refused.length) {
    return conflict(`${refused.map((item) => `${ROLE_LABELS[item.role] ?? item.role ?? '没写角色的人'}写的是“${DECISION_LABELS[item.decision] ?? item.decision}”`).join('、')}。`, items);
  }
  const signed = new Set(current.filter((item) => item.decision === 'APPROVED').map((item) => item.role));
  const lacking = REQUIRED_ROLES.filter((role) => !signed.has(role));
  if (lacking.length) return conflict(`${event.revision ? `第 ${event.revision} 版` : '没写版本的'}变更没有${lacking.map((role) => ROLE_LABELS[role]).join('、')}的批准。`, items);
  return pass(`质量负责人、工艺负责人都批准了${event.revision ? `第 ${event.revision} 版` : '这次变更'}。`, items);
}

const CHECKS = {
  R001: checkCoverage, R002: checkSpecs, R003: checkSpecialControl, R004: checkRevisionDates,
  R005: checkReferences, R006: checkValidation, R007: checkApprovals,
};

export function runRules(caseData) {
  return Object.entries(CHECKS).map(([rule, check]) => {
    const outcome = check(caseData);
    return { rule, name: RULES[rule].name, ...outcome, fix: outcome.status === 'PASS' ? '' : RULES[rule].fix };
  });
}

export function gateOf(rules) {
  return rules.every((item) => item.status === 'PASS') ? 'CLEAR' : 'BLOCK';
}

export function impactOf(caseData) {
  const { event } = caseData;
  return {
    steps: affectedSteps(event),
    characteristics: affectedCharacteristics(event),
    links: affectedPairs(event).map(({ process_step_id, characteristic_id }) => ({ process_step_id, characteristic_id })),
    documents: DOC_TYPES.filter((type) => type !== 'CHANGE').map((type) => {
      const doc = caseData.documents.find((item) => item.document_type === type);
      return { docType: type, doc: doc?.document_id ?? null, rev: doc?.revision ?? null };
    }),
  };
}
