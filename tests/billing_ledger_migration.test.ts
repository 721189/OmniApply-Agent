import { afterEach, describe, expect, it } from 'vitest';
import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';
import { runSqliteMigrations } from '../server/migrations';

describe('durable payment ledger migration', () => {
  let database: SqlJsDatabase | undefined;

  afterEach(() => {
    database?.close();
    database = undefined;
  });

  it('creates constrained order and webhook ledgers and is safe to rerun', async () => {
    const SQL = await initSqlJs();
    database = new SQL.Database();

    const firstRun = runSqliteMigrations(database);
    expect(firstRun.some((migration) => migration.version === 5)).toBe(true);
    expect(firstRun.some((migration) => migration.version === 6)).toBe(true);

    const tables = database.exec(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('payment_orders', 'payment_webhook_events') ORDER BY name"
    );
    expect(tables[0]?.values).toEqual([
      ['payment_orders'],
      ['payment_webhook_events'],
    ]);

    const orderColumns = database.exec('PRAGMA table_info(payment_orders)');
    const columnNames = orderColumns[0]?.values.map((row) => row[1]);
    expect(columnNames).toContain('user_id');
    expect(columnNames).toContain('plan_id');
    expect(columnNames).toContain('billing_cycle');
    expect(columnNames).toContain('amount_minor');
    expect(columnNames).toContain('provider_order_id');
    expect(columnNames).toContain('provider_payment_id');
    expect(columnNames).toContain('expires_at');

    const userColumns = database.exec('PRAGMA table_info(users)');
    expect(userColumns[0]?.values.map((row) => row[1])).toContain('subscription_payment_order_id');

    const secondRun = runSqliteMigrations(database);
    expect(secondRun.some((migration) => migration.version === 5 || migration.version === 6)).toBe(false);
  });

  it('does not mark a partially applied payment migration as successful', async () => {
    const SQL = await initSqlJs();
    database = new SQL.Database();
    database.run('CREATE TABLE payment_orders (id TEXT PRIMARY KEY)');

    expect(() => runSqliteMigrations(database!)).toThrow(/Failed to apply SQLite migration v5/);
    const applied = database.exec('SELECT version FROM schema_migrations WHERE version = 5');
    expect(applied).toHaveLength(0);
  });

  it('rejects unsupported plans, currencies, and non-positive amounts', async () => {
    const SQL = await initSqlJs();
    database = new SQL.Database();
    runSqliteMigrations(database);

    database.run(
      "INSERT INTO users (id, name, email) VALUES ('user-1', 'Test User', 'test@example.org')"
    );

    const insertOrder = (plan: string, currency: string, amount: number) => {
      database!.run(
        `INSERT INTO payment_orders
          (id, user_id, provider, receipt, plan_id, billing_cycle, amount_minor, currency, status, expires_at)
         VALUES (?, 'user-1', 'razorpay', ?, ?, 'monthly', ?, ?, 'creating', '2030-01-01T00:00:00.000Z')`,
        [crypto.randomUUID(), crypto.randomUUID(), plan, amount, currency]
      );
    };

    expect(() => insertOrder('free', 'INR', 100)).toThrow();
    expect(() => insertOrder('pro', 'EUR', 100)).toThrow();
    expect(() => insertOrder('pro', 'INR', 0)).toThrow();
  });
});
