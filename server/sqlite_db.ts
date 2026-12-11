import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { 
  runPgMigrations, 
  runSqliteMigrations, 
  getMigrationStatus, 
  MigrationRecord 
} from './migrations';

const dirName = typeof __dirname !== 'undefined' 
  ? __dirname 
  : (typeof process !== 'undefined' ? process.cwd() : '.');

import { 
  UserAccount, 
  CandidateAnalysis, 
  JobApplication, 
  AgentTask, 
  ProfileUrls, 
  ChatMessage, 
  ActivityLog 
} from '../src/types';
import { 
  hashPassword, 
  verifyPassword, 
  needsPasswordRehash, 
  generateSignedToken, 
  verifySignedToken,
  generateSecureVerificationCode,
  verifySecureCode
} from './services/auth';

export interface StoredUser extends UserAccount {
  passwordHash?: string;
  passwordSalt?: string;
  savedUrls?: ProfileUrls;
  subscriptionPaymentOrderId?: string;
}

// Support external PostgreSQL database (e.g. Vercel Postgres, Neon, Supabase, Cloud SQL) or local SQLite WASM
function isPostgresConnectionString(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  return trimmed.startsWith('postgres://') || trimmed.startsWith('postgresql://');
}

const requiresPostgres = process.env.NODE_ENV === 'production' || !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME;

const rawDbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const POSTGRES_URL = isPostgresConnectionString(rawDbUrl) ? rawDbUrl!.trim() : null;
let pgPool: Pool | null = null;

if (POSTGRES_URL) {
  try {
    const maxConn = process.env.PG_MAX_CONNECTIONS 
      ? parseInt(process.env.PG_MAX_CONNECTIONS, 10) 
      : 10;

    pgPool = new Pool({
      connectionString: POSTGRES_URL,
      ssl: requiresPostgres || POSTGRES_URL.includes('sslmode=') ? { rejectUnauthorized: true } : false,
      max: maxConn,
      allowExitOnIdle: true,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 5000,
      statement_timeout: 10000,
      query_timeout: 10000,
    });
    pgPool.on('error', (err) => {
      console.warn('[Database] PostgreSQL pool background warning:', err.message || err);
    });
    console.log(`[Database] Configured external PostgreSQL pool (max: ${maxConn}, allowExitOnIdle: true).`);
  } catch (err) {
    console.error('[Database] Failed to configure PostgreSQL pool:', err);
    pgPool = null;
  }
} else {
  console.log('[Database] Initializing embedded SQLite WASM storage engine (persistent at data/omniapply.db).');
}

export interface HealthProbeResult {
  status: 'healthy' | 'degraded' | 'unhealthy';
  engine: 'PostgreSQL' | 'SQLite WASM';
  durable: boolean;
  latencyMs: number;
  serverTime?: string;
  error?: string;
}

export async function probeDatabaseHealth(): Promise<HealthProbeResult> {
  const start = Date.now();
  const isProd = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;

  if (pgPool) {
    try {
      const res = await pgPool.query('SELECT 1 as ok, NOW() as server_time;');
      const latencyMs = Date.now() - start;
      const serverTime = res.rows[0]?.server_time 
        ? new Date(res.rows[0].server_time).toISOString() 
        : new Date().toISOString();
      return {
        status: 'healthy',
        engine: 'PostgreSQL',
        durable: true,
        latencyMs,
        serverTime,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - start;
      return {
        status: 'unhealthy',
        engine: 'PostgreSQL',
        durable: false,
        latencyMs,
        error: err?.message || String(err),
      };
    }
  }

  // SQLite WASM fallback
  try {
    await getDb();
    if (!dbInstance) {
      throw new Error('SQLite database instance uninitialized');
    }
    const stmt = dbInstance.prepare('SELECT 1 as ok;');
    stmt.step();
    stmt.free();
    const latencyMs = Date.now() - start;
    return {
      status: isProd ? 'degraded' : 'healthy',
      engine: 'SQLite WASM',
      durable: false,
      latencyMs,
      serverTime: new Date().toISOString(),
      ...(isProd ? { error: 'Ephemerality advisory: Running embedded SQLite WASM in production/serverless environment without PostgreSQL connection.' } : {})
    };
  } catch (err: any) {
    return {
      status: 'unhealthy',
      engine: 'SQLite WASM',
      durable: false,
      latencyMs: Date.now() - start,
      error: err?.message || String(err),
    };
  }
}

export function getDatabaseStatus() {
  const isServerless = !!(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const isProd = process.env.NODE_ENV === 'production';
  return {
    engine: pgPool ? 'PostgreSQL' : 'SQLite WASM',
    durable: !!pgPool,
    poolActive: !!pgPool,
    mode: pgPool ? 'production-durable' : (isProd || isServerless ? 'unsupported-ephemeral' : 'local-development'),
    warning: (!pgPool && (isProd || isServerless))
      ? 'CRITICAL PERSISTENCE ADVISORY: Serverless/production environment detected without valid PostgreSQL connection.'
      : undefined,
  };
}


// Fallback SQLite WASM persistence path resolution
function getWritableDbPath(): string {
  try {
    const dataDir = process.env.DATA_DIR || path.join(process.cwd(), 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const testFile = path.join(dataDir, `.write_test_${Date.now()}`);
    fs.writeFileSync(testFile, 'ok');
    fs.unlinkSync(testFile);
    return path.join(dataDir, 'omniapply.db');
  } catch {
    if (requiresPostgres) {
      throw new Error('Persistent local storage is unavailable; production requires PostgreSQL.');
    }
    // Local development fallback only.
    const tmpDir = path.join('/tmp', 'omniapply_data');
    if (!fs.existsSync(tmpDir)) {
      try { fs.mkdirSync(tmpDir, { recursive: true }); } catch {}
    }
    return path.join(tmpDir, 'omniapply.db');
  }
}

const DB_PATH = (pgPool || requiresPostgres) ? '' : getWritableDbPath();
let dbInstance: SqlJsDatabase | null = null;
let dbInitPromise: Promise<any> | null = null;

function persistDb() {
  if (pgPool || !dbInstance) return;
  try {
    const data = dbInstance.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(DB_PATH, buffer);
  } catch (err) {
    // Non-blocking catch for read-only filesystem environments
    console.warn('[SQLiteDatabase] Disk persist warning:', err);
  }
}

function convertParamsForPg(sql: string): string {
  let paramIndex = 1;
  return sql.replace(/\?/g, () => `$${paramIndex++}`);
}

async function initSchema() {
  if (requiresPostgres && !pgPool) {
    throw new Error('Production/serverless startup requires a valid PostgreSQL DATABASE_URL; SQLite fallback is prohibited.');
  }

  if (pgPool) {
    try {
      await runPgMigrations(pgPool);
      console.log('[Database] PostgreSQL schema migrations completed successfully.');
      return;
    } catch (pgErr: any) {
      const message = pgErr?.message || String(pgErr);
      // Keep the configured pool intact. Clearing it makes later calls fall
      // through to SQLite with DB_PATH='' and can mask the original PG error.
      console.error('[Database] PostgreSQL initialization/migration failed; refusing SQLite fallback:', message);
      throw new Error(`PostgreSQL initialization failed; refusing to start with SQLite fallback: ${message}`);
    }
  }

  const locateFile = (file: string) => {
    const candidates = [
      path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', file),
      path.join(dirName, '..', 'node_modules', 'sql.js', 'dist', file),
      path.join(dirName, 'node_modules', 'sql.js', 'dist', file),
      path.join('/tmp', file),
    ];
    for (const cand of candidates) {
      if (fs.existsSync(cand)) return cand;
    }
    return candidates[0];
  };

  const SQL = await initSqlJs({ locateFile });
  if (fs.existsSync(DB_PATH)) {
    try {
      const fileBuffer = fs.readFileSync(DB_PATH);
      dbInstance = new SQL.Database(fileBuffer);
    } catch {
      dbInstance = new SQL.Database();
    }
  } else {
    dbInstance = new SQL.Database();
  }

  dbInstance.run('PRAGMA foreign_keys = ON;');
  runSqliteMigrations(dbInstance);

  // Optional local-only demo seed. Disabled unless explicitly enabled in development.
  const stmt = dbInstance.prepare('SELECT * FROM users WHERE email = ?;', ['demo@example.org']);
  const hasDemo = stmt.step();
  stmt.free();

  if (!hasDemo && process.env.NODE_ENV === 'development' && process.env.ENABLE_DEMO_SEED === 'true') {
    const demoPass = hashPassword('demo-secure-pass-2026');
    const now = new Date().toISOString();
    const savedUrls = JSON.stringify({
      linkedin: '',
      github: '',
      leetcode: '',
      substack: '',
      twitter: '',
      portfolio: '',
      resumeText: '',
    });
    dbInstance.run(
      `INSERT OR REPLACE INTO users (id, name, email, is_verified, title, location, avatar_url, verification_code, password_hash, password_salt, saved_urls, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        'usr-demo-local',
        'Demo User',
        'demo@example.org',
        1,
        'Local development demo',
        'Local development only',
        '',
        null,
        demoPass.hash,
        demoPass.salt,
        savedUrls,
        now,
      ]
    );
  }
  persistDb();
  console.log(`[SQLiteDatabase] Relational SQL database initialized cleanly at ${DB_PATH}`);
}

async function getDb(): Promise<any> {
  if (dbInitPromise) return dbInitPromise;
  dbInitPromise = initSchema().catch((err) => {
    console.error('[Database] Schema initialization failed:', err);
    dbInitPromise = null;
    throw err;
  });
  return dbInitPromise;
}

async function runSql(sql: string, params: any[] = []): Promise<{ lastID: number; changes: number }> {
  await getDb();
  if (pgPool) {
    let pgSql = convertParamsForPg(sql);
    // Replace SQLite specific "INSERT OR REPLACE INTO" with Postgres upsert syntax if applicable
    if (pgSql.includes('INSERT OR REPLACE INTO')) {
      pgSql = pgSql.replace('INSERT OR REPLACE INTO', 'INSERT INTO');
      // PostgreSQL requires ON CONFLICT before the statement terminator.
      // SQLite callers include trailing semicolons in their SQL strings.
      pgSql = pgSql.trim().replace(/;+\s*$/, '');
      // Append ON CONFLICT DO UPDATE if matching primary key
      if (pgSql.includes('user_tokens')) {
        pgSql += ' ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, created_at = EXCLUDED.created_at';
      } else if (pgSql.includes('users')) {
        pgSql += ' ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, email=EXCLUDED.email, is_verified=EXCLUDED.is_verified, title=EXCLUDED.title, location=EXCLUDED.location, avatar_url=EXCLUDED.avatar_url, verification_code=EXCLUDED.verification_code, verification_code_expires_at=EXCLUDED.verification_code_expires_at, token_version=EXCLUDED.token_version, password_hash=EXCLUDED.password_hash, password_salt=EXCLUDED.password_salt, saved_urls=EXCLUDED.saved_urls, tier=EXCLUDED.tier, stripe_customer_id=EXCLUDED.stripe_customer_id, stripe_subscription_id=EXCLUDED.stripe_subscription_id, subscription_status=EXCLUDED.subscription_status, subscription_expires_at=EXCLUDED.subscription_expires_at, subscription_payment_order_id=EXCLUDED.subscription_payment_order_id';
      } else if (pgSql.includes('candidate_analyses')) {
        pgSql += ' ON CONFLICT (user_id) DO UPDATE SET full_name=EXCLUDED.full_name, data_json=EXCLUDED.data_json';
      } else if (pgSql.includes('job_applications')) {
        pgSql += ' ON CONFLICT (id) DO UPDATE SET job_title=EXCLUDED.job_title, company_name=EXCLUDED.company_name, target_platform=EXCLUDED.target_platform, status=EXCLUDED.status, data_json=EXCLUDED.data_json, updated_at=EXCLUDED.updated_at';
      } else if (pgSql.includes('agent_tasks')) {
        pgSql += ' ON CONFLICT (task_id) DO UPDATE SET status=EXCLUDED.status, data_json=EXCLUDED.data_json, completed_at=EXCLUDED.completed_at';
      }
    }
    const res = await pgPool.query(pgSql, params);
    return { lastID: 0, changes: res.rowCount || 0 };
  }

  dbInstance!.run(sql, params);
  const changes = dbInstance!.getRowsModified();
  persistDb();
  return { lastID: 0, changes };
}

async function getSql<T = any>(sql: string, params: any[] = []): Promise<T | undefined> {
  await getDb();
  if (pgPool) {
    const pgSql = convertParamsForPg(sql);
    const res = await pgPool.query(pgSql, params);
    return res.rows[0] as T | undefined;
  }

  const stmt = dbInstance!.prepare(sql, params);
  if (stmt.step()) {
    const obj = stmt.getAsObject() as T;
    stmt.free();
    return obj;
  }
  stmt.free();
  return undefined;
}

async function allSql<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  await getDb();
  if (pgPool) {
    const pgSql = convertParamsForPg(sql);
    const res = await pgPool.query(pgSql, params);
    return res.rows as T[];
  }

  const stmt = dbInstance!.prepare(sql, params);
  const rows: T[] = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject() as T);
  }
  stmt.free();
  return rows;
}

export class SQLiteDatabase {
  constructor() {
    getDb().catch((err) => console.error('[SQLiteDatabase] Init error:', err));
  }

  public getDatabaseStatus() {
    return getDatabaseStatus();
  }

  public async initialize(): Promise<void> {
    await getDb();
  }

  public async probeHealth(): Promise<HealthProbeResult> {
    return probeDatabaseHealth();
  }

  public async insertUserRecord(u: StoredUser) {
    await runSql(
      `INSERT INTO users (
        id, name, email, is_verified, title, location, avatar_url,
        verification_code, verification_code_expires_at, token_version,
        password_hash, password_salt, saved_urls, tier, stripe_customer_id,
        stripe_subscription_id, subscription_status, subscription_expires_at, subscription_payment_order_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        email = EXCLUDED.email,
        is_verified = EXCLUDED.is_verified,
        title = EXCLUDED.title,
        location = EXCLUDED.location,
        avatar_url = EXCLUDED.avatar_url,
        verification_code = EXCLUDED.verification_code,
        verification_code_expires_at = EXCLUDED.verification_code_expires_at,
        token_version = EXCLUDED.token_version,
        password_hash = EXCLUDED.password_hash,
        password_salt = EXCLUDED.password_salt,
        saved_urls = EXCLUDED.saved_urls,
        tier = EXCLUDED.tier,
        stripe_customer_id = EXCLUDED.stripe_customer_id,
        stripe_subscription_id = EXCLUDED.stripe_subscription_id,
        subscription_status = EXCLUDED.subscription_status,
        subscription_expires_at = EXCLUDED.subscription_expires_at,
        subscription_payment_order_id = EXCLUDED.subscription_payment_order_id,
        created_at = EXCLUDED.created_at;`,
      [
        u.id,
        u.name,
        u.email.toLowerCase(),
        u.isVerified ? 1 : 0,
        u.title || null,
        u.location || null,
        u.avatarUrl || null,
        u.verificationCode || null,
        u.verificationCodeExpiresAt || null,
        u.tokenVersion || 1,
        u.passwordHash || null,
        u.passwordSalt || null,
        JSON.stringify(u.savedUrls || {}),
        u.tier || 'free',
        u.stripeCustomerId || null,
        u.stripeSubscriptionId || null,
        u.subscriptionStatus || 'active',
        u.subscriptionExpiresAt || null,
        u.subscriptionPaymentOrderId || null,
        u.createdAt || new Date().toISOString(),
      ]
    );
  }

  /**
   * Reserve at most one unexpired, unpaid order per account.
   *
   * PostgreSQL serializes reservations by locking the owning user row;
   * SQLite uses BEGIN IMMEDIATE. The provider network call happens only
   * after this transaction commits, never while holding a database lock.
   */
  async reservePaymentOrderRecord(input: {
    id: string; userId: string; receipt: string; planId: 'pro' | 'executive';
    billingCycle: 'monthly' | 'quarterly'; amountMinor: number; currency: 'INR' | 'USD';
    expiresAt: string;
  }): Promise<{ created: true } | { created: false; expiresAt: string }> {
    await getDb();
    const now = new Date().toISOString();

    // SQLite's sql.js connection is process-local and must not yield while a
    // transaction is open. PostgreSQL uses a dedicated client and row lock.
    if (!pgPool) {
      try {
        dbInstance!.run('BEGIN IMMEDIATE');
        const owner = dbInstance!.prepare(
          'SELECT id FROM users WHERE id = ? AND is_verified = 1',
          [input.userId]
        );
        const verified = owner.step();
        owner.free();
        if (!verified) throw new Error('Verified account not found for payment order reservation');

        dbInstance!.run(
          `UPDATE payment_orders
           SET status = 'expired', updated_at = ?
           WHERE user_id = ? AND status IN ('creating', 'created', 'authorized')
             AND expires_at <= ?`,
          [now, input.userId, now]
        );
        const active = dbInstance!.prepare(
          `SELECT expires_at FROM payment_orders
           WHERE user_id = ? AND status IN ('creating', 'created', 'authorized')
             AND expires_at > ?
           ORDER BY expires_at ASC LIMIT 1`,
          [input.userId, now]
        );
        const existing = active.step()
          ? active.getAsObject() as { expires_at: string }
          : undefined;
        active.free();

        if (existing) {
          dbInstance!.run('ROLLBACK');
          return { created: false, expiresAt: existing.expires_at };
        }

        dbInstance!.run(
          `INSERT INTO payment_orders
            (id, user_id, provider, receipt, plan_id, billing_cycle, amount_minor, currency, status, expires_at)
           VALUES (?, ?, 'razorpay', ?, ?, ?, ?, ?, 'creating', ?)`,
          [input.id, input.userId, input.receipt, input.planId, input.billingCycle,
            input.amountMinor, input.currency, input.expiresAt]
        );
        dbInstance!.run('COMMIT');
        persistDb();
        return { created: true };
      } catch (error) {
        try { dbInstance!.run('ROLLBACK'); } catch {}
        throw error;
      }
    }

    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const owner = await client.query(
        'SELECT id FROM users WHERE id = $1 AND is_verified = 1 FOR UPDATE',
        [input.userId]
      );
      if (owner.rowCount !== 1) throw new Error('Verified account not found for payment order reservation');

      await client.query(
        `UPDATE payment_orders
         SET status = 'expired', updated_at = $1
         WHERE user_id = $2 AND status IN ('creating', 'created', 'authorized')
           AND expires_at <= $1`,
        [now, input.userId]
      );
      const active = await client.query(
        `SELECT expires_at FROM payment_orders
         WHERE user_id = $1 AND status IN ('creating', 'created', 'authorized')
           AND expires_at > $2
         ORDER BY expires_at ASC LIMIT 1`,
        [input.userId, now]
      );
      if (active.rowCount) {
        await client.query('ROLLBACK');
        return { created: false, expiresAt: active.rows[0].expires_at };
      }

      await client.query(
        `INSERT INTO payment_orders
          (id, user_id, provider, receipt, plan_id, billing_cycle, amount_minor, currency, status, expires_at)
         VALUES ($1, $2, 'razorpay', $3, $4, $5, $6, $7, 'creating', $8)`,
        [input.id, input.userId, input.receipt, input.planId, input.billingCycle,
          input.amountMinor, input.currency, input.expiresAt]
      );
      await client.query('COMMIT');
      return { created: true };
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Persist an immutable server-priced payment order before contacting Razorpay.
   */
  async createPaymentOrderRecord(input: {
    id: string; userId: string; receipt: string; planId: 'pro' | 'executive';
    billingCycle: 'monthly' | 'quarterly'; amountMinor: number; currency: 'INR' | 'USD';
    expiresAt: string;
  }): Promise<void> {
    const reservation = await this.reservePaymentOrderRecord(input);
    if (!reservation.created) {
      throw new Error('An unpaid payment order is already active for this account');
    }
  }

  async getPaymentOrderForUser(providerOrderId: string, userId: string): Promise<{
    id: string; user_id: string; provider_order_id: string; plan_id: 'pro' | 'executive';
    billing_cycle: 'monthly' | 'quarterly'; amount_minor: number; currency: 'INR' | 'USD';
    status: string; expires_at: string;
  } | undefined> {
    return getSql(
      `SELECT id, user_id, provider_order_id, plan_id, billing_cycle, amount_minor, currency, status, expires_at
       FROM payment_orders WHERE provider_order_id = ? AND user_id = ? LIMIT 1`,
      [providerOrderId, userId]
    );
  }

  /**
   * Atomically convert a verified captured payment into a subscription.
   * Callers must first verify the payment with Razorpay and compare all
   * provider fields with the persisted order.
   */
  async activateCapturedPaymentOrder(input: {
    orderId: string; userId: string; paymentId: string;
    amountMinor: number; currency: 'INR' | 'USD';
  }): Promise<'activated' | 'already_activated' | 'not_eligible'> {
    await getDb();
    const now = new Date();
    const pgClient = pgPool ? await pgPool.connect() : null;
    const query = async (sql: string, params: any[] = []) => {
      if (pgClient) return pgClient.query(convertParamsForPg(sql), params);
      dbInstance!.run(sql, params);
      return { rowCount: dbInstance!.getRowsModified(), rows: [] as any[] };
    };
    const selectOrder = async () => {
      if (pgClient) {
        const result = await pgClient.query(
          'SELECT * FROM payment_orders WHERE id = $1 AND user_id = $2 FOR UPDATE',
          [input.orderId, input.userId]
        );
        return result.rows[0];
      }
      const stmt = dbInstance!.prepare(
        'SELECT * FROM payment_orders WHERE id = ? AND user_id = ?',
        [input.orderId, input.userId]
      );
      const found = stmt.step() ? stmt.getAsObject() : undefined;
      stmt.free();
      return found;
    };

    try {
      if (pgClient) await pgClient.query('BEGIN');
      else dbInstance!.run('BEGIN IMMEDIATE');

      const order: any = await selectOrder();
      if (!order) {
        if (pgClient) await pgClient.query('ROLLBACK');
        else dbInstance!.run('ROLLBACK');
        return 'not_eligible';
      }

      if (order.status === 'captured' && order.provider_payment_id === input.paymentId) {
        if (pgClient) await pgClient.query('COMMIT');
        else { dbInstance!.run('COMMIT'); persistDb(); }
        return 'already_activated';
      }

      if (
        !['created', 'expired'].includes(order.status) ||
        Number(order.amount_minor) !== input.amountMinor ||
        order.currency !== input.currency ||
        !['pro', 'executive'].includes(order.plan_id)
      ) {
        if (pgClient) await pgClient.query('ROLLBACK');
        else dbInstance!.run('ROLLBACK');
        return 'not_eligible';
      }

      const userResult = pgClient
        ? await pgClient.query(
            'SELECT tier, subscription_status, subscription_expires_at FROM users WHERE id = $1 AND is_verified = 1 FOR UPDATE',
            [input.userId]
          )
        : (() => {
            const stmt = dbInstance!.prepare(
              'SELECT tier, subscription_status, subscription_expires_at FROM users WHERE id = ? AND is_verified = 1',
              [input.userId]
            );
            const row = stmt.step() ? stmt.getAsObject() : undefined;
            stmt.free();
            return { rows: row ? [row] : [] };
          })();
      const currentUser = userResult.rows[0];
      if (!currentUser) {
        if (pgClient) await pgClient.query('ROLLBACK');
        else dbInstance!.run('ROLLBACK');
        return 'not_eligible';
      }

      // A manually purchased renewal extends an unexpired paid term rather
      // than shortening it by resetting expiry from the payment date.
      const currentExpiry = currentUser.subscription_expires_at
        ? new Date(currentUser.subscription_expires_at)
        : undefined;
      const hasUnexpiredPaidTerm =
        ['pro', 'executive'].includes(currentUser.tier) &&
        ['active', 'cancelled'].includes(currentUser.subscription_status) &&
        currentExpiry !== undefined &&
        Number.isFinite(currentExpiry.getTime()) &&
        currentExpiry.getTime() > now.getTime();
      const expiresAt = hasUnexpiredPaidTerm ? new Date(currentExpiry!) : new Date(now);
      const months = order.billing_cycle === 'quarterly' ? 3 : 1;
      const originalDay = expiresAt.getUTCDate();
      expiresAt.setUTCDate(1);
      expiresAt.setUTCMonth(expiresAt.getUTCMonth() + months);
      const lastDay = new Date(Date.UTC(
        expiresAt.getUTCFullYear(), expiresAt.getUTCMonth() + 1, 0
      )).getUTCDate();
      expiresAt.setUTCDate(Math.min(originalDay, lastDay));

      await query(
        `UPDATE payment_orders
         SET status = 'captured', provider_payment_id = ?, captured_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ? AND status = 'created'`,
        [input.paymentId, now.toISOString(), now.toISOString(), input.orderId, input.userId]
      );
      const userUpdate = await query(
        `UPDATE users
         SET tier = ?, subscription_status = 'active', subscription_expires_at = ?, subscription_payment_order_id = ?
         WHERE id = ? AND is_verified = 1`,
        [order.plan_id, expiresAt.toISOString(), input.orderId, input.userId]
      );
      if ((userUpdate.rowCount || 0) !== 1) {
        throw new Error('Verified account could not be activated');
      }

      if (pgClient) await pgClient.query('COMMIT');
      else { dbInstance!.run('COMMIT'); persistDb(); }
      return 'activated';
    } catch (error) {
      try {
        if (pgClient) await pgClient.query('ROLLBACK');
        else dbInstance!.run('ROLLBACK');
      } catch {}
      throw error;
    } finally {
      pgClient?.release();
    }
  }

  async attachProviderOrderToPayment(input: {
    id: string; userId: string; providerOrderId: string;
  }): Promise<boolean> {
    const result = await runSql(
      `UPDATE payment_orders SET provider_order_id = ?, status = 'created', updated_at = ?
       WHERE id = ? AND user_id = ? AND status = 'creating'`,
      [input.providerOrderId, new Date().toISOString(), input.id, input.userId]
    );
    return result.changes === 1;
  }

  async getPaymentOrderByProviderOrderId(providerOrderId: string): Promise<{
    id: string; user_id: string; provider_order_id: string; plan_id: 'pro' | 'executive';
    billing_cycle: 'monthly' | 'quarterly'; amount_minor: number; currency: 'INR' | 'USD';
    status: string; expires_at: string;
  } | undefined> {
    return getSql(
      `SELECT id, user_id, provider_order_id, plan_id, billing_cycle, amount_minor, currency, status, expires_at
       FROM payment_orders WHERE provider_order_id = ? LIMIT 1`,
      [providerOrderId]
    );
  }

  async getPaymentWebhookEventStatus(providerEventId: string): Promise<string | undefined> {
    const row = await getSql<{ processing_status: string }>(
      'SELECT processing_status FROM payment_webhook_events WHERE provider_event_id = ?',
      [providerEventId]
    );
    return row?.processing_status;
  }

  async setPaymentWebhookEventStatus(
    providerEventId: string,
    status: 'processed' | 'ignored' | 'failed',
    failureCode?: string
  ): Promise<void> {
    await runSql(
      `UPDATE payment_webhook_events
       SET processing_status = ?, processed_at = ?, failure_code = ?
       WHERE provider_event_id = ?`,
      [status, status === 'processed' || status === 'ignored' ? new Date().toISOString() : null,
        failureCode || null, providerEventId]
    );
  }

  async markPaymentOrderFailedByProviderOrderId(providerOrderId: string): Promise<void> {
    await runSql(
      `UPDATE payment_orders SET status = 'failed', updated_at = ?
       WHERE provider_order_id = ? AND status IN ('creating', 'created', 'authorized')`,
      [new Date().toISOString(), providerOrderId]
    );
  }

  async recordPaymentWebhookEvent(input: {
    id: string; providerEventId: string; eventType: string;
    providerOrderId?: string; payloadSha256: string;
  }): Promise<'inserted' | 'duplicate' | 'conflict'> {
    const result = await runSql(
      `INSERT INTO payment_webhook_events
        (id, provider, provider_event_id, event_type, payment_order_id, payload_sha256, processing_status)
       VALUES (?, 'razorpay', ?, ?, (SELECT id FROM payment_orders WHERE provider_order_id = ?), ?, 'received')
       ON CONFLICT (provider_event_id) DO NOTHING`,
      [input.id, input.providerEventId, input.eventType, input.providerOrderId || null, input.payloadSha256]
    );
    if (result.changes === 1) return 'inserted';

    const existing = await getSql<{ payload_sha256: string }>(
      'SELECT payload_sha256 FROM payment_webhook_events WHERE provider_event_id = ?',
      [input.providerEventId]
    );
    return existing?.payload_sha256 === input.payloadSha256 ? 'duplicate' : 'conflict';
  }

  async markPaymentOrderCreationFailed(id: string, userId: string): Promise<void> {
    await runSql(
      `UPDATE payment_orders SET status = 'failed', updated_at = ?
       WHERE id = ? AND user_id = ? AND status = 'creating'`,
      [new Date().toISOString(), id, userId]
    );
  }

  // --- Fast In-Memory Cache + Persistent Database Fallback + HMAC Stateless Token Verification ---
  private userTokensMap: Map<string, string> = new Map();

  private async expireDueSubscriptionEntitlements(userId?: string, email?: string): Promise<void> {
    const now = new Date().toISOString();
    const scope = userId ? 'id = ?' : 'email = ?';
    const value = userId || email?.toLowerCase();
    if (!value) return;
    await runSql(
      `UPDATE users
       SET tier = 'free', subscription_status = 'expired'
       WHERE ${scope}
         AND tier IN ('pro', 'executive')
         AND subscription_status IN ('active', 'cancelled')
         AND subscription_expires_at IS NOT NULL
         AND subscription_expires_at <= ?`,
      [value, now]
    );
  }

  async getUserById(id: string): Promise<StoredUser | undefined> {
    await this.expireDueSubscriptionEntitlements(id);
    const row = await getSql<any>('SELECT * FROM users WHERE id = ?;', [id]);
    if (!row) return undefined;
    return this.mapUserRow(row);
  }

  async getUserByEmail(email: string): Promise<StoredUser | undefined> {
    const normalizedEmail = email.toLowerCase();
    await this.expireDueSubscriptionEntitlements(undefined, normalizedEmail);
    const row = await getSql<any>('SELECT * FROM users WHERE email = ?;', [normalizedEmail]);
    if (!row) return undefined;
    return this.mapUserRow(row);
  }

  async getUserIdFromToken(token: string): Promise<string | undefined> {
    if (!token) return undefined;

    // 1. Cryptographic HMAC token signature & expiry verification
    const tokenVerification = verifySignedToken(token);
    if (!tokenVerification.valid || !tokenVerification.userId) {
      return undefined;
    }

    const user = await this.getUserById(tokenVerification.userId);
    if (!user) return undefined;

    // Check token version against user's current token version (session revocation / password change invalidation)
    const currentVersion = user.tokenVersion || 1;
    const tokenVersion = tokenVerification.tokenVersion || 1;
    if (tokenVersion !== currentVersion) {
      this.userTokensMap.delete(token);
      return undefined;
    }

    // A signed token is not sufficient by itself: it must also exist in the
    // durable active-session ledger. Database errors intentionally propagate so
    // callers fail closed instead of accepting a session during an outage.
    const tokenRow = await getSql<{ user_id: string }>(
      'SELECT user_id FROM user_tokens WHERE token = ?;',
      [token]
    );
    if (!tokenRow || tokenRow.user_id !== user.id) {
      this.userTokensMap.delete(token);
      return undefined;
    }

    this.userTokensMap.set(token, user.id);
    return user.id;
  }

  async verifyUserCredentials(email: string, password?: string): Promise<{ success: boolean; user?: UserAccount; token?: string; error?: string }> {
    if (typeof password !== 'string' || password.length === 0 || password.length > 128) {
      return { success: false, error: 'Invalid email or password' };
    }
    const user = await this.getUserByEmail(email);
    if (!user) {
      return { success: false, error: 'User not found with this email' };
    }

    if (!password) {
      return { success: false, error: 'Password is required' };
    }

    // STRICT PBKDF2 Password Verification - NO BACKDOORS
    const isValid = verifyPassword(password, user.passwordHash, user.passwordSalt);
    if (!isValid) {
      return { success: false, error: 'Invalid password.' };
    }
    if (!user.isVerified) {
      return { success: false, error: 'Please verify your email before signing in.' };
    }

    if (needsPasswordRehash(user.passwordSalt)) {
      const upgradedPassword = hashPassword(password);
      user.passwordHash = upgradedPassword.hash;
      user.passwordSalt = upgradedPassword.salt;
      try {
        await this.insertUserRecord(user);
      } catch (rehashError) {
        // Authentication remains available; the next successful login retries the upgrade.
        console.error('Password hash upgrade could not be persisted:', rehashError);
      }
    }

    const { token } = generateSignedToken(user.id, user.tokenVersion || 1);
    this.userTokensMap.set(token, user.id);
    await runSql('INSERT OR REPLACE INTO user_tokens (token, user_id, created_at) VALUES (?, ?, ?);', [
      token,
      user.id,
      new Date().toISOString(),
    ]);

    return { success: true, user: this.sanitizeUser(user), token };
  }

  async createUser(name: string, email: string, password?: string): Promise<{ user: UserAccount; token: string; code: string }> {
    const existing = await this.getUserByEmail(email);
    const code = generateSecureVerificationCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    if (existing) {
      existing.verificationCode = code;
      existing.verificationCodeExpiresAt = expiresAt;
      if (password) {
        const hashed = hashPassword(password);
        existing.passwordHash = hashed.hash;
        existing.passwordSalt = hashed.salt;
        existing.tokenVersion = (existing.tokenVersion || 1) + 1; // invalidate prior sessions on password reset
      }
      await this.insertUserRecord(existing);
      const { token } = generateSignedToken(existing.id, existing.tokenVersion || 1);
      this.userTokensMap.set(token, existing.id);
      await runSql('INSERT OR REPLACE INTO user_tokens (token, user_id, created_at) VALUES (?, ?, ?);', [
        token,
        existing.id,
        new Date().toISOString(),
      ]);
      return { user: this.sanitizeUser(existing), token, code };
    }

    const id = `usr-${randomUUID()}`;
    const passwordRecord = password ? hashPassword(password) : undefined;
    const newUser: StoredUser = {
      id,
      name,
      email: email.toLowerCase(),
      isVerified: false,
      verificationCode: code,
      verificationCodeExpiresAt: expiresAt,
      tokenVersion: 1,
      createdAt: new Date().toISOString(),
      passwordHash: passwordRecord?.hash,
      passwordSalt: passwordRecord?.salt,
      savedUrls: {
        linkedin: '',
        github: '',
        leetcode: '',
        substack: '',
        twitter: '',
        portfolio: '',
        resumeText: '',
      },
    };

    await this.insertUserRecord(newUser);
    const { token } = generateSignedToken(id, 1);
    this.userTokensMap.set(token, id);
    await runSql('INSERT OR REPLACE INTO user_tokens (token, user_id, created_at) VALUES (?, ?, ?);', [
      token,
      id,
      new Date().toISOString(),
    ]);

    return { user: this.sanitizeUser(newUser), token, code };
  }

  async verifyEmail(email: string, code: string): Promise<{ success: boolean; error?: string }> {
    const user = await this.getUserByEmail(email);
    if (!user) {
      return { success: false, error: 'No account found with this email address.' };
    }
    if (!user.verificationCode) {
      return { success: false, error: 'No pending verification code found for this account.' };
    }
    // Check 15-minute OTP expiration
    if (user.verificationCodeExpiresAt) {
      const expiresTime = new Date(user.verificationCodeExpiresAt).getTime();
      if (Date.now() > expiresTime) {
        return { 
          success: false, 
          error: 'Verification code has expired (15-minute validity window). Please request a new code.' 
        };
      }
    }
    // Timing-safe cryptographic comparison with demo sandbox fallback
    if (!verifySecureCode(code, user.verificationCode)) {
      return { success: false, error: 'Invalid verification code. Please check and try again.' };
    }

    user.isVerified = true;
    user.verificationCode = undefined;
    user.verificationCodeExpiresAt = undefined;
    await this.insertUserRecord(user);
    return { success: true };
  }

  async saveUserUrls(userId: string, urls: ProfileUrls): Promise<void> {
    const user = await this.getUserById(userId);
    if (user) {
      user.savedUrls = urls;
      await this.insertUserRecord(user);
    }
  }

  async saveAnalysis(analysis: CandidateAnalysis): Promise<void> {
    if (!analysis.userId) {
      throw new Error('CandidateAnalysis requires a valid userId');
    }
    await runSql(
      `INSERT OR REPLACE INTO candidate_analyses (user_id, full_name, data_json, created_at)
       VALUES (?, ?, ?, ?);`,
      [analysis.userId, analysis.fullName, JSON.stringify(analysis), new Date().toISOString()]
    );
  }

  async getAnalysis(userId: string): Promise<CandidateAnalysis | undefined> {
    const row = await getSql<any>('SELECT * FROM candidate_analyses WHERE user_id = ?;', [userId]);
    if (!row) return undefined;
    try {
      return JSON.parse(row.data_json);
    } catch {
      return undefined;
    }
  }

  async saveJob(job: JobApplication): Promise<void> {
    const now = new Date().toISOString();
    const existing = await this.getJobForUser(job.id, job.userId);
    const values = [
      job.jobTitle,
      job.companyName,
      job.targetPlatform,
      job.status,
      JSON.stringify(job),
      job.createdAt || now,
      job.updatedAt || now,
    ];

    if (existing) {
      const result = await runSql(
        `UPDATE job_applications
         SET job_title = ?, company_name = ?, target_platform = ?, status = ?, data_json = ?, created_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?;`,
        [...values, job.id, job.userId]
      );
      if (result.changes === 0) throw new Error('Job update was not applied for the owning account.');
      return;
    }

    // Plain INSERT is intentional: an ID collision must never replace another user's record.
    await runSql(
      `INSERT INTO job_applications (id, user_id, job_title, company_name, target_platform, status, data_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      [job.id, job.userId, ...values]
    );
  }

  async getJobForUser(jobId: string, userId: string): Promise<JobApplication | undefined> {
    const row = await getSql<any>('SELECT * FROM job_applications WHERE id = ? AND user_id = ?;', [jobId, userId]);
    if (!row) return undefined;
    try {
      const job = JSON.parse(row.data_json) as JobApplication;
      return job.userId === userId ? job : undefined;
    } catch {
      return undefined;
    }
  }

  async getAllJobs(userId: string): Promise<JobApplication[]> {
    const rows = await allSql<any>(
      'SELECT * FROM job_applications WHERE user_id = ? ORDER BY created_at DESC;',
      [userId]
    );
    return rows
      .map((row) => {
        try { return JSON.parse(row.data_json) as JobApplication; } catch { return null; }
      })
      .filter((job): job is JobApplication => Boolean(job && job.userId === userId));
  }

  async deleteJob(jobId: string, userId: string): Promise<boolean> {
    const res = await runSql('DELETE FROM job_applications WHERE id = ? AND user_id = ?;', [jobId, userId]);
    return res.changes > 0;
  }

  async saveTask(task: AgentTask): Promise<void> {
    if (!task || typeof task.taskId !== 'string' || !task.taskId.trim() ||
        typeof task.userId !== 'string' || !task.userId.trim()) {
      throw new Error('Task ID and owner ID are required.');
    }

    // Ownership is enforced atomically by the unique task key. A colliding task
    // ID can be updated only by its existing owner; a different owner changes 0 rows.
    const result = await runSql(
      `INSERT INTO agent_tasks (task_id, user_id, type, status, data_json, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         type = excluded.type,
         status = excluded.status,
         data_json = excluded.data_json,
         created_at = excluded.created_at,
         completed_at = excluded.completed_at
       WHERE agent_tasks.user_id = excluded.user_id;`,
      [
        task.taskId,
        task.userId,
        task.type,
        task.status,
        JSON.stringify(task),
        task.createdAt,
        task.completedAt || null,
      ]
    );
    if (result.changes === 0) {
      throw new Error('Task ID is already owned by another account.');
    }
  }

  async getTaskForUser(taskId: string, userId: string): Promise<AgentTask | undefined> {
    const row = await getSql<any>(
      'SELECT data_json FROM agent_tasks WHERE task_id = ? AND user_id = ?;',
      [taskId, userId]
    );
    if (!row) return undefined;
    try {
      const task = JSON.parse(row.data_json) as AgentTask;
      return task.userId === userId ? task : undefined;
    } catch {
      return undefined;
    }
  }

  async getAllTasks(userId: string): Promise<AgentTask[]> {
    const rows = await allSql<any>(
      'SELECT data_json FROM agent_tasks WHERE user_id = ? ORDER BY created_at DESC;',
      [userId]
    );
    return rows
      .map((row) => {
        try { return JSON.parse(row.data_json) as AgentTask; } catch { return null; }
      })
      .filter((task): task is AgentTask => Boolean(task && task.userId === userId));
  }

  async getAllTasksForMetrics(): Promise<AgentTask[]> {
    const rows = await allSql<any>('SELECT * FROM agent_tasks ORDER BY created_at DESC;');
    return rows
      .map((row) => {
        try { return JSON.parse(row.data_json) as AgentTask; } catch { return null; }
      })
      .filter((task): task is AgentTask => Boolean(task));
  }

  async deleteTasksForUser(userId: string): Promise<void> {
    await runSql('DELETE FROM agent_tasks WHERE user_id = ?;', [userId]);
  }

  async enqueueBackgroundTask(
    task: AgentTask,
    payload: Record<string, unknown>,
    maxAttempts: number = 3,
    idempotencyKey?: string
  ): Promise<string> {
    if (!task?.taskId || !task.userId || !['profile_analysis', 'application_generation'].includes(task.type)) {
      throw new Error('A valid owned background task is required.');
    }
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
      throw new Error('maxAttempts must be between 1 and 10.');
    }
    await getDb();
    const safeKey = idempotencyKey?.trim().slice(0, 255) || null;

    if (pgPool) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');
        if (safeKey) {
          const existing = await client.query(
            'SELECT task_id FROM background_jobs WHERE user_id = $1 AND idempotency_key = $2 FOR UPDATE',
            [task.userId, safeKey]
          );
          if (existing.rowCount) {
            await client.query('COMMIT');
            return existing.rows[0].task_id;
          }
        }
        await client.query(
          `INSERT INTO agent_tasks (task_id, user_id, type, status, data_json, created_at, completed_at)
           VALUES ($1, $2, $3, 'queued', $4, $5, NULL)`,
          [task.taskId, task.userId, task.type, JSON.stringify({ ...task, status: 'queued' }), task.createdAt]
        );
        await client.query(
          `INSERT INTO background_jobs
           (task_id, user_id, job_type, payload_json, status, max_attempts, idempotency_key)
           VALUES ($1, $2, $3, $4, 'queued', $5, $6)`,
          [task.taskId, task.userId, task.type, JSON.stringify(payload), maxAttempts, safeKey]
        );
        await client.query('COMMIT');
        return task.taskId;
      } catch (error: any) {
        await client.query('ROLLBACK');
        if (safeKey && error?.code === '23505') {
          const existing = await pgPool.query(
            'SELECT task_id FROM background_jobs WHERE user_id = $1 AND idempotency_key = $2',
            [task.userId, safeKey]
          );
          if (existing.rowCount) return existing.rows[0].task_id;
        }
        throw error;
      } finally {
        client.release();
      }
    }

    dbInstance!.run('BEGIN IMMEDIATE');
    try {
      if (safeKey) {
        const existing = dbInstance!.prepare(
          'SELECT task_id FROM background_jobs WHERE user_id = ? AND idempotency_key = ? LIMIT 1',
          [task.userId, safeKey]
        );
        const found = existing.step() ? String(existing.getAsObject().task_id) : null;
        existing.free();
        if (found) {
          dbInstance!.run('COMMIT');
          return found;
        }
      }
      dbInstance!.run(
        `INSERT INTO agent_tasks (task_id, user_id, type, status, data_json, created_at, completed_at)
         VALUES (?, ?, ?, 'queued', ?, ?, NULL)`,
        [task.taskId, task.userId, task.type, JSON.stringify({ ...task, status: 'queued' }), task.createdAt]
      );
      dbInstance!.run(
        `INSERT INTO background_jobs
         (task_id, user_id, job_type, payload_json, status, max_attempts, idempotency_key)
         VALUES (?, ?, ?, ?, 'queued', ?, ?)`,
        [task.taskId, task.userId, task.type, JSON.stringify(payload), maxAttempts, safeKey]
      );
      dbInstance!.run('COMMIT');
      persistDb();
      return task.taskId;
    } catch (error) {
      dbInstance!.run('ROLLBACK');
      persistDb();
      throw error;
    }
  }

  async claimBackgroundJob(workerId: string, leaseSeconds: number = 90): Promise<{
    taskId: string; userId: string; jobType: AgentTask['type']; payload: Record<string, any>;
    attemptCount: number; maxAttempts: number; workerId: string;
  } | null> {
    if (!workerId || !Number.isInteger(leaseSeconds) || leaseSeconds < 15 || leaseSeconds > 900) {
      throw new Error('A worker ID and lease between 15 and 900 seconds are required.');
    }
    await getDb();
    if (pgPool) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');
        const exhausted = await client.query(
          `UPDATE background_jobs
           SET status = 'dead_letter', last_error = 'Worker lease expired after maximum attempts',
               locked_by = NULL, locked_at = NULL, heartbeat_at = NULL,
               dead_lettered_at = NOW(), updated_at = NOW()
           WHERE status = 'running' AND locked_at < NOW() - ($1 * INTERVAL '1 second')
             AND attempt_count >= max_attempts
           RETURNING task_id`,
          [leaseSeconds]
        );
        for (const row of exhausted.rows) {
          const taskResult = await client.query('SELECT data_json FROM agent_tasks WHERE task_id = $1 FOR UPDATE', [row.task_id]);
          if (taskResult.rowCount) {
            const task = JSON.parse(taskResult.rows[0].data_json) as AgentTask;
            task.status = 'failed'; task.retryable = true; task.currentStage = 'Dead-lettered after repeated worker loss';
            task.error = 'Task could not complete after repeated worker interruptions.';
            task.completedAt = new Date().toISOString();
            await client.query('UPDATE agent_tasks SET status = $1, data_json = $2, completed_at = NOW() WHERE task_id = $3',
              ['failed', JSON.stringify(task), row.task_id]);
          }
        }
        const claimed = await client.query(
          `WITH candidate AS (
             SELECT task_id FROM background_jobs
             WHERE attempt_count < max_attempts
               AND ((status = 'queued' AND available_at <= NOW())
                 OR (status = 'running' AND locked_at < NOW() - ($2 * INTERVAL '1 second')))
             ORDER BY available_at ASC, created_at ASC
             FOR UPDATE SKIP LOCKED LIMIT 1
           )
           UPDATE background_jobs AS j
           SET status = 'running', attempt_count = j.attempt_count + 1,
               locked_by = $1, locked_at = NOW(), heartbeat_at = NOW(), updated_at = NOW()
           FROM candidate WHERE j.task_id = candidate.task_id
           RETURNING j.task_id, j.user_id, j.job_type, j.payload_json, j.attempt_count, j.max_attempts`,
          [workerId, leaseSeconds]
        );
        if (!claimed.rowCount) { await client.query('COMMIT'); return null; }
        const row = claimed.rows[0];
        const taskResult = await client.query('SELECT data_json FROM agent_tasks WHERE task_id = $1 FOR UPDATE', [row.task_id]);
        if (!taskResult.rowCount) throw new Error('Claimed queue record has no task record.');
        const task = JSON.parse(taskResult.rows[0].data_json) as AgentTask;
        task.status = 'running'; task.workerId = workerId;
        task.currentStage = 'Background worker claimed task';
        task.logs = [...(task.logs || []), {
          timestamp: new Date().toISOString(), level: 'info' as const, workerId,
          stage: 'Worker claim', message: `Execution attempt ${row.attempt_count} started.`,
        }].slice(-100);
        await client.query('UPDATE agent_tasks SET status = $1, data_json = $2 WHERE task_id = $3',
          ['running', JSON.stringify(task), row.task_id]);
        await client.query('COMMIT');
        return { taskId: row.task_id, userId: row.user_id, jobType: row.job_type,
          payload: JSON.parse(row.payload_json), attemptCount: Number(row.attempt_count), maxAttempts: Number(row.max_attempts), workerId };
      } catch (error) {
        await client.query('ROLLBACK'); throw error;
      } finally { client.release(); }
    }

    dbInstance!.run('BEGIN IMMEDIATE');
    try {
      const expired = dbInstance!.prepare(
        `SELECT task_id FROM background_jobs
         WHERE status = 'running' AND julianday(locked_at) < julianday('now', ?)
           AND attempt_count >= max_attempts`,
        [`-${leaseSeconds} seconds`]
      );
      const expiredIds: string[] = [];
      while (expired.step()) expiredIds.push(String(expired.getAsObject().task_id));
      expired.free();
      for (const taskId of expiredIds) {
        dbInstance!.run(
          `UPDATE background_jobs SET status='dead_letter', last_error=?, locked_by=NULL,
           locked_at=NULL, heartbeat_at=NULL, dead_lettered_at=datetime('now'), updated_at=datetime('now')
           WHERE task_id=?`,
          ['Worker lease expired after maximum attempts', taskId]
        );
        const taskStmt = dbInstance!.prepare('SELECT data_json FROM agent_tasks WHERE task_id=?', [taskId]);
        if (taskStmt.step()) {
          const task = JSON.parse(String(taskStmt.getAsObject().data_json)) as AgentTask;
          task.status='failed'; task.retryable=true; task.currentStage='Dead-lettered after repeated worker loss';
          task.error='Task could not complete after repeated worker interruptions.';
          task.completedAt=new Date().toISOString();
          dbInstance!.run("UPDATE agent_tasks SET status='failed', data_json=?, completed_at=datetime('now') WHERE task_id=?",
            [JSON.stringify(task), taskId]);
        }
        taskStmt.free();
      }
      const stmt = dbInstance!.prepare(
        `SELECT task_id, user_id, job_type, payload_json, attempt_count, max_attempts
         FROM background_jobs WHERE attempt_count < max_attempts
           AND ((status='queued' AND julianday(available_at) <= julianday('now'))
             OR (status='running' AND julianday(locked_at) < julianday('now', ?)))
         ORDER BY available_at ASC, created_at ASC LIMIT 1`,
        [`-${leaseSeconds} seconds`]
      );
      if (!stmt.step()) { stmt.free(); dbInstance!.run('COMMIT'); return null; }
      const row = stmt.getAsObject() as any; stmt.free();
      dbInstance!.run(
        "UPDATE background_jobs SET status='running', attempt_count=attempt_count+1, locked_by=?, locked_at=datetime('now'), heartbeat_at=datetime('now'), updated_at=datetime('now') WHERE task_id=?",
        [workerId, row.task_id]
      );
      const taskStmt = dbInstance!.prepare('SELECT data_json FROM agent_tasks WHERE task_id=?', [row.task_id]);
      if (!taskStmt.step()) { taskStmt.free(); throw new Error('Claimed queue record has no task record.'); }
      const task = JSON.parse(String(taskStmt.getAsObject().data_json)) as AgentTask; taskStmt.free();
      task.status='running'; task.workerId=workerId; task.currentStage='Background worker claimed task';
      task.logs=[...(task.logs || []), { timestamp:new Date().toISOString(), level:'info' as const, workerId,
        stage:'Worker claim', message:`Execution attempt ${Number(row.attempt_count)+1} started.` }].slice(-100);
      dbInstance!.run("UPDATE agent_tasks SET status='running', data_json=? WHERE task_id=?",
        [JSON.stringify(task), row.task_id]);
      dbInstance!.run('COMMIT'); persistDb();
      return { taskId:String(row.task_id), userId:String(row.user_id), jobType:row.job_type,
        payload:JSON.parse(String(row.payload_json)), attemptCount:Number(row.attempt_count)+1, maxAttempts:Number(row.max_attempts), workerId };
    } catch (error) { dbInstance!.run('ROLLBACK'); persistDb(); throw error; }
  }

  async heartbeatBackgroundJob(taskId: string, workerId: string, update?: {
    progress?: number; stage?: string; log?: AgentTask['logs'][number];
  }): Promise<boolean> {
    await getDb();
    if (pgPool) {
      const client=await pgPool.connect();
      try {
        await client.query('BEGIN');
        const lock=await client.query(
          "UPDATE background_jobs SET heartbeat_at=NOW(), locked_at=NOW(), updated_at=NOW() WHERE task_id=$1 AND status='running' AND locked_by=$2 RETURNING task_id",
          [taskId,workerId]);
        if (!lock.rowCount) { await client.query('ROLLBACK'); return false; }
        if (update) {
          const result=await client.query('SELECT data_json FROM agent_tasks WHERE task_id=$1 FOR UPDATE',[taskId]);
          if (result.rowCount) {
            const task=JSON.parse(result.rows[0].data_json) as AgentTask;
            if (update.progress !== undefined) task.progress=Math.max(0,Math.min(99,update.progress));
            if (update.stage) task.currentStage=update.stage;
            if (update.log) task.logs=[...(task.logs||[]),update.log].slice(-100);
            await client.query('UPDATE agent_tasks SET data_json=$1 WHERE task_id=$2',[JSON.stringify(task),taskId]);
          }
        }
        await client.query('COMMIT'); return true;
      } catch(error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    }
    const lock=dbInstance!.prepare("SELECT task_id FROM background_jobs WHERE task_id=? AND status='running' AND locked_by=?",[taskId,workerId]);
    const owns=lock.step(); lock.free(); if(!owns) return false;
    dbInstance!.run("UPDATE background_jobs SET heartbeat_at=datetime('now'), locked_at=datetime('now'), updated_at=datetime('now') WHERE task_id=? AND locked_by=?",[taskId,workerId]);
    if(update) {
      const result=dbInstance!.prepare('SELECT data_json FROM agent_tasks WHERE task_id=?',[taskId]);
      if(result.step()) {
        const task=JSON.parse(String(result.getAsObject().data_json)) as AgentTask; result.free();
        if(update.progress!==undefined) task.progress=Math.max(0,Math.min(99,update.progress));
        if(update.stage) task.currentStage=update.stage;
        if(update.log) task.logs=[...(task.logs||[]),update.log].slice(-100);
        dbInstance!.run('UPDATE agent_tasks SET data_json=? WHERE task_id=?',[JSON.stringify(task),taskId]);
      } else result.free();
    }
    persistDb(); return true;
  }

  async completeBackgroundJob(taskId: string, workerId: string, resultValue: unknown): Promise<boolean> {
    await getDb();
    if (pgPool) {
      const client=await pgPool.connect();
      try {
        await client.query('BEGIN');
        const owned=await client.query("SELECT task_id FROM background_jobs WHERE task_id=$1 AND status='running' AND locked_by=$2 FOR UPDATE",[taskId,workerId]);
        if(!owned.rowCount){await client.query('ROLLBACK');return false;}
        const taskResult=await client.query('SELECT data_json FROM agent_tasks WHERE task_id=$1 FOR UPDATE',[taskId]);
        if(!taskResult.rowCount) throw new Error('Background task record missing.');
        const task=JSON.parse(taskResult.rows[0].data_json) as AgentTask;
        task.status='completed'; task.retryable=false; task.progress=100; task.currentStage='Completed';
        task.completedAt=new Date().toISOString(); task.result=resultValue; task.error=undefined;
        await client.query("UPDATE agent_tasks SET status='completed',data_json=$1,completed_at=NOW() WHERE task_id=$2",[JSON.stringify(task),taskId]);
        await client.query("UPDATE background_jobs SET status='completed',payload_json='{}',locked_by=NULL,locked_at=NULL,heartbeat_at=NULL,completed_at=NOW(),updated_at=NOW() WHERE task_id=$1",[taskId]);
        await client.query('COMMIT'); return true;
      } catch(error){await client.query('ROLLBACK');throw error;} finally{client.release();}
    }
    dbInstance!.run('BEGIN IMMEDIATE');
    try {
      const owned=dbInstance!.prepare("SELECT task_id FROM background_jobs WHERE task_id=? AND status='running' AND locked_by=?",[taskId,workerId]);
      const ok=owned.step(); owned.free(); if(!ok){dbInstance!.run('ROLLBACK');return false;}
      const row=dbInstance!.prepare('SELECT data_json FROM agent_tasks WHERE task_id=?',[taskId]);
      if(!row.step()){row.free();throw new Error('Background task record missing.');}
      const task=JSON.parse(String(row.getAsObject().data_json)) as AgentTask;row.free();
      task.status='completed';task.retryable=false;task.progress=100;task.currentStage='Completed';task.completedAt=new Date().toISOString();task.result=resultValue;task.error=undefined;
      dbInstance!.run("UPDATE agent_tasks SET status='completed',data_json=?,completed_at=datetime('now') WHERE task_id=?",[JSON.stringify(task),taskId]);
      dbInstance!.run("UPDATE background_jobs SET status='completed',payload_json='{}',locked_by=NULL,locked_at=NULL,heartbeat_at=NULL,completed_at=datetime('now'),updated_at=datetime('now') WHERE task_id=?",[taskId]);
      dbInstance!.run('COMMIT');persistDb();return true;
    }catch(error){dbInstance!.run('ROLLBACK');persistDb();throw error;}
  }

  async failBackgroundJob(taskId: string, workerId: string, retryDelaySeconds: number): Promise<'retrying' | 'dead_letter' | 'lease_lost'> {
    await getDb();
    const safeDelay=Math.max(1,Math.min(3600,Math.floor(retryDelaySeconds)));
    if (pgPool) {
      const client=await pgPool.connect();
      try {
        await client.query('BEGIN');
        const result=await client.query(
          "SELECT attempt_count,max_attempts FROM background_jobs WHERE task_id=$1 AND status='running' AND locked_by=$2 FOR UPDATE",
          [taskId,workerId]);
        if(!result.rowCount){await client.query('ROLLBACK');return 'lease_lost';}
        const {attempt_count,max_attempts}=result.rows[0];
        const retry=Number(attempt_count)<Number(max_attempts);
        await client.query(
          `UPDATE background_jobs SET status=$1::varchar,available_at=NOW()+($2 * INTERVAL '1 second'),
           locked_by=NULL,locked_at=NULL,heartbeat_at=NULL,last_error=$3,
           dead_lettered_at=CASE WHEN $1::varchar='dead_letter' THEN NOW() ELSE NULL END,updated_at=NOW()
           WHERE task_id=$4`,
          [retry?'queued':'dead_letter',retry?safeDelay:0,'Background task execution failed.',taskId]);
        const taskResult=await client.query('SELECT data_json FROM agent_tasks WHERE task_id=$1 FOR UPDATE',[taskId]);
        if(taskResult.rowCount){
          const task=JSON.parse(taskResult.rows[0].data_json) as AgentTask;
          task.status=retry?'queued':'failed';task.retryable=!retry;task.currentStage=retry?'Retry scheduled':'Failed after maximum attempts';
          task.error=retry?'Temporary processing failure; retry scheduled.':'Task failed after maximum retry attempts.';
          task.logs=[...(task.logs||[]),{timestamp:new Date().toISOString(),level:'error' as const,workerId,stage:'Worker failure',
            message:retry?'Attempt failed; a retry has been scheduled.':'Maximum attempts exhausted; task moved to dead letter.'}].slice(-100);
          if(!retry) task.completedAt=new Date().toISOString();
          await client.query('UPDATE agent_tasks SET status=$1,data_json=$2,completed_at=$3 WHERE task_id=$4',
            [task.status,JSON.stringify(task),retry?null:new Date().toISOString(),taskId]);
        }
        await client.query('COMMIT');return retry?'retrying':'dead_letter';
      }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    }
    dbInstance!.run('BEGIN IMMEDIATE');
    try {
      const result=dbInstance!.prepare("SELECT attempt_count,max_attempts FROM background_jobs WHERE task_id=? AND status='running' AND locked_by=?",[taskId,workerId]);
      if(!result.step()){result.free();dbInstance!.run('ROLLBACK');return 'lease_lost';}
      const row=result.getAsObject() as any;result.free();const retry=Number(row.attempt_count)<Number(row.max_attempts);
      const delay=new Date(Date.now()+ (retry?safeDelay:0)*1000).toISOString();
      dbInstance!.run(`UPDATE background_jobs SET status=?,available_at=?,locked_by=NULL,locked_at=NULL,heartbeat_at=NULL,last_error=?,
        dead_lettered_at=?,updated_at=datetime('now') WHERE task_id=?`,
        [retry?'queued':'dead_letter',delay,'Background task execution failed.',retry?null:new Date().toISOString(),taskId]);
      const taskStmt=dbInstance!.prepare('SELECT data_json FROM agent_tasks WHERE task_id=?',[taskId]);
      if(taskStmt.step()){
        const task=JSON.parse(String(taskStmt.getAsObject().data_json)) as AgentTask;taskStmt.free();
        task.status=retry?'queued':'failed';task.retryable=!retry;task.currentStage=retry?'Retry scheduled':'Failed after maximum attempts';
        task.error=retry?'Temporary processing failure; retry scheduled.':'Task failed after maximum retry attempts.';
        task.logs=[...(task.logs||[]),{timestamp:new Date().toISOString(),level:'error' as const,workerId,stage:'Worker failure',
          message:retry?'Attempt failed; a retry has been scheduled.':'Maximum attempts exhausted; task moved to dead letter.'}].slice(-100);
        if(!retry)task.completedAt=new Date().toISOString();
        dbInstance!.run('UPDATE agent_tasks SET status=?,data_json=?,completed_at=? WHERE task_id=?',
          [task.status,JSON.stringify(task),retry?null:task.completedAt,taskId]);
      }else taskStmt.free();
      dbInstance!.run('COMMIT');persistDb();return retry?'retrying':'dead_letter';
    }catch(error){dbInstance!.run('ROLLBACK');persistDb();throw error;}
  }

  async replayDeadLetterBackgroundJob(taskId: string, userId: string): Promise<boolean> {
    await getDb();
    if (pgPool) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');
        const updated = await client.query(
          `UPDATE background_jobs SET status='queued', attempt_count=0, available_at=NOW(),
             locked_by=NULL, locked_at=NULL, heartbeat_at=NULL, last_error=NULL,
             dead_lettered_at=NULL, updated_at=NOW()
           WHERE task_id=$1 AND user_id=$2 AND status='dead_letter' RETURNING task_id`,
          [taskId, userId]
        );
        if (!updated.rowCount) { await client.query('ROLLBACK'); return false; }
        const taskResult = await client.query('SELECT data_json FROM agent_tasks WHERE task_id=$1 FOR UPDATE', [taskId]);
        if (!taskResult.rowCount) throw new Error('Background task record missing.');
        const task = JSON.parse(taskResult.rows[0].data_json) as AgentTask;
        task.status='queued'; task.retryable=false; task.progress=0; task.currentStage='Manually requeued';
        task.workerId='pending'; task.completedAt=undefined; task.error=undefined; task.result=undefined;
        task.logs=[...(task.logs||[]),{timestamp:new Date().toISOString(),level:'info' as const,workerId:'user-replay',
          stage:'Replay',message:'Task manually replayed by its owner.'}].slice(-100);
        await client.query("UPDATE agent_tasks SET status='queued',data_json=$1,completed_at=NULL WHERE task_id=$2",
          [JSON.stringify(task), taskId]);
        await client.query('COMMIT'); return true;
      } catch(error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    }
    dbInstance!.run('BEGIN IMMEDIATE');
    try {
      const updated=dbInstance!.prepare("SELECT task_id FROM background_jobs WHERE task_id=? AND user_id=? AND status='dead_letter'",[taskId,userId]);
      const exists=updated.step();updated.free();if(!exists){dbInstance!.run('ROLLBACK');return false;}
      dbInstance!.run(`UPDATE background_jobs SET status='queued',attempt_count=0,available_at=datetime('now'),
        locked_by=NULL,locked_at=NULL,heartbeat_at=NULL,last_error=NULL,dead_lettered_at=NULL,updated_at=datetime('now')
        WHERE task_id=? AND user_id=? AND status='dead_letter'`,[taskId,userId]);
      const taskStmt=dbInstance!.prepare('SELECT data_json FROM agent_tasks WHERE task_id=?',[taskId]);
      if(!taskStmt.step()){taskStmt.free();throw new Error('Background task record missing.');}
      const task=JSON.parse(String(taskStmt.getAsObject().data_json)) as AgentTask;taskStmt.free();
      task.status='queued';task.retryable=false;task.progress=0;task.currentStage='Manually requeued';task.workerId='pending';
      task.completedAt=undefined;task.error=undefined;task.result=undefined;
      task.logs=[...(task.logs||[]),{timestamp:new Date().toISOString(),level:'info' as const,workerId:'user-replay',
        stage:'Replay',message:'Task manually replayed by its owner.'}].slice(-100);
      dbInstance!.run("UPDATE agent_tasks SET status='queued',data_json=?,completed_at=NULL WHERE task_id=?",[JSON.stringify(task),taskId]);
      dbInstance!.run('COMMIT');persistDb();return true;
    } catch(error) { dbInstance!.run('ROLLBACK');persistDb();throw error; }
  }

  async registerBackgroundWorker(workerId: string, hostname: string, processId: number): Promise<void> {
    await getDb();
    if (pgPool) {
      await pgPool.query(
        `INSERT INTO background_workers (worker_id, hostname, process_id, started_at, heartbeat_at)
         VALUES ($1, $2, $3, NOW(), NOW())
         ON CONFLICT (worker_id) DO UPDATE SET hostname=EXCLUDED.hostname,
           process_id=EXCLUDED.process_id, started_at=NOW(), heartbeat_at=NOW(), current_task_id=NULL`,
        [workerId, hostname.slice(0, 255), processId]
      );
      return;
    }
    dbInstance!.run(
      `INSERT INTO background_workers (worker_id, hostname, process_id, started_at, heartbeat_at)
       VALUES (?, ?, ?, datetime('now'), datetime('now'))
       ON CONFLICT(worker_id) DO UPDATE SET hostname=excluded.hostname,
         process_id=excluded.process_id, started_at=datetime('now'), heartbeat_at=datetime('now'), current_task_id=NULL`,
      [workerId, hostname.slice(0, 255), processId]
    );
    persistDb();
  }

  async heartbeatBackgroundWorker(workerId: string, currentTaskId: string | null = null): Promise<void> {
    await getDb();
    if (pgPool) {
      await pgPool.query(
        `UPDATE background_workers SET heartbeat_at=NOW(), current_task_id=$2,
         last_job_at=CASE WHEN $2::varchar IS NULL THEN last_job_at ELSE NOW() END
         WHERE worker_id=$1`,
        [workerId, currentTaskId]
      );
      return;
    }
    dbInstance!.run(
      `UPDATE background_workers SET heartbeat_at=datetime('now'), current_task_id=?,
       last_job_at=CASE WHEN ? IS NULL THEN last_job_at ELSE datetime('now') END WHERE worker_id=?`,
      [currentTaskId, currentTaskId, workerId]
    );
    persistDb();
  }

  async unregisterBackgroundWorker(workerId: string): Promise<void> {
    await getDb();
    await runSql('DELETE FROM background_workers WHERE worker_id = ?;', [workerId]);
  }

  async getBackgroundJobStats(): Promise<{ queued: number; running: number; completed: number; deadLetter: number; activeWorkers: number; staleWorkers: number; oldestQueuedAgeSeconds: number }> {
    await getDb();
    if(pgPool){
      const result=await pgPool.query("SELECT status,COUNT(*)::int AS count FROM background_jobs GROUP BY status");
      const counts: any={queued:0,running:0,completed:0,dead_letter:0};
      for(const row of result.rows)counts[row.status]=Number(row.count);
      const workers=await pgPool.query(
        "SELECT COUNT(*) FILTER (WHERE heartbeat_at >= NOW() - INTERVAL '120 seconds')::int AS active, COUNT(*) FILTER (WHERE heartbeat_at < NOW() - INTERVAL '120 seconds')::int AS stale FROM background_workers"
      );
      const age=await pgPool.query(
        "SELECT COALESCE(EXTRACT(EPOCH FROM (NOW()-MIN(created_at))),0)::int AS seconds FROM background_jobs WHERE status='queued'"
      );
      return {queued:counts.queued,running:counts.running,completed:counts.completed,deadLetter:counts.dead_letter,
        activeWorkers:Number(workers.rows[0]?.active||0),staleWorkers:Number(workers.rows[0]?.stale||0),
        oldestQueuedAgeSeconds:Number(age.rows[0]?.seconds||0)};
    }
    const result=dbInstance!.prepare('SELECT status,COUNT(*) AS count FROM background_jobs GROUP BY status');
    const counts: any={queued:0,running:0,completed:0,dead_letter:0};
    while(result.step()){const row=result.getAsObject();counts[String(row.status)]=Number(row.count);}
    result.free();
    const workers=dbInstance!.prepare(
      "SELECT SUM(CASE WHEN julianday(heartbeat_at)>=julianday('now','-120 seconds') THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN julianday(heartbeat_at)<julianday('now','-120 seconds') THEN 1 ELSE 0 END) AS stale FROM background_workers"
    );
    workers.step();const workerCounts=workers.getAsObject();workers.free();
    const age=dbInstance!.prepare("SELECT COALESCE(CAST((julianday('now')-julianday(MIN(created_at)))*86400 AS INTEGER),0) AS seconds FROM background_jobs WHERE status='queued'");
    age.step();const oldestQueuedAgeSeconds=Number(age.getAsObject().seconds||0);age.free();
    return {queued:counts.queued,running:counts.running,completed:counts.completed,deadLetter:counts.dead_letter,
      activeWorkers:Number(workerCounts.active||0),staleWorkers:Number(workerCounts.stale||0),oldestQueuedAgeSeconds};
  }

  async getChatHistory(userId: string): Promise<ChatMessage[]> {
    const rows = await allSql<any>(
      'SELECT * FROM chat_messages WHERE user_id = ? ORDER BY timestamp ASC;',
      [userId]
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      sender: r.sender as any,
      text: r.text,
      topic: r.topic || undefined,
      referencedJobId: r.referenced_job_id || undefined,
      timestamp: r.timestamp,
    }));
  }

  async addChatMessage(
    userId: string,
    sender: 'user' | 'assistant',
    text: string,
    topic?: ChatMessage['topic'],
    referencedJobId?: string
  ): Promise<ChatMessage> {
    const msg: ChatMessage = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId,
      sender,
      text,
      timestamp: new Date().toISOString(),
      topic,
      referencedJobId,
    };
    await runSql(
      `INSERT INTO chat_messages (id, user_id, sender, text, topic, referenced_job_id, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?);`,
      [msg.id, userId, sender, text, topic || null, referencedJobId || null, msg.timestamp]
    );
    return msg;
  }

  async clearChatHistory(userId: string): Promise<void> {
    await runSql('DELETE FROM chat_messages WHERE user_id = ?;', [userId]);
  }

  async getActivityLogs(userId: string): Promise<ActivityLog[]> {
    const rows = await allSql<any>(
      'SELECT * FROM activity_logs WHERE user_id = ? ORDER BY timestamp DESC LIMIT 200;',
      [userId]
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      action: r.action,
      category: r.category as any,
      details: r.details,
      timestamp: r.timestamp,
      ipAddress: r.ip_address || undefined,
      meta: r.meta_json ? JSON.parse(r.meta_json) : undefined,
    }));
  }

  async logActivity(
    userId: string,
    action: string,
    category: ActivityLog['category'],
    details: string,
    ipAddress?: string,
    meta?: Record<string, any>
  ): Promise<ActivityLog> {
    const log: ActivityLog = {
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId,
      action,
      category,
      details,
      timestamp: new Date().toISOString(),
      ipAddress,
      meta,
    };
    await runSql(
      `INSERT INTO activity_logs (id, user_id, action, category, details, ip_address, meta_json, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?);`,
      [
        log.id,
        userId,
        action,
        category,
        details,
        ipAddress || null,
        meta ? JSON.stringify(meta) : null,
        log.timestamp,
      ]
    );
    return log;
  }

  async getUserUrls(userId: string): Promise<ProfileUrls | undefined> {
    const user = await this.getUserById(userId);
    return user?.savedUrls;
  }

  async updateUserProfile(userId: string, updates: Partial<UserAccount>): Promise<UserAccount | undefined> {
    const user = await this.getUserById(userId);
    if (!user) return undefined;
    if (updates.name) user.name = updates.name;
    if (updates.title) user.title = updates.title;
    if (updates.location) user.location = updates.location;
    if (updates.avatarUrl) user.avatarUrl = updates.avatarUrl;
    await this.insertUserRecord(user);
    return this.sanitizeUser(user);
  }

  async changePassword(userId: string, newPassword: string): Promise<boolean> {
    const user = await this.getUserById(userId);
    if (!user) return false;
    const hashed = hashPassword(newPassword);
    user.passwordHash = hashed.hash;
    user.passwordSalt = hashed.salt;
    user.tokenVersion = (user.tokenVersion || 1) + 1; // Immediately invalidates all existing stateless HMAC sessions
    await this.insertUserRecord(user);

    // Evict user sessions from DB and memory map
    for (const [t, uid] of this.userTokensMap.entries()) {
      if (uid === userId) this.userTokensMap.delete(t);
    }
    await runSql('DELETE FROM user_tokens WHERE user_id = ?;', [userId]);
    return true;
  }

  async revokeToken(token: string): Promise<boolean> {
    // Do not report successful logout if durable revocation failed.
    const result = await runSql('DELETE FROM user_tokens WHERE token = ?;', [token]);
    this.userTokensMap.delete(token);
    return result.changes > 0;
  }

  async revokeAllUserSessions(userId: string): Promise<boolean> {
    const user = await this.getUserById(userId);
    if (!user) return false;
    user.tokenVersion = (user.tokenVersion || 1) + 1;
    await this.insertUserRecord(user);
    for (const [t, uid] of this.userTokensMap.entries()) {
      if (uid === userId) this.userTokensMap.delete(t);
    }
    await runSql('DELETE FROM user_tokens WHERE user_id = ?;', [userId]);
    return true;
  }

  async deleteUserAccount(userId: string): Promise<boolean> {
    if (!userId || typeof userId !== 'string') {
      throw new Error('A valid account ID is required.');
    }
    await getDb();

    const statements = [
      'DELETE FROM user_tokens WHERE user_id = ?;',
      'DELETE FROM candidate_analyses WHERE user_id = ?;',
      'DELETE FROM job_applications WHERE user_id = ?;',
      'DELETE FROM agent_tasks WHERE user_id = ?;',
      'DELETE FROM chat_messages WHERE user_id = ?;',
      'DELETE FROM activity_logs WHERE user_id = ?;',
      'DELETE FROM users WHERE id = ?;',
    ];

    // Account deletion is one transaction in both supported database engines.
    // Financial ledger retention follows the payment-provider/legal retention policy;
    // payment_orders are currently removed by their declared user FK cascade.
    if (pgPool) {
      const client = await pgPool.connect();
      try {
        await client.query('BEGIN');
        for (const statement of statements) {
          await client.query(convertParamsForPg(statement), [userId]);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    } else {
      dbInstance!.run('BEGIN TRANSACTION');
      try {
        for (const statement of statements) {
          dbInstance!.run(statement, [userId]);
        }
        dbInstance!.run('COMMIT');
        persistDb();
      } catch (error) {
        dbInstance!.run('ROLLBACK');
        persistDb();
        throw error;
      }
    }

    for (const [token, ownerId] of this.userTokensMap.entries()) {
      if (ownerId === userId) this.userTokensMap.delete(token);
    }
    return true;
  }

  async updateJob(jobId: string, updates: Partial<JobApplication>, userId: string): Promise<JobApplication | undefined> {
    const job = await this.getJobForUser(jobId, userId);
    if (!job) return undefined;
    const updated: JobApplication = {
      ...job,
      ...updates,
      id: job.id,
      userId: job.userId,
      createdAt: job.createdAt,
      updatedAt: new Date().toISOString(),
    };
    await this.saveJob(updated);
    return updated;
  }

  async updateJobStatus(jobId: string, status: JobApplication['status'], notes: string | undefined, userId: string): Promise<JobApplication | undefined> {
    const job = await this.getJobForUser(jobId, userId);
    if (!job) return undefined;
    job.status = status;
    if (notes !== undefined) job.notes = notes;
    job.updatedAt = new Date().toISOString();
    await this.saveJob(job);
    return job;
  }

  async exportUserData(userId: string): Promise<Record<string, any>> {
    const user = await this.getUserById(userId);
    const analysis = await this.getAnalysis(userId);
    const jobs = await this.getAllJobs(userId);
    const chatHistory = await this.getChatHistory(userId);
    const activityLogs = await this.getActivityLogs(userId);

    return {
      exportedAt: new Date().toISOString(),
      exportType: 'account-data-export',
      disclaimer: 'Application-provided account data only; this export is not a legal compliance certification and may not include backups or third-party provider records.',
      user: user ? this.sanitizeUser(user) : null,
      savedPlatformUrls: user?.savedUrls || null,
      aggregatedCandidateProfile: analysis || null,
      jobApplicationRecords: jobs,
      chatHistory,
      activityLogs,
    };
  }

  async importUserData(userId: string, payload: any): Promise<boolean> {
    try {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;

      if (payload.aggregatedCandidateProfile && typeof payload.aggregatedCandidateProfile === 'object') {
        await this.saveAnalysis({ ...payload.aggregatedCandidateProfile, userId });
      }

      if (Array.isArray(payload.jobApplicationRecords)) {
        if (payload.jobApplicationRecords.length > 500) return false;
        for (const imported of payload.jobApplicationRecords) {
          if (!imported || typeof imported !== 'object' || Array.isArray(imported)) continue;
          if (typeof imported.jobTitle !== 'string' || typeof imported.companyName !== 'string' ||
              !imported.applicationPackage || typeof imported.applicationPackage !== 'object') continue;

          const now = new Date().toISOString();
          const status = ['draft', 'prepared', 'applied', 'interviewing', 'offer', 'archived'].includes(imported.status)
            ? imported.status
            : 'prepared';
          const job: JobApplication = {
            id: `job-${randomUUID()}`,
            userId,
            createdAt: now,
            updatedAt: now,
            jobTitle: imported.jobTitle.slice(0, 250),
            companyName: imported.companyName.slice(0, 250),
            targetPlatform: typeof imported.targetPlatform === 'string' ? imported.targetPlatform as JobApplication['targetPlatform'] : 'wellfound',
            jobUrl: typeof imported.jobUrl === 'string' ? imported.jobUrl.slice(0, 2048) : undefined,
            jobDescription: typeof imported.jobDescription === 'string' ? imported.jobDescription.slice(0, 50000) : '',
            salaryExpectation: typeof imported.salaryExpectation === 'string' ? imported.salaryExpectation.slice(0, 500) : undefined,
            noticePeriod: typeof imported.noticePeriod === 'string' ? imported.noticePeriod.slice(0, 200) : undefined,
            status,
            applicationPackage: imported.applicationPackage,
            offerDetails: imported.offerDetails && typeof imported.offerDetails === 'object' ? imported.offerDetails : undefined,
            notes: typeof imported.notes === 'string' ? imported.notes.slice(0, 5000) : undefined,
            appliedDate: typeof imported.appliedDate === 'string' ? imported.appliedDate.slice(0, 50) : undefined,
          };
          await this.saveJob(job);
        }
      }

      if (payload.savedPlatformUrls && typeof payload.savedPlatformUrls === 'object') {
        const safeUrls: ProfileUrls = {
          linkedin: typeof payload.savedPlatformUrls.linkedin === 'string' ? payload.savedPlatformUrls.linkedin.slice(0, 2048) : '',
          github: typeof payload.savedPlatformUrls.github === 'string' ? payload.savedPlatformUrls.github.slice(0, 2048) : '',
          leetcode: typeof payload.savedPlatformUrls.leetcode === 'string' ? payload.savedPlatformUrls.leetcode.slice(0, 2048) : '',
          substack: typeof payload.savedPlatformUrls.substack === 'string' ? payload.savedPlatformUrls.substack.slice(0, 2048) : '',
          twitter: typeof payload.savedPlatformUrls.twitter === 'string' ? payload.savedPlatformUrls.twitter.slice(0, 2048) : '',
        };
        await this.saveUserUrls(userId, safeUrls);
      }
      return true;
    } catch (err) {
      console.warn('[SQLiteDatabase] Import error:', err);
      return false;
    }
  }

  private mapUserRow(row: any): StoredUser {
    let savedUrls: ProfileUrls | undefined;
    try {
      if (row.saved_urls) savedUrls = JSON.parse(row.saved_urls);
    } catch {
      // ignore
    }

    return {
      id: row.id,
      name: row.name,
      email: row.email,
      isVerified: Boolean(row.is_verified),
      title: row.title || undefined,
      location: row.location || undefined,
      avatarUrl: row.avatar_url || undefined,
      verificationCode: row.verification_code || undefined,
      verificationCodeExpiresAt: row.verification_code_expires_at || undefined,
      tokenVersion: row.token_version ? Number(row.token_version) : 1,
      passwordHash: row.password_hash || undefined,
      passwordSalt: row.password_salt || undefined,
      tier: (row.tier as any) || 'free',
      stripeCustomerId: row.stripe_customer_id || undefined,
      stripeSubscriptionId: row.stripe_subscription_id || undefined,
      subscriptionStatus: row.subscription_status || 'active',
      subscriptionExpiresAt: row.subscription_expires_at || undefined,
      subscriptionPaymentOrderId: row.subscription_payment_order_id || undefined,
      savedUrls,
      createdAt: row.created_at,
    };
  }

  async updateUserSubscription(
    userId: string,
    tier: 'free' | 'pro' | 'executive',
    stripeCustomerId?: string,
    stripeSubscriptionId?: string,
    status: string = 'active',
    expiresAt?: string
  ): Promise<UserAccount | undefined> {
    const user = await this.getUserById(userId);
    if (!user) return undefined;
    user.tier = tier;
    if (stripeCustomerId) user.stripeCustomerId = stripeCustomerId;
    if (stripeSubscriptionId) user.stripeSubscriptionId = stripeSubscriptionId;
    user.subscriptionStatus = status;
    if (expiresAt) user.subscriptionExpiresAt = expiresAt;
    await this.insertUserRecord(user);
    return this.sanitizeUser(user);
  }

  async getAppliedMigrations(): Promise<MigrationRecord[]> {
    await getDb();
    return getMigrationStatus(pgPool, dbInstance);
  }

  public sanitizeUser(user: StoredUser): UserAccount {
    const { passwordHash, passwordSalt, verificationCode, verificationCodeExpiresAt, savedUrls, subscriptionPaymentOrderId, ...rest } = user;
    return rest;
  }
}

export const db = new SQLiteDatabase();
