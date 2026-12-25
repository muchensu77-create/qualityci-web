import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createFileStore } from '../src/server/store/file.js';
import { findDatabaseUrl, openStore } from '../src/server/store/index.js';
import { createPgStore } from '../src/server/store/pg.js';

async function openPg() {
  const db = new PGlite();
  const store = await createPgStore((text, params) => db.query(text, params), () => db.close());
  await createPgStore((text, params) => db.query(text, params));
  return store;
}

const openFile = async () => createFileStore(await mkdtemp(join(tmpdir(), 'qualityci-')));

function record(id, { parentId = null, createdAt = '2026-12-19T01:00:00.000Z' } = {}) {
  const rules = [{ rule: 'R001', status: 'PASS', summary: '有' }, { rule: 'R002', status: 'CONTRADICTED', summary: '上限不一致' }];
  return {
    check: { id, caseId: 'M001', title: '焊渣', stage: 'before', gate: 'BLOCK', rules, approvals: [], parentId, createdAt },
    case: { case_id: 'M001' },
    sources: { SOP: { name: 'sop.csv', lines: ['版本,A'] } },
  };
}

for (const [name, open] of [['PostgreSQL', openPg], ['本地文件', openFile]]) {
  describe(name, () => {
    let store;
    before(async () => { store = await open(); });
    after(() => store.close());

    test('核对记录只有本人看得到，按时间倒序', async () => {
      assert.equal(await store.saveCheck('甲', record('c1')), true);
      await store.saveCheck('甲', record('c2', { createdAt: '2026-12-19T02:00:00.000Z' }));
      const saved = await store.getCheck('甲', 'c1');
      assert.deepEqual(saved.check, record('c1').check);
      assert.deepEqual(saved.sources, record('c1').sources);
      assert.equal(await store.getCheck('乙', 'c1'), null);
      assert.deepEqual((await store.listChecks('甲')).map((item) => [item.id, item.failed]), [['c2', 1], ['c1', 1]]);
      assert.deepEqual(await store.listChecks('乙'), []);
    });

    test('同一位负责人改主意时只留最后一次', async () => {
      await store.saveApproval('c1', { role: 'QUALITY_MANAGER', decision: 'REJECTED', reason: '日期不对', at: '2026-12-19T03:00:00.000Z' });
      assert.equal((await store.getCheck('甲', 'c1')).check.approvals[0].reason, '日期不对');
      const approvals = await store.saveApproval('c1', { role: 'QUALITY_MANAGER', decision: 'APPROVED', at: '2026-12-19T03:01:00.000Z' });
      assert.deepEqual(approvals, [{ role: 'QUALITY_MANAGER', decision: 'APPROVED', reason: null, at: '2026-12-19T03:01:00.000Z' }]);
      assert.deepEqual((await store.getCheck('甲', 'c1')).check.approvals, approvals);
    });

    test('换了方案，之前的确认作废', async () => {
      await store.saveResolution('c1', { id: 'RES-1', changes: [] });
      const { check } = await store.getCheck('甲', 'c1');
      assert.deepEqual([check.resolution, check.approvals], [{ id: 'RES-1', changes: [] }, []]);
    });

    test('一条记录只复跑一次', async () => {
      assert.equal(await store.saveCheck('甲', record('n1', { parentId: 'c1' })), true);
      assert.equal(await store.saveCheck('甲', record('n2', { parentId: 'c1' })), false);
      assert.equal((await store.findNext('甲', 'c1')).check.id, 'n1');
      assert.equal(await store.findNext('甲', 'c2'), null);
    });

    test('草稿、说明和问答', async () => {
      await store.saveDraft('甲', { id: 'd1', case: { case_id: 'X' }, sources: {} });
      assert.equal((await store.getDraft('甲', 'd1')).case.case_id, 'X');
      assert.equal(await store.getDraft('乙', 'd1'), null);
      await store.saveExplanation('c1', { text: '上限写错了', by: 'code', ms: 1.5 });
      assert.deepEqual((await store.getCheck('甲', 'c1')).explanation, { text: '上限写错了', by: 'code', ms: 1.5 });
      for (let i = 0; i < 4; i += 1) await store.addMessage('甲', 'c1', { role: 'user', content: String(i) });
      await store.addMessage('甲', null, { role: 'user', content: '无记录' });
      await store.addMessage('甲', 'c9', { role: 'assistant', content: '改完了', tried: [{ path: 'event.revision', value: null }] });
      assert.deepEqual(await store.listMessages('甲', 'c9', 5), [{ role: 'assistant', content: '改完了', tried: [{ path: 'event.revision', value: null }] }]);
      assert.deepEqual((await store.listMessages('甲', 'c1', 2)).map((item) => item.content), ['2', '3']);
      assert.deepEqual((await store.listMessages('甲', null, 5)).map((item) => item.content), ['无记录']);
    });
  });
}

test('本地文件重开后记录还在', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'qualityci-'));
  const first = await createFileStore(directory);
  await Promise.all([first.saveCheck('甲', record('c1')), first.saveCheck('甲', record('c2'))]);
  assert.equal(Object.keys(JSON.parse(await readFile(join(directory, 'store.json'), 'utf8')).checks).length, 2);
  assert.equal((await (await createFileStore(directory)).getCheck('甲', 'c2')).check.id, 'c2');
});

test('数据库一时连不上先用本机文件，连上后换过去', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'qualityci-'));
  let calls = 0;
  const connect = async () => {
    calls += 1;
    if (calls < 4) throw new Error('拒绝连接');
    return { kind: 'pg', close: async () => {} };
  };
  const store = await openStore({ env: { PGDATABASE_URL: 'postgres://x' }, directory, connect, waits: [1, 1], interval: 5 });
  assert.equal(store.kind, 'file');
  for (let i = 0; i < 200 && store.kind === 'file'; i += 1) await new Promise((resolve) => { setTimeout(resolve, 5); });
  assert.equal(store.kind, 'pg');
  await store.close();
});

test('数据库地址：先看环境变量，在扣子上再问 SDK，问不到就不用数据库', async () => {
  const sdk = (ask) => async () => ({ getOrEnsureDatabaseUrl: ask });
  const never = async () => { throw new Error('不该加载 SDK'); };
  assert.equal(await findDatabaseUrl({ PGDATABASE_URL: 'postgres://a', COZE_PROJECT_ENV: 'DEV' }, never), 'postgres://a');
  assert.equal(await findDatabaseUrl({}, never), null);
  assert.equal(await findDatabaseUrl({ COZE_WORKLOAD_IDENTITY_API_KEY: 'k' }, sdk(async () => 'postgresql://b')), 'postgresql://b');
  assert.equal(await findDatabaseUrl({ COZE_PROJECT_ENV: 'PROD' }, sdk(async () => { throw new Error('Database URL not configured.'); })), null);
});
