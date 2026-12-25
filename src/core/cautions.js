import { DOC_LABELS } from './constants.js';
import { lineOf, revisionKey, spaced } from './normalize.js';

// 规则都对得上也要留意的事。检验记录早于它引用的那一版修订时，检的时候那一版还没有，不能算按那一版检过。
export function cautionsOf({ documents }) {
  const record = documents.find((doc) => doc.document_type === 'INSPECTION_RECORD');
  if (!record?.revision_date) return [];
  return Object.entries(record.fields?.references ?? {}).flatMap(([type, reference]) => {
    const revision = reference?.revision;
    const cited = documents.find((doc) => doc.document_type === type);
    if (!revision || !cited?.revision_date || revisionKey(revision) !== revisionKey(cited.revision) || record.revision_date >= cited.revision_date) return [];
    const text = `检验记录是 ${record.revision_date} 出的，${DOC_LABELS[type]} ${cited.revision} 版是 ${cited.revision_date} 修订的，检的时候还没有这一版，要按这一版重新检验，出新的检验记录。`;
    return [{ docType: 'INSPECTION_RECORD', line: lineOf(record.loc?.revision_date), text: spaced(text) }];
  });
}
