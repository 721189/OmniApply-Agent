import { afterAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { runPgMigrations } from '../server/migrations';

const databaseUrl = process.env.DATABASE_URL;
const postgresConfigured = Boolean(
  databaseUrl && (databaseUrl.startsWith('postgres://') || databaseUrl.startsWith('postgresql://'))
);
// Keep the test file safe in the regular SQLite suite: PostgreSQL-only cases
// are skipped unless the job explicitly provides a PostgreSQL DATABASE_URL.
const pool = new Pool({
  connectionString: postgresConfigured ? databaseUrl! : 'postgresql://postgres:postgres@127.0.0.1:5432/omniapply_test',
  max: 4,
});
const postgresDescribe = postgresConfigured ? describe : describe.skip;

afterAll(async () => {
  await pool.end();
});

postgresDescribe('PostgreSQL migration and tenant-isolation integration', () => {
  it('serializes concurrent migration runners and records each migration exactly once', async () => {
    await Promise.all([
      runPgMigrations(pool),
      runPgMigrations(pool),
    ]);

    const applied = await pool.query(
      'SELECT version, name FROM schema_migrations ORDER BY version ASC'
    );
    expect(applied.rows.length).toBeGreaterThanOrEqual(8);
    expect(new Set(applied.rows.map((row) => Number(row.version))).size).toBe(applied.rows.length);
    expect(applied.rows.some((row) => Number(row.version) === 7 && row.name === '007_task_owner_isolation')).toBe(true);
    expect(applied.rows.some((row) => Number(row.version) === 8 && row.name === '008_durable_background_jobs')).toBe(true);

    const queueTable = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'background_jobs'"
    );
    expect(queueTable.rowCount).toBe(1);
    const workerTable = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'background_workers'"
    );
    expect(workerTable.rowCount).toBe(1);

    const taskColumn = await pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'agent_tasks' AND column_name = 'user_id'"
    );
    expect(taskColumn.rowCount).toBe(1);
  });

  it('does not let a competing account claim an existing task ID', async () => {
    const taskId = `pg-tenant-race-${randomUUID()}`;
    try {
      const ownerInsert = await pool.query(
        `INSERT INTO agent_tasks (task_id, user_id, type, status, data_json, created_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, NOW(), NULL)
         ON CONFLICT(task_id) DO UPDATE SET
           type = EXCLUDED.type,
           status = EXCLUDED.status,
           data_json = EXCLUDED.data_json,
           created_at = EXCLUDED.created_at,
           completed_at = EXCLUDED.completed_at
         WHERE agent_tasks.user_id = EXCLUDED.user_id`,
        [taskId, 'account-owner-a', 'analysis', 'queued', JSON.stringify({ userId: 'account-owner-a' })]
      );
      expect(ownerInsert.rowCount).toBe(1);

      const attackerClaim = await pool.query(
        `INSERT INTO agent_tasks (task_id, user_id, type, status, data_json, created_at, completed_at)
         VALUES ($1, $2, $3, $4, $5, NOW(), NULL)
         ON CONFLICT(task_id) DO UPDATE SET
           type = EXCLUDED.type,
           status = EXCLUDED.status,
           data_json = EXCLUDED.data_json,
           created_at = EXCLUDED.created_at,
           completed_at = EXCLUDED.completed_at
         WHERE agent_tasks.user_id = EXCLUDED.user_id`,
        [taskId, 'account-owner-b', 'analysis', 'running', JSON.stringify({ userId: 'account-owner-b' })]
      );
      expect(attackerClaim.rowCount).toBe(0);

      const persisted = await pool.query(
        'SELECT user_id, status FROM agent_tasks WHERE task_id = $1',
        [taskId]
      );
      expect(persisted.rows[0]).toEqual({ user_id: 'account-owner-a', status: 'queued' });
    } finally {
      await pool.query('DELETE FROM agent_tasks WHERE task_id = $1', [taskId]);
    }
  });
});
