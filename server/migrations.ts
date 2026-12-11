import { Pool } from 'pg';
import { Database as SqlJsDatabase } from 'sql.js';

export interface MigrationRecord {
  version: number;
  name: string;
  appliedAt: string;
}

export interface MigrationDefinition {
  version: number;
  name: string;
  pgUp: string;
  sqliteUp: string[];
}

export const MIGRATIONS: MigrationDefinition[] = [
  {
    version: 1,
    name: '001_initial_core_schema',
    pgUp: `
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(255) PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        is_verified INT NOT NULL DEFAULT 0,
        title VARCHAR(255),
        location VARCHAR(255),
        avatar_url TEXT,
        verification_code VARCHAR(255),
        verification_code_expires_at TIMESTAMPTZ,
        token_version INT NOT NULL DEFAULT 1,
        password_hash TEXT,
        password_salt TEXT,
        saved_urls TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS user_tokens (
        token VARCHAR(512) PRIMARY KEY,
        user_id VARCHAR(255) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS candidate_analyses (
        user_id VARCHAR(255) PRIMARY KEY,
        full_name VARCHAR(255) NOT NULL,
        data_json TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS job_applications (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255) NOT NULL,
        job_title VARCHAR(255) NOT NULL,
        company_name VARCHAR(255) NOT NULL,
        target_platform VARCHAR(255) NOT NULL,
        status VARCHAR(255) NOT NULL,
        data_json TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS agent_tasks (
        task_id VARCHAR(255) PRIMARY KEY,
        type VARCHAR(255) NOT NULL,
        status VARCHAR(255) NOT NULL,
        data_json TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255) NOT NULL,
        sender VARCHAR(255) NOT NULL,
        text TEXT NOT NULL,
        topic VARCHAR(255),
        referenced_job_id VARCHAR(255),
        timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id VARCHAR(255) PRIMARY KEY,
        user_id VARCHAR(255) NOT NULL,
        action VARCHAR(255) NOT NULL,
        category VARCHAR(255) NOT NULL,
        details TEXT NOT NULL,
        ip_address VARCHAR(255),
        meta_json TEXT,
        timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `,
    sqliteUp: [
      `CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        is_verified INTEGER NOT NULL DEFAULT 0,
        title TEXT,
        location TEXT,
        avatar_url TEXT,
        verification_code TEXT,
        verification_code_expires_at TEXT,
        token_version INTEGER NOT NULL DEFAULT 1,
        password_hash TEXT,
        password_salt TEXT,
        saved_urls TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS user_tokens (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS candidate_analyses (
        user_id TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS job_applications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        job_title TEXT NOT NULL,
        company_name TEXT NOT NULL,
        target_platform TEXT NOT NULL,
        status TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS agent_tasks (
        task_id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        data_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        completed_at TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        text TEXT NOT NULL,
        topic TEXT,
        referenced_job_id TEXT,
        timestamp TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      `CREATE TABLE IF NOT EXISTS activity_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        action TEXT NOT NULL,
        category TEXT NOT NULL,
        details TEXT NOT NULL,
        ip_address TEXT,
        meta_json TEXT,
        timestamp TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
    ],
  },
  {
    version: 2,
    name: '002_performance_indexes',
    pgUp: `
      CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
      CREATE INDEX IF NOT EXISTS idx_user_tokens_user_id ON user_tokens(user_id);
      CREATE INDEX IF NOT EXISTS idx_jobs_user_id ON job_applications(user_id);
      CREATE INDEX IF NOT EXISTS idx_chat_user_id ON chat_messages(user_id);
      CREATE INDEX IF NOT EXISTS idx_logs_user_id ON activity_logs(user_id);
    `,
    sqliteUp: [
      `CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`,
      `CREATE INDEX IF NOT EXISTS idx_user_tokens_user_id ON user_tokens(user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_jobs_user_id ON job_applications(user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_chat_user_id ON chat_messages(user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_logs_user_id ON activity_logs(user_id)`,
    ],
  },
  {
    version: 3,
    name: '003_timestamptz_and_security_columns',
    pgUp: `
      ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_code_expires_at TIMESTAMPTZ;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;

      DO $$ BEGIN
        BEGIN
          ALTER TABLE users ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
        BEGIN
          ALTER TABLE user_tokens ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
        BEGIN
          ALTER TABLE candidate_analyses ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
        BEGIN
          ALTER TABLE job_applications ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
        BEGIN
          ALTER TABLE job_applications ALTER COLUMN updated_at TYPE TIMESTAMPTZ USING updated_at::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
        BEGIN
          ALTER TABLE agent_tasks ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
        BEGIN
          ALTER TABLE agent_tasks ALTER COLUMN completed_at TYPE TIMESTAMPTZ USING completed_at::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
        BEGIN
          ALTER TABLE chat_messages ALTER COLUMN timestamp TYPE TIMESTAMPTZ USING timestamp::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
        BEGIN
          ALTER TABLE activity_logs ALTER COLUMN timestamp TYPE TIMESTAMPTZ USING timestamp::timestamptz;
        EXCEPTION WHEN others THEN NULL; END;
      END $$;
    `,
    sqliteUp: [
      `CREATE TABLE IF NOT EXISTS _schema_v3_check (id INTEGER PRIMARY KEY)`,
    ],
  },
  {
    version: 4,
    name: '004_subscription_billing_tiers',
    pgUp: `
      ALTER TABLE users ADD COLUMN IF NOT EXISTS tier VARCHAR(64) NOT NULL DEFAULT 'free';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id VARCHAR(255);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_subscription_id VARCHAR(255);
      ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_status VARCHAR(64) DEFAULT 'active';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_expires_at TIMESTAMPTZ;
    `,
    sqliteUp: [
      `ALTER TABLE users ADD COLUMN tier TEXT DEFAULT 'free'`,
      `ALTER TABLE users ADD COLUMN stripe_customer_id TEXT`,
      `ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT`,
      `ALTER TABLE users ADD COLUMN subscription_status TEXT DEFAULT 'active'`,
      `ALTER TABLE users ADD COLUMN subscription_expires_at TEXT`,
    ],
  },
  {
    version: 5,
    name: '005_durable_payment_ledger',
    pgUp: `
      CREATE TABLE IF NOT EXISTS payment_orders (
        id UUID PRIMARY KEY,
        user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider VARCHAR(32) NOT NULL CHECK (provider = 'razorpay'),
        provider_order_id VARCHAR(255) UNIQUE,
        receipt VARCHAR(64) NOT NULL UNIQUE,
        plan_id VARCHAR(64) NOT NULL CHECK (plan_id IN ('pro', 'executive')),
        billing_cycle VARCHAR(16) NOT NULL CHECK (billing_cycle IN ('monthly', 'quarterly')),
        amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
        currency VARCHAR(3) NOT NULL CHECK (currency IN ('INR', 'USD')),
        status VARCHAR(24) NOT NULL CHECK (status IN ('creating', 'created', 'authorized', 'captured', 'failed', 'expired', 'refunded', 'disputed')),
        provider_payment_id VARCHAR(255) UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        captured_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created ON payment_orders(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_payment_orders_status_expiry ON payment_orders(status, expires_at);
      CREATE TABLE IF NOT EXISTS payment_webhook_events (
        id UUID PRIMARY KEY,
        provider VARCHAR(32) NOT NULL CHECK (provider = 'razorpay'),
        provider_event_id VARCHAR(255) NOT NULL UNIQUE,
        event_type VARCHAR(128) NOT NULL,
        payment_order_id UUID REFERENCES payment_orders(id) ON DELETE SET NULL,
        payload_sha256 CHAR(64) NOT NULL,
        processing_status VARCHAR(24) NOT NULL CHECK (processing_status IN ('received', 'processed', 'ignored', 'failed')),
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        processed_at TIMESTAMPTZ,
        failure_code VARCHAR(64)
      );
      CREATE INDEX IF NOT EXISTS idx_payment_events_order ON payment_webhook_events(payment_order_id, received_at DESC);
    `,
    sqliteUp: [
      `CREATE TABLE IF NOT EXISTS payment_orders (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider = 'razorpay'),
        provider_order_id TEXT UNIQUE,
        receipt TEXT NOT NULL UNIQUE,
        plan_id TEXT NOT NULL CHECK (plan_id IN ('pro', 'executive')),
        billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('monthly', 'quarterly')),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD')),
        status TEXT NOT NULL CHECK (status IN ('creating', 'created', 'authorized', 'captured', 'failed', 'expired', 'refunded', 'disputed')),
        provider_payment_id TEXT UNIQUE,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at TEXT NOT NULL,
        captured_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created ON payment_orders(user_id, created_at DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_payment_orders_status_expiry ON payment_orders(status, expires_at)`,
      `CREATE TABLE IF NOT EXISTS payment_webhook_events (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL CHECK (provider = 'razorpay'),
        provider_event_id TEXT NOT NULL UNIQUE,
        event_type TEXT NOT NULL,
        payment_order_id TEXT REFERENCES payment_orders(id) ON DELETE SET NULL,
        payload_sha256 TEXT NOT NULL,
        processing_status TEXT NOT NULL CHECK (processing_status IN ('received', 'processed', 'ignored', 'failed')),
        received_at TEXT NOT NULL DEFAULT (datetime('now')),
        processed_at TEXT,
        failure_code TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_payment_events_order ON payment_webhook_events(payment_order_id, received_at DESC)`,
    ],
  },
  {
    version: 6,
    name: '006_subscription_payment_provenance',
    pgUp: `
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS subscription_payment_order_id UUID
        REFERENCES payment_orders(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_users_subscription_payment_order
        ON users(subscription_payment_order_id);
    `,
    sqliteUp: [
      `ALTER TABLE users ADD COLUMN subscription_payment_order_id TEXT REFERENCES payment_orders(id) ON DELETE SET NULL`,
      `CREATE INDEX IF NOT EXISTS idx_users_subscription_payment_order ON users(subscription_payment_order_id)`,
    ],
  },
  {
    version: 7,
    name: '007_task_owner_isolation',
    pgUp: `
      ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS user_id VARCHAR(255);
      UPDATE agent_tasks
      SET user_id = NULLIF(data_json::jsonb->>'userId', '')
      WHERE user_id IS NULL;
      CREATE INDEX IF NOT EXISTS idx_agent_tasks_user_created
        ON agent_tasks(user_id, created_at DESC);
    `,
    sqliteUp: [
      `ALTER TABLE agent_tasks ADD COLUMN user_id TEXT`,
      `UPDATE agent_tasks SET user_id = NULLIF(json_extract(data_json, '$.userId'), '') WHERE user_id IS NULL`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tasks_user_created ON agent_tasks(user_id, created_at DESC)`,
    ],
  },
  {
    version: 8,
    name: '008_durable_background_jobs',
    pgUp: `
      CREATE TABLE IF NOT EXISTS background_jobs (
        task_id VARCHAR(255) PRIMARY KEY REFERENCES agent_tasks(task_id) ON DELETE CASCADE,
        user_id VARCHAR(255) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        job_type VARCHAR(64) NOT NULL CHECK (job_type IN ('profile_analysis', 'application_generation')),
        payload_json TEXT NOT NULL,
        status VARCHAR(32) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'dead_letter')),
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
        available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        locked_at TIMESTAMPTZ,
        heartbeat_at TIMESTAMPTZ,
        locked_by VARCHAR(255),
        last_error TEXT,
        idempotency_key VARCHAR(255),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        completed_at TIMESTAMPTZ,
        dead_lettered_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_background_jobs_claim
        ON background_jobs(status, available_at, created_at);
      CREATE INDEX IF NOT EXISTS idx_background_jobs_user_created
        ON background_jobs(user_id, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_background_jobs_idempotency
        ON background_jobs(user_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;
      CREATE TABLE IF NOT EXISTS background_workers (
        worker_id VARCHAR(255) PRIMARY KEY,
        hostname VARCHAR(255) NOT NULL,
        process_id INTEGER NOT NULL,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        current_task_id VARCHAR(255),
        last_job_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_background_workers_heartbeat
        ON background_workers(heartbeat_at DESC);
    `,
    sqliteUp: [
      `CREATE TABLE IF NOT EXISTS background_jobs (
        task_id TEXT PRIMARY KEY REFERENCES agent_tasks(task_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        job_type TEXT NOT NULL CHECK (job_type IN ('profile_analysis', 'application_generation')),
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'dead_letter')),
        attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
        max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
        available_at TEXT NOT NULL DEFAULT (datetime('now')),
        locked_at TEXT,
        heartbeat_at TEXT,
        locked_by TEXT,
        last_error TEXT,
        idempotency_key TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        completed_at TEXT,
        dead_lettered_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_background_jobs_claim ON background_jobs(status, available_at, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_background_jobs_user_created ON background_jobs(user_id, created_at DESC)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_background_jobs_idempotency ON background_jobs(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
      `CREATE TABLE IF NOT EXISTS background_workers (
        worker_id TEXT PRIMARY KEY,
        hostname TEXT NOT NULL,
        process_id INTEGER NOT NULL,
        started_at TEXT NOT NULL DEFAULT (datetime('now')),
        heartbeat_at TEXT NOT NULL DEFAULT (datetime('now')),
        current_task_id TEXT,
        last_job_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_background_workers_heartbeat ON background_workers(heartbeat_at DESC)`,
    ],
  },
];

 /**
 * Executes migrations for PostgreSQL with transactional integrity and version tracking.
 */
export async function runPgMigrations(pool: Pool): Promise<MigrationRecord[]> {
  const client = await pool.connect();
  // Session-scoped lock serializes schema creation and migration-version reads
  // across app instances and concurrent test workers using the same database.
  const migrationLockId = '741852963';
  let lockAcquired = false;
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [migrationLockId.toString()]);
    lockAcquired = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existingRes = await client.query('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC;');
    const appliedVersions = new Set<number>(existingRes.rows.map((r: any) => Number(r.version)));

    const applied: MigrationRecord[] = [];

    for (const mig of MIGRATIONS) {
      if (!appliedVersions.has(mig.version)) {
        await client.query('BEGIN');
        try {
          await client.query(mig.pgUp);
          await client.query(
            'INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, NOW()) ON CONFLICT (version) DO NOTHING;',
            [mig.version, mig.name]
          );
          await client.query('COMMIT');
          applied.push({
            version: mig.version,
            name: mig.name,
            appliedAt: new Date().toISOString(),
          });
          console.log(`[Migrations] Applied PostgreSQL migration v${mig.version}: ${mig.name}`);
        } catch (err) {
          await client.query('ROLLBACK');
          throw new Error(`Failed to apply migration v${mig.version} (${mig.name}): ${err}`);
        }
      }
    }

    return applied;
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [migrationLockId.toString()]);
      } catch (unlockError) {
        console.error('[Migrations] Failed to release PostgreSQL migration advisory lock:', unlockError);
      }
    }
    client.release();
  }
}

/**
 * Executes migrations for SQLite WASM with version tracking.
 */
export function runSqliteMigrations(db: SqlJsDatabase): MigrationRecord[] {
  db.run(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const appliedVersions = new Set<number>();
  try {
    const stmt = db.prepare('SELECT version FROM schema_migrations');
    while (stmt.step()) {
      const row = stmt.getAsObject();
      appliedVersions.add(Number(row.version));
    }
    stmt.free();
  } catch {}

  const applied: MigrationRecord[] = [];

  for (const mig of MIGRATIONS) {
    if (!appliedVersions.has(mig.version)) {
      for (const statement of mig.sqliteUp) {
        try {
          db.run(statement);
        } catch (e: any) {
          // Older migrations contain legacy ALTER TABLE statements that may
          // already have been applied outside version tracking. New durable
          // payment migrations must fail closed instead of recording a partial
          // schema as successfully applied.
          if (mig.version >= 5) {
            throw new Error(`Failed to apply SQLite migration v${mig.version} (${mig.name}): ${e?.message || e}`);
          }
          console.info(`[Migrations] SQLite statement notice in v${mig.version}:`, e?.message || e);
        }
      }
      db.run('INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, datetime(\'now\'))', [
        mig.version,
        mig.name,
      ]);
      applied.push({
        version: mig.version,
        name: mig.name,
        appliedAt: new Date().toISOString(),
      });
      console.log(`[Migrations] Applied SQLite migration v${mig.version}: ${mig.name}`);
    }
  }

  return applied;
}

/**
 * Query current applied migration versions
 */
export async function getMigrationStatus(pool: Pool | null, sqliteDb: SqlJsDatabase | null): Promise<MigrationRecord[]> {
  if (pool) {
    try {
      const res = await pool.query('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC;');
      return res.rows.map((r: any) => ({
        version: Number(r.version),
        name: r.name,
        appliedAt: new Date(r.applied_at).toISOString(),
      }));
    } catch {
      return [];
    }
  }

  if (sqliteDb) {
    try {
      const records: MigrationRecord[] = [];
      const stmt = sqliteDb.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC');
      while (stmt.step()) {
        const row = stmt.getAsObject();
        records.push({
          version: Number(row.version),
          name: String(row.name),
          appliedAt: String(row.applied_at),
        });
      }
      stmt.free();
      return records;
    } catch {
      return [];
    }
  }

  return [];
}
