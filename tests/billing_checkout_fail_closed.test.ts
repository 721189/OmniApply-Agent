import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import { createApp } from '../server/app';
import { db } from '../server/sqlite_db';

describe('Paid checkout fail-closed contract', () => {
  let server: Server;
  let baseUrl: string;
  let token: string;
  let userId: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_configured_key';
    process.env.RAZORPAY_KEY_SECRET = 'configured_test_secret';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'configured_webhook_test_secret';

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
    userId = created.user.id;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
  });

  it('durably deduplicates valid signed webhook events without activating access', async () => {
    const rawBody = JSON.stringify({
      event: 'payment.authorized',
      payload: { payment: { entity: { order_id: 'order_unmatched_test' } } },
    });
    const signature = createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(Buffer.from(rawBody))
      .digest('hex');
    const headers = {
      'Content-Type': 'application/json',
      'x-razorpay-signature': signature,
      'x-razorpay-event-id': 'evt-billing-idempotency-test',
    };

    const first = await fetch(`${baseUrl}/api/billing/razorpay/webhook`, {
      method: 'POST', headers, body: rawBody,
    });
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.accepted).toBe(true);
    expect(firstBody.processed).toBe(true);

    const duplicate = await fetch(`${baseUrl}/api/billing/razorpay/webhook`, {
      method: 'POST', headers, body: rawBody,
    });
    expect(duplicate.status).toBe(200);
    const duplicateBody = await duplicate.json();
    expect(duplicateBody.duplicate).toBe(true);
    expect(duplicateBody.processed).toBe(true);

    const alteredBody = JSON.stringify({
      event: 'payment.failed',
      payload: { payment: { entity: { order_id: 'order_unmatched_test' } } },
    });
    const alteredSignature = createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(Buffer.from(alteredBody))
      .digest('hex');
    const conflict = await fetch(`${baseUrl}/api/billing/razorpay/webhook`, {
      method: 'POST',
      headers: { ...headers, 'x-razorpay-signature': alteredSignature },
      body: alteredBody,
    });
    expect(conflict.status).toBe(409);
  });

  it('reconciles signed payment.captured webhooks and activates the owner-bound plan', async () => {
    const orderId = randomUUID();
    const providerOrderId = 'order_WebhookCapture123';
    const paymentId = 'pay_WebhookCapture123';
    await db.createPaymentOrderRecord({
      id: orderId,
      userId,
      receipt: `receipt_${orderId.replace(/-/g, '')}`,
      planId: 'pro',
      billingCycle: 'monthly',
      amountMinor: 199900,
      currency: 'INR',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    await db.attachProviderOrderToPayment({ id: orderId, userId, providerOrderId });

    const rawBody = JSON.stringify({
      event: 'payment.captured',
      payload: { payment: { entity: { id: paymentId, order_id: providerOrderId } } },
    });
    const signature = createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(Buffer.from(rawBody))
      .digest('hex');
    const realFetch = globalThis.fetch.bind(globalThis);
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({
        id: paymentId,
        order_id: providerOrderId,
        amount: 199900,
        currency: 'INR',
        status: 'captured',
        captured: true,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    const headers = {
      'Content-Type': 'application/json',
      'x-razorpay-signature': signature,
      'x-razorpay-event-id': 'evt-captured-webhook-test',
    };

    try {
      const response = await realFetch(`${baseUrl}/api/billing/razorpay/webhook`, {
        method: 'POST', headers, body: rawBody,
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.processed).toBe(true);
      expect(body.alreadyActivated).toBe(false);

      const updatedUser = await db.getUserById(userId);
      expect(updatedUser?.tier).toBe('pro');
      expect(updatedUser?.subscriptionStatus).toBe('active');

      const duplicate = await realFetch(`${baseUrl}/api/billing/razorpay/webhook`, {
        method: 'POST', headers, body: rawBody,
      });
      expect(duplicate.status).toBe(200);
      expect((await duplicate.json()).duplicate).toBe(true);
      expect(providerFetch).toHaveBeenCalledTimes(1);
    } finally {
      providerFetch.mockRestore();
    }
  });

  it('activates only a matching captured payment once and grants the server-stored plan', async () => {
    const orderId = randomUUID();
    await db.createPaymentOrderRecord({
      id: orderId,
      userId,
      receipt: `receipt_${orderId.replace(/-/g, '')}`,
      planId: 'pro',
      billingCycle: 'monthly',
      amountMinor: 199900,
      currency: 'INR',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    expect(await db.attachProviderOrderToPayment({
      id: orderId,
      userId,
      providerOrderId: `order_${orderId.replace(/-/g, '')}`,
    })).toBe(true);

    const wrongAmount = await db.activateCapturedPaymentOrder({
      orderId, userId, paymentId: 'pay_wrong_amount', amountMinor: 1, currency: 'INR',
    });
    expect(wrongAmount).toBe('not_eligible');

    const activated = await db.activateCapturedPaymentOrder({
      orderId, userId, paymentId: 'pay_valid_capture', amountMinor: 199900, currency: 'INR',
    });
    expect(activated).toBe('activated');

    const duplicate = await db.activateCapturedPaymentOrder({
      orderId, userId, paymentId: 'pay_valid_capture', amountMinor: 199900, currency: 'INR',
    });
    expect(duplicate).toBe('already_activated');

    const updatedUser = await db.getUserById(userId);
    expect(updatedUser?.tier).toBe('pro');
    expect(updatedUser?.subscriptionStatus).toBe('active');
    expect(new Date(updatedUser?.subscriptionExpiresAt || 0).getTime()).toBeGreaterThan(Date.now());

    await db.insertUserRecord(updatedUser!);
    const reloadedUser = await db.getUserById(userId);
    expect(reloadedUser?.subscriptionPaymentOrderId).toBe(orderId);
    expect(await db.getPaymentOrderForUser(`order_${orderId.replace(/-/g, '')}`, userId)).toBeDefined();
  });

  it('verifies provider-captured status before atomically activating the stored subscription', async () => {
    const orderId = randomUUID();
    const providerOrderId = 'order_VerifyTest123';
    const paymentId = 'pay_VerifyTest123';
    await db.createPaymentOrderRecord({
      id: orderId,
      userId,
      receipt: `receipt_${orderId.replace(/-/g, '')}`,
      planId: 'executive',
      billingCycle: 'quarterly',
      amountMinor: 599900,
      currency: 'INR',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    await db.attachProviderOrderToPayment({ id: orderId, userId, providerOrderId });

    const signature = createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
      .update(`${providerOrderId}|${paymentId}`)
      .digest('hex');
    const realFetch = globalThis.fetch.bind(globalThis);
    const providerFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({
        id: paymentId,
        order_id: providerOrderId,
        amount: 599900,
        currency: 'INR',
        status: 'captured',
        captured: true,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );

    try {
      const response = await realFetch(`${baseUrl}/api/billing/razorpay/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          razorpay_order_id: providerOrderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: signature,
          tier: 'pro',
        }),
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.success).toBe(true);
      expect(body.user.tier).toBe('executive');
      expect(body.user.subscriptionStatus).toBe('active');
      expect(providerFetch).toHaveBeenCalledTimes(1);

      const duplicate = await realFetch(`${baseUrl}/api/billing/razorpay/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          razorpay_order_id: providerOrderId,
          razorpay_payment_id: paymentId,
          razorpay_signature: signature,
        }),
      });
      expect(duplicate.status).toBe(200);
      expect((await duplicate.json()).alreadyActivated).toBe(true);
    } finally {
      providerFetch.mockRestore();
    }
  });

  it('does not expose internal Razorpay payment or order identifiers in subscription responses', async () => {
    const response = await fetch(`${baseUrl}/api/billing/subscription`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).not.toHaveProperty('razorpayPaymentId');
    expect(body).not.toHaveProperty('razorpayOrderId');
    expect(body).toHaveProperty('tier');
    expect(body).toHaveProperty('limits');
  });

  it('requires an authenticated account before checkout', async () => {
    const response = await fetch(`${baseUrl}/api/billing/razorpay/create-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tier: 'pro', cycle: 'monthly', currency: 'INR' }),
    });

    expect(response.status).toBe(401);
  });

  it('keeps provider checkout disabled until captured-payment reconciliation is implemented', async () => {
    const response = await fetch(`${baseUrl}/api/billing/razorpay/create-order`, {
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

    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.code).toBe('PAID_CHECKOUT_DISABLED');
    expect(body.error).toContain('No payment has been initiated');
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
  it('extends a valid paid term when a later captured order is purchased', async () => {
    const currentExpiry = new Date(Date.now() + 25 * 24 * 60 * 60 * 1000);
    await db.updateUserSubscription(userId, 'pro', undefined, undefined, 'active', currentExpiry.toISOString());

    const orderId = randomUUID();
    await db.createPaymentOrderRecord({
      id: orderId,
      userId,
      receipt: `receipt_${orderId.replace(/-/g, '')}`,
      planId: 'pro',
      billingCycle: 'monthly',
      amountMinor: 199900,
      currency: 'INR',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });
    const providerOrderId = `order_${orderId.replace(/-/g, '')}`;
    expect(await db.attachProviderOrderToPayment({ id: orderId, userId, providerOrderId })).toBe(true);

    expect(await db.activateCapturedPaymentOrder({
      orderId, userId, paymentId: `pay_${orderId.replace(/-/g, '')}`,
      amountMinor: 199900, currency: 'INR',
    })).toBe('activated');

    const renewed = await db.getUserById(userId);
    const renewedExpiry = new Date(renewed?.subscriptionExpiresAt || 0).getTime();
    expect(renewed?.tier).toBe('pro');
    expect(renewedExpiry).toBeGreaterThan(currentExpiry.getTime() + 27 * 24 * 60 * 60 * 1000);
    expect(renewedExpiry).toBeLessThan(currentExpiry.getTime() + 32 * 24 * 60 * 60 * 1000);
  });

  it('downgrades an expired paid entitlement during account lookup', async () => {
    const email = `expired-entitlement-${randomUUID()}@example.org`;
    const created = await db.createUser('Expired Plan Test', email, 'StrongPassword!2026');
    await db.verifyEmail(email, created.code);
    await db.updateUserSubscription(
      created.user.id, 'executive', undefined, undefined, 'active',
      new Date(Date.now() - 60 * 1000).toISOString()
    );

    const expired = await db.getUserById(created.user.id);
    expect(expired?.tier).toBe('free');
    expect(expired?.subscriptionStatus).toBe('expired');
  });

  it('grants the purchased term when Razorpay confirms a capture after local order expiry', async () => {
    const email = `late-capture-${randomUUID()}@example.org`;
    const created = await db.createUser('Late Capture Test', email, 'StrongPassword!2026');
    await db.verifyEmail(email, created.code);
    const lateOrderId = randomUUID();
    await db.createPaymentOrderRecord({
      id: lateOrderId,
      userId: created.user.id,
      receipt: `receipt_${lateOrderId.replace(/-/g, '')}`,
      planId: 'pro',
      billingCycle: 'monthly',
      amountMinor: 199900,
      currency: 'INR',
      expiresAt: new Date(Date.now() - 60 * 1000).toISOString(),
    });
    const lateProviderOrderId = `order_${lateOrderId.replace(/-/g, '')}`;
    expect(await db.attachProviderOrderToPayment({
      id: lateOrderId, userId: created.user.id, providerOrderId: lateProviderOrderId,
    })).toBe(true);

    // A later reservation sweeps the old unpaid order into the expired state.
    await db.reservePaymentOrderRecord({
      id: randomUUID(),
      userId: created.user.id,
      receipt: `receipt_${randomUUID().replace(/-/g, '')}`,
      planId: 'pro',
      billingCycle: 'monthly',
      amountMinor: 199900,
      currency: 'INR',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    });

    const result = await db.activateCapturedPaymentOrder({
      orderId: lateOrderId,
      userId: created.user.id,
      paymentId: `pay_${lateOrderId.replace(/-/g, '')}`,
      amountMinor: 199900,
      currency: 'INR',
    });
    expect(result).toBe('activated');
    const updated = await db.getUserById(created.user.id);
    expect(updated?.tier).toBe('pro');
    expect(updated?.subscriptionStatus).toBe('active');
  });

  it('serializes concurrent reservations and permits only one active unpaid order per account', async () => {
    const reserve = (id: string) => db.reservePaymentOrderRecord({
      id,
      userId,
      receipt: `receipt_${id.replace(/-/g, '')}`,
      planId: 'pro',
      billingCycle: 'monthly',
      amountMinor: 199900,
      currency: 'INR',
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    });

    const [first, second] = await Promise.all([
      reserve(randomUUID()),
      reserve(randomUUID()),
    ]);

    expect([first, second].filter((result) => result.created)).toHaveLength(1);
    const rejected = [first, second].find((result) => !result.created);
    expect(rejected).toBeDefined();
    if (rejected && 'expiresAt' in rejected) {
      expect(new Date(rejected.expiresAt).getTime()).toBeGreaterThan(Date.now());
    }

    const third = await reserve(randomUUID());
    expect(third.created).toBe(false);
  });

});
