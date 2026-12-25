import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const DAY = 24 * 3600e3;

async function load(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { checks: {}, drafts: {}, messages: [] };
    throw error;
  }
}

export async function createFileStore(directory) {
  const path = join(directory, 'store.json');
  await mkdir(dirname(path), { recursive: true });
  const data = await load(path);
  let queue = Promise.resolve();

  // 先写临时文件再改名，进程中途退出也不会留下半截 JSON。
  function persist() {
    queue = queue.catch(() => {}).then(async () => {
      await writeFile(`${path}.tmp`, JSON.stringify(data));
      await rename(`${path}.tmp`, path);
    });
    return queue;
  }

  const open = (entry) => (entry ? structuredClone({ ...entry.record, explanation: entry.explanation ?? null }) : null);
  const own = (visitor) => Object.values(data.checks).filter((entry) => entry.visitor === visitor);

  return {
    kind: 'file',
    close: () => queue,

    async saveDraft(visitor, draft) {
      for (const [id, entry] of Object.entries(data.drafts)) if (Date.now() - entry.at > DAY) delete data.drafts[id];
      data.drafts[draft.id] = { visitor, at: Date.now(), draft: structuredClone(draft) };
      await persist();
    },

    async getDraft(visitor, id) {
      const entry = Object.hasOwn(data.drafts, id) ? data.drafts[id] : null;
      return entry?.visitor === visitor ? structuredClone(entry.draft) : null;
    },

    async saveCheck(visitor, record) {
      const { parentId, id } = record.check;
      if (parentId && Object.values(data.checks).some((entry) => entry.record.check.parentId === parentId)) return false;
      data.checks[id] = { visitor, record: structuredClone(record) };
      await persist();
      return true;
    },

    async getCheck(visitor, id) {
      const entry = Object.hasOwn(data.checks, id) ? data.checks[id] : null;
      return entry?.visitor === visitor ? open(entry) : null;
    },

    async findNext(visitor, parentId) {
      return open(own(visitor).find((entry) => entry.record.check.parentId === parentId));
    },

    async listChecks(visitor, limit = 50) {
      return own(visitor)
        .map(({ record: { check } }) => ({
          id: check.id, caseId: check.caseId, title: check.title, stage: check.stage, gate: check.gate,
          failed: check.rules.filter((item) => item.status !== 'PASS').length, createdAt: check.createdAt,
        }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
    },

    async saveApproval(checkId, { role, decision, reason = null, at }) {
      const { check } = data.checks[checkId].record;
      check.approvals = [...check.approvals.filter((item) => item.role !== role), { role, decision, reason, at }];
      await persist();
      return structuredClone(check.approvals);
    },

    async saveResolution(checkId, resolution) {
      Object.assign(data.checks[checkId].record.check, { resolution: structuredClone(resolution), approvals: [] });
      await persist();
    },

    async saveExplanation(checkId, explanation) {
      data.checks[checkId].explanation = structuredClone(explanation);
      await persist();
    },

    async addMessage(visitor, checkId, { role, content, tried = null }) {
      data.messages.push({ visitor, checkId, role, content, tried });
      if (data.messages.length > 2000) data.messages.splice(0, 500);
      await persist();
    },

    async listMessages(visitor, checkId, limit) {
      return data.messages
        .filter((item) => item.visitor === visitor && item.checkId === checkId)
        .slice(-limit)
        .map(({ role, content, tried = null }) => ({ role, content, tried }));
    },
  };
}
