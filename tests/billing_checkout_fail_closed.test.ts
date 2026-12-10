import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../server/app';
import { db } from '../server/sqlite_db';

describe('Paid checkout fail-closed contract', () => {
  let server: Server;
  let baseUrl: string;
  let token: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_configured_key';
    process.env.RAZORPAY_KEY_SECRET = 'configured_test_secret';

    const app = await createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port');
    baseUrl = `http://127.0.0.1:${address.port}`;

    const email = `billing-checkout-${Date.now()}@example.org`;
    const created = await db.createUser('Billing Test', email, 'StrongPassword!2026');
    await db.verifyEmail(email, created.code);
    token = created.token;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
  });

  it('requires an authenticated account before checkout', async () => {
    const response = await fetch(`${baseUrl}/api/billing/razorpay/create-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: 'pro', cycle: 'monthly', currency: 'INR' }),
    });

    expect(response.status).toBe(401);
  });

  it('persists a server-priced order and ignores client price and owner fields', async () => {
    const realFetch = globalThis.fetch.bind(globalThis);
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const orderRequest = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        id: 'order_provider_test_123',
        amount: orderRequest.amount,
        currency: orderRequest.currency,
        receipt: orderRequest.receipt,
        status: 'created',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });

    try {
      const response = await realFetch(`${baseUrl}/api/billing/razorpay/create-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          tier: 'pro',
          cycle: 'monthly',
          currency: 'USD',
          amount: 1,
          userId: 'attacker-controlled-user',
        }),
      });

      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body.amount).toBe(199900);
      expect(body.currency).toBe('INR');
      expect(body.orderId).toBe('order_provider_test_123');

      expect(providerFetch).toHaveBeenCalledTimes(1);
      const [, init] = providerFetch.mock.calls[0];
      const providerBody = JSON.parse(String(init?.body));
      expect(providerBody.amount).toBe(199900);
      expect(providerBody.currency).toBe('INR');
      expect(providerBody.notes.userId).not.toBe('attacker-controlled-user');
      expect(providerBody.notes.planId).toBe('pro');
      expect(providerBody.notes.billingCycle).toBe('monthly');
    } finally {
      providerFetch.mockRestore();
    }
  });

  it('never creates a provider order until durable order persistence and reconciliation exist', async () => {
    const response = await fetch(`${baseUrl}/api/billing/razorpay/create-order`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        tier: 'pro',
        cycle: 'monthly',
        currency: 'INR',
        amount: 1,
        userId: 'attacker-controlled-user',
      }),
    });

    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.code).toBe('PAID_CHECKOUT_DISABLED');
    expect(body.error).toContain('No payment has been initiated');
  });
});
