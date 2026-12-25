const SCHEMA = [
  `create table if not exists qci_checks (
    id text primary key,
    visitor text not null,
    case_id text not null,
    title text not null,
    stage text not null,
    gate text not null,
    failed integer not null,
    parent_id text unique references qci_checks(id) on delete cascade,
    body jsonb not null,
    explanation jsonb,
    created_at timestamptz not null
  )`,
  'create index if not exists qci_checks_visitor on qci_checks (visitor, created_at desc)',
  `create table if not exists qci_findings (
    check_id text not null references qci_checks(id) on delete cascade,
    rule text not null,
    status text not null,
    summary text not null,
    primary key (check_id, rule)
  )`,
  `create table if not exists qci_approvals (
    check_id text not null references qci_checks(id) on delete cascade,
    role text not null,
    decision text not null,
    reason text,
    decided_at timestamptz not null,
    primary key (check_id, role)
  )`,
  `create table if not exists qci_messages (
    id bigserial primary key,
    visitor text not null,
    check_id text,
    role text not null,
    content text not null,
    created_at timestamptz not null default now()
  )`,
  'alter table qci_messages add column if not exists tried jsonb',
  'create index if not exists qci_messages_visitor on qci_messages (visitor, check_id, id desc)',
  `create table if not exists qci_drafts (
    id text primary key,
    visitor text not null,
    body jsonb not null,
    created_at timestamptz not null default now()
  )`,
];

const iso = (value) => new Date(value).toISOString();
const summaryOf = (row) => ({
  id: row.id, caseId: row.case_id, title: row.title, stage: row.stage, gate: row.gate, failed: row.failed, createdAt: iso(row.created_at),
});

export async function createPgStore(query, close = async () => {}) {
  for (const statement of SCHEMA) await query(statement);

  async function approvalsOf(checkId) {
    const { rows } = await query('select role, decision, reason, decided_at from qci_approvals where check_id = $1 order by decided_at', [checkId]);
    return rows.map((row) => ({ role: row.role, decision: row.decision, reason: row.reason, at: iso(row.decided_at) }));
  }

  async function load(where, params) {
    const { rows } = await query(`select id, body, explanation from qci_checks where ${where}`, params);
    if (!rows.length) return null;
    const [{ id, body, explanation }] = rows;
    return { ...body, check: { ...body.check, approvals: await approvalsOf(id) }, explanation };
  }

  return {
    kind: 'pg',
    close,

    async saveDraft(visitor, draft) {
      await query("delete from qci_drafts where created_at < now() - interval '1 day'");
      await query('insert into qci_drafts (id, visitor, body) values ($1, $2, $3)', [draft.id, visitor, JSON.stringify(draft)]);
    },

    async getDraft(visitor, id) {
      const { rows } = await query('select body from qci_drafts where id = $1 and visitor = $2', [id, visitor]);
      return rows[0]?.body ?? null;
    },

    async saveCheck(visitor, { check, case: caseData, sources }) {
      const { approvals, ...stored } = check;
      const failed = check.rules.filter((item) => item.status !== 'PASS').length;
      const findings = check.rules.map(({ rule, status, summary }) => ({ rule, status, summary }));
      const { rows } = await query(
        `with saved as (
          insert into qci_checks (id, visitor, case_id, title, stage, gate, failed, parent_id, body, created_at)
          values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          on conflict (parent_id) do nothing returning id
        ), listed as (
          insert into qci_findings (check_id, rule, status, summary)
          select saved.id, item.rule, item.status, item.summary
          from saved, jsonb_to_recordset($11::jsonb) as item(rule text, status text, summary text)
        )
        select id from saved`,
        [check.id, visitor, check.caseId, check.title, check.stage, check.gate, failed, check.parentId,
          JSON.stringify({ check: stored, case: caseData, sources }), check.createdAt, JSON.stringify(findings)],
      );
      return rows.length > 0;
    },

    getCheck: (visitor, id) => load('id = $1 and visitor = $2', [id, visitor]),
    findNext: (visitor, parentId) => load('parent_id = $1 and visitor = $2', [parentId, visitor]),

    async listChecks(visitor, limit = 50) {
      const { rows } = await query(
        'select id, case_id, title, stage, gate, failed, created_at from qci_checks where visitor = $1 order by created_at desc limit $2',
        [visitor, limit],
      );
      return rows.map(summaryOf);
    },

    async saveApproval(checkId, { role, decision, reason = null, at }) {
      await query(
        `insert into qci_approvals (check_id, role, decision, reason, decided_at) values ($1, $2, $3, $4, $5)
         on conflict (check_id, role) do update set decision = excluded.decision, reason = excluded.reason, decided_at = excluded.decided_at`,
        [checkId, role, decision, reason, at],
      );
      return approvalsOf(checkId);
    },

    // 方案一改，之前的确认就作废。
    async saveResolution(checkId, resolution) {
      await query(
        `with cleared as (delete from qci_approvals where check_id = $1)
         update qci_checks set body = jsonb_set(body, '{check,resolution}', $2::jsonb) where id = $1`,
        [checkId, JSON.stringify(resolution)],
      );
    },

    async saveExplanation(checkId, explanation) {
      await query('update qci_checks set explanation = $2 where id = $1', [checkId, JSON.stringify(explanation)]);
    },

    async addMessage(visitor, checkId, { role, content, tried = null }) {
      await query('insert into qci_messages (visitor, check_id, role, content, tried) values ($1, $2, $3, $4, $5)', [visitor, checkId, role, content, tried && JSON.stringify(tried)]);
    },

    async listMessages(visitor, checkId, limit) {
      const { rows } = await query(
        'select role, content, tried from qci_messages where visitor = $1 and check_id is not distinct from $2 order by id desc limit $3',
        [visitor, checkId, limit],
      );
      return rows.reverse();
    },
  };
}

export async function connectPg(url) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 8000 });
  pool.on('error', (error) => console.error('数据库连接断开', error.message));
  try {
    return await createPgStore((text, params) => pool.query(text, params), () => pool.end());
  } catch (error) {
    await pool.end();
    throw error;
  }
}
