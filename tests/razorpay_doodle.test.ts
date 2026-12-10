import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { 
  getRazorpayConfig, 
  createRazorpayOrder, 
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  getDoodleLinks 
} from '../server/services/razorpay';
import { db } from '../server/sqlite_db';

describe('Razorpay & Doodle Integration Service', () => {
  it('should return valid Razorpay configuration with fallback sandbox mode', () => {
    const config = getRazorpayConfig();
    expect(config).toBeDefined();
    expect(config.currency).toBe('INR');
    expect(typeof config.isSandbox).toBe('boolean');
    expect(config.keyId).toBeDefined();
  });

  it('should generate valid Doodle scheduling and polling links', () => {
    const links = getDoodleLinks('Tech Candidate', 'Meta Technical Screen');
    expect(links).toBeDefined();
    expect(links.bookingUrl).toContain('doodle.com');
    expect(links.pollUrl).toContain('doodle.com/create');
    expect(links.pollUrl).toContain(encodeURIComponent('Interview Availability: Tech Candidate - Meta Technical Screen'));
  });

  it('must not fabricate sandbox orders when live Razorpay credentials are unavailable', async () => {
    const previousKey = process.env.RAZORPAY_KEY_ID;
    const previousSecret = process.env.RAZORPAY_KEY_SECRET;
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    try {
      await expect(createRazorpayOrder({
        tier: 'pro',
        cycle: 'monthly',
        currency: 'INR',
        userId: 'test_user_123',
      })).rejects.toThrow(/not configured|order creation failed/i);
    } finally {
      if (previousKey === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = previousKey;
      if (previousSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = previousSecret;
    }
  });

  it('verifies Razorpay webhook signatures over exact raw bytes', () => {
    const secret = 'webhook-test-secret';
    const rawBody = Buffer.from('{"event":"payment.captured","payload":{"id":"evt_1"}}');
    const signature = createHmac('sha256', secret).update(rawBody).digest('hex');

    expect(verifyRazorpayWebhookSignature(rawBody, signature, secret)).toBe(true);
    expect(verifyRazorpayWebhookSignature(Buffer.from(rawBody.toString() + ' '), signature, secret)).toBe(false);
    expect(verifyRazorpayWebhookSignature(rawBody, 'not-a-signature', secret)).toBe(false);
    expect(verifyRazorpayWebhookSignature(rawBody, signature, undefined)).toBe(false);
  });

  it('accepts a valid HMAC for a correctly formatted Razorpay order and payment ID', () => {
    const previousKey = process.env.RAZORPAY_KEY_ID;
    const previousSecret = process.env.RAZORPAY_KEY_SECRET;
    const secret = 'valid-test-secret';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_valid_key';
    process.env.RAZORPAY_KEY_SECRET = secret;
    try {
      const orderId = 'order_Abc123456789';
      const paymentId = 'pay_Xyz987654321';
      const signature = createHmac('sha256', secret)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');
      expect(verifyRazorpayPaymentSignature(orderId, paymentId, signature)).toBe(true);
    } finally {
      if (previousKey === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = previousKey;
      if (previousSecret === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = previousSecret;
    }
  });

  it('must reject synthetic sandbox signatures', () => {
    expect(verifyRazorpayPaymentSignature(
      'order_sandbox_12345',
      'pay_sandbox_67890',
      'sig_sandbox_verified'
    )).toBe(false);
  });

  it('should reject forged payment signatures', () => {
    const isInvalid = verifyRazorpayPaymentSignature(
      'order_sandbox_12345',
      'pay_sandbox_67890',
      'forged_invalid_signature'
    );
    expect(isInvalid).toBe(false);
  });
});
