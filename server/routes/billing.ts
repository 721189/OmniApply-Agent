import { Router, Request, Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { db } from '../db';
import { getUserFromReq, getOrSetGuestId } from '../middleware/auth';
import { 
  getRazorpayConfig, 
  getDoodleLinks,
  createRazorpayOrder,
  verifyRazorpayWebhookSignature,
  verifyRazorpayPaymentSignature,
  fetchRazorpayPayment,
  RAZORPAY_TIERS 
} from '../services/razorpay';

export const billingRouter = Router();

// Hard fail-closed gate: provider order creation remains disabled until the
// captured-payment verification and signed webhook reconciliation paths ship.
const PAYMENT_RECONCILIATION_READY = false;


/**
 * Public tier pricing and feature specifications (Razorpay & Doodle Powered)
 */
billingRouter.get('/pricing', (_req: Request, res: Response) => {
  const config = getRazorpayConfig();

  res.json({
    gateway: 'razorpay',
    currency: config.currency,
    isConfigured: config.isConfigured,
    doodleBookingUrl: config.doodleBookingUrl,
    tiers: [
      {
        id: 'free',
        name: RAZORPAY_TIERS.free.name,
        priceINR: RAZORPAY_TIERS.free.priceINR,
        priceUSD: RAZORPAY_TIERS.free.priceUSD,
        interval: RAZORPAY_TIERS.free.interval,
        headline: RAZORPAY_TIERS.free.headline,
        features: RAZORPAY_TIERS.free.features,
        cta: 'Current Plan',
        popular: false,
      },
      {
        id: 'pro',
        name: RAZORPAY_TIERS.pro.name,
        priceINR: RAZORPAY_TIERS.pro.priceINR,
        priceUSD: RAZORPAY_TIERS.pro.priceUSD,
        priceQuarterlyINR: RAZORPAY_TIERS.pro.priceQuarterlyINR,
        priceQuarterlyUSD: RAZORPAY_TIERS.pro.priceQuarterlyUSD,
        interval: RAZORPAY_TIERS.pro.interval,
        headline: RAZORPAY_TIERS.pro.headline,
        features: RAZORPAY_TIERS.pro.features,
        cta: 'Upgrade with Razorpay',
        popular: true,
        badge: 'Most Popular',
      },
      {
        id: 'executive',
        name: RAZORPAY_TIERS.executive.name,
        priceINR: RAZORPAY_TIERS.executive.priceINR,
        priceUSD: RAZORPAY_TIERS.executive.priceUSD,
        interval: RAZORPAY_TIERS.executive.interval,
        headline: RAZORPAY_TIERS.executive.headline,
        features: RAZORPAY_TIERS.executive.features,
        cta: 'Get Executive Pass',
        popular: false,
        badge: 'Venture & Exec',
        doodleIntegration: true,
      },
    ],
  });
});

/**
 * Public Razorpay and Doodle client configuration
 */
billingRouter.get('/config', (_req: Request, res: Response) => {
  const config = getRazorpayConfig();
  res.json({
    gateway: 'razorpay',
    keyId: config.keyId,
    isSandbox: !config.isConfigured,
    currency: config.currency,
    doodleBookingUrl: config.doodleBookingUrl,
  });
});

/**
 * Get active subscription status and usage limits for current user
 */
billingRouter.get('/subscription', async (req: Request, res: Response) => {
  try {
    const user = await getUserFromReq(req);
    const config = getRazorpayConfig();

    if (!user) {
      const guestId = getOrSetGuestId(req, res);
      return res.json({
        tier: 'free',
        status: 'active',
        isGuest: true,
        guestId,
        limits: {
          dossiersRemaining: 3,
          copilotQueriesRemaining: 8,
          canAccessMultiTouchSequencer: false,
          canAccessOfferSimulator: false,
        },
        doodleLinks: getDoodleLinks('Guest Candidate', 'Software Engineer'),
      });
    }

    const tier = user.tier || 'free';
    const isProOrAbove = tier === 'pro' || tier === 'executive';

    // Count user's existing applications this month
    const allJobs = await db.getAllJobs(user.id);
    const dossiersCount = allJobs.length;

    res.json({
      tier,
      status: user.subscriptionStatus || 'active',
      isGuest: false,
      // Provider identifiers are internal reconciliation data, not client-facing
      // subscription metadata. Expose only the entitlement state and expiry.
      expiresAt: user.subscriptionExpiresAt,
      limits: {
        dossiersRemaining: isProOrAbove ? 9999 : Math.max(0, 5 - dossiersCount),
        copilotQueriesRemaining: isProOrAbove ? 9999 : 10,
        canAccessMultiTouchSequencer: isProOrAbove,
        canAccessOfferSimulator: isProOrAbove,
      },
      doodleLinks: getDoodleLinks(user.name, user.title || 'Tech Professional'),
      gateway: 'razorpay',
    });
  } catch (err: any) {
    console.error('[Billing Subscription Error]:', err);
    res.status(500).json({ error: 'Failed to retrieve subscription status' });
  }
});

/**
 * Receive and durably deduplicate signed Razorpay webhook events.
 * Events are recorded for reconciliation only; this endpoint never grants access.
 */
billingRouter.post('/razorpay/webhook', async (req: Request, res: Response) => {
  const rawBody = (req as any).rawBody as Buffer | undefined;
  const signature = req.header('x-razorpay-signature');
  const eventId = req.header('x-razorpay-event-id');
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  if (!rawBody || !verifyRazorpayWebhookSignature(rawBody, signature, webhookSecret)) {
    return res.status(401).json({ error: 'Invalid webhook signature' });
  }
  if (!eventId || eventId.length > 255 || !/^[a-zA-Z0-9_:-]+$/.test(eventId)) {
    return res.status(400).json({ error: 'Invalid webhook event identifier' });
  }

  const eventType = req.body?.event;
  if (typeof eventType !== 'string' || eventType.length === 0 || eventType.length > 128) {
    return res.status(400).json({ error: 'Invalid webhook event type' });
  }

  const providerOrderId = req.body?.payload?.payment?.entity?.order_id;
  if (providerOrderId !== undefined && (typeof providerOrderId !== 'string' || providerOrderId.length > 255)) {
    return res.status(400).json({ error: 'Invalid provider order identifier' });
  }

  try {
    const result = await db.recordPaymentWebhookEvent({
      id: randomUUID(),
      providerEventId: eventId,
      eventType,
      providerOrderId,
      payloadSha256: createHash('sha256').update(rawBody).digest('hex'),
    });

    if (result === 'conflict') {
      console.error('[Billing] Webhook event ID was reused with a different signed payload');
      return res.status(409).json({ error: 'Webhook event identifier conflicts with a previously received payload' });
    }

    const priorStatus = await db.getPaymentWebhookEventStatus(eventId);
    if (priorStatus === 'processed' || priorStatus === 'ignored') {
      return res.status(200).json({ accepted: true, duplicate: true, processed: true });
    }

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const paymentEntity = req.body?.payload?.payment?.entity;
      const paymentId = paymentEntity?.id;
      if (
        typeof providerOrderId !== 'string' ||
        typeof paymentId !== 'string' ||
        !/^pay_[A-Za-z0-9]+$/.test(paymentId)
      ) {
        await db.setPaymentWebhookEventStatus(eventId, 'failed', 'invalid_payment_entity');
        return res.status(503).json({ error: 'Webhook payment details are incomplete; provider should retry' });
      }

      const order = await db.getPaymentOrderByProviderOrderId(providerOrderId);
      if (!order) {
        await db.setPaymentWebhookEventStatus(eventId, 'ignored', 'unknown_provider_order');
        return res.status(202).json({ accepted: true, processed: true, ignored: true });
      }

      let providerPayment;
      try {
        providerPayment = await fetchRazorpayPayment(paymentId);
      } catch {
        await db.setPaymentWebhookEventStatus(eventId, 'failed', 'provider_lookup_failed');
        return res.status(503).json({ error: 'Unable to reconcile payment with Razorpay; provider should retry' });
      }

      if (
        providerPayment.id !== paymentId ||
        providerPayment.order_id !== providerOrderId ||
        providerPayment.amount !== Number(order.amount_minor) ||
        providerPayment.currency !== order.currency ||
        providerPayment.status !== 'captured' ||
        providerPayment.captured !== true
      ) {
        await db.setPaymentWebhookEventStatus(eventId, 'failed', 'provider_payment_mismatch');
        return res.status(503).json({ error: 'Payment is not yet confirmed as captured; provider should retry' });
      }

      const activation = await db.activateCapturedPaymentOrder({
        orderId: order.id,
        userId: order.user_id,
        paymentId,
        amountMinor: providerPayment.amount,
        currency: providerPayment.currency as 'INR' | 'USD',
      });
      if (activation === 'not_eligible') {
        await db.setPaymentWebhookEventStatus(eventId, 'ignored', 'local_order_not_eligible');
        return res.status(202).json({ accepted: true, processed: true, ignored: true });
      }

      await db.setPaymentWebhookEventStatus(eventId, 'processed');
      return res.status(200).json({
        accepted: true,
        duplicate: result === 'duplicate',
        processed: true,
        alreadyActivated: activation === 'already_activated',
      });
    }

    // Payment failures are recorded but do not terminally fail an order:
    // Razorpay orders may have multiple payment attempts.
    await db.setPaymentWebhookEventStatus(eventId, 'ignored', 'unsupported_event');
    return res.status(200).json({ accepted: true, processed: true, ignored: true });
  } catch (error) {
    console.error('[Billing Webhook Error]: Failed to persist signed webhook event');
    return res.status(503).json({ error: 'Webhook could not be durably recorded; provider should retry' });
  }
});

/**
 * Create a Razorpay order only after persisting the server-authoritative
 * owner, plan, cycle, amount and currency. Client-supplied price/user fields
 * are intentionally ignored.
 */
billingRouter.post('/razorpay/create-order', async (req: Request, res: Response) => {
  try {
    const user = await getUserFromReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required to create a paid order' });
    }
    if (!PAYMENT_RECONCILIATION_READY) {
      return res.status(503).json({
        error: 'Paid checkout is temporarily unavailable. No payment has been initiated.',
        code: 'PAID_CHECKOUT_DISABLED',
      });
    }

    const planId = req.body?.tier;
    const billingCycle = req.body?.cycle;
    if (
      (planId !== 'pro' && planId !== 'executive') ||
      (billingCycle !== 'monthly' && billingCycle !== 'quarterly') ||
      (planId === 'executive' && billingCycle !== 'quarterly')
    ) {
      return res.status(400).json({ error: 'Unsupported plan or billing cycle' });
    }

    const config = getRazorpayConfig();
    if (!config.isConfigured) {
      return res.status(503).json({ error: 'Payment provider is not configured' });
    }

    const amountRupees = planId === 'executive'
      ? RAZORPAY_TIERS.executive.priceINR
      : billingCycle === 'quarterly'
        ? RAZORPAY_TIERS.pro.priceQuarterlyINR
        : RAZORPAY_TIERS.pro.priceINR;
    const amountMinor = amountRupees * 100;
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      return res.status(500).json({ error: 'Configured plan price is invalid' });
    }

    const id = randomUUID();
    const receipt = `oa_${id.replace(/-/g, '')}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    const reservation = await db.reservePaymentOrderRecord({
      id, userId: user.id, receipt, planId, billingCycle,
      amountMinor, currency: 'INR', expiresAt,
    });
    if ('expiresAt' in reservation) {
      return res.status(409).json({
        error: 'An unpaid payment order is already active for this account. Complete it or wait for it to expire before trying again.',
        code: 'PAYMENT_ORDER_ALREADY_OPEN',
        expiresAt: reservation.expiresAt,
      });
    }

    let providerOrder;
    try {
      providerOrder = await createRazorpayOrder({
        amount: amountMinor,
        tier: planId,
        cycle: billingCycle,
        currency: 'INR',
        receipt,
        userId: user.id,
        email: user.email,
        notes: { internalOrderId: id, userId: user.id, planId, billingCycle },
      });
    } catch {
      await db.markPaymentOrderCreationFailed(id, user.id);
      return res.status(502).json({ error: 'Payment provider could not create the order' });
    }

    if (
      providerOrder.amount !== amountMinor ||
      providerOrder.currency !== 'INR' ||
      providerOrder.receipt !== receipt ||
      typeof providerOrder.id !== 'string' ||
      !providerOrder.id.startsWith('order_')
    ) {
      await db.markPaymentOrderCreationFailed(id, user.id);
      console.error('[Billing] Provider order response did not match the persisted order contract');
      return res.status(502).json({ error: 'Payment provider returned an invalid order response' });
    }

    const attached = await db.attachProviderOrderToPayment({
      id, userId: user.id, providerOrderId: providerOrder.id,
    });
    if (!attached) {
      return res.status(503).json({ error: 'Order was created but could not be safely finalized; contact support before retrying' });
    }

    return res.status(201).json({
      success: true,
      id,
      orderId: providerOrder.id,
      amount: amountMinor,
      currency: 'INR',
      receipt,
      status: 'created',
      keyId: providerOrder.keyId,
      expiresAt,
    });
  } catch (error) {
    console.error('[Billing Create Order Error]:', error);
    return res.status(500).json({ error: 'Failed to create payment order' });
  }
});

/**
 * Verify Razorpay payment and activate subscription tier
 */
billingRouter.post('/razorpay/verify-payment', async (req: Request, res: Response) => {
  try {
    const user = await getUserFromReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required to activate plan subscription' });
    }

    const orderId = req.body?.razorpay_order_id;
    const paymentId = req.body?.razorpay_payment_id;
    const signature = req.body?.razorpay_signature;
    if (
      typeof orderId !== 'string' ||
      typeof paymentId !== 'string' ||
      typeof signature !== 'string' ||
      !/^order_[A-Za-z0-9]+$/.test(orderId) ||
      !/^pay_[A-Za-z0-9]+$/.test(paymentId)
    ) {
      return res.status(400).json({ error: 'Invalid payment verification details' });
    }

    if (!verifyRazorpayPaymentSignature(orderId, paymentId, signature)) {
      return res.status(400).json({ error: 'Payment signature verification failed' });
    }

    const order = await db.getPaymentOrderForUser(orderId, user.id);
    if (!order) {
      return res.status(404).json({ error: 'Payment order not found for this account' });
    }

    let providerPayment;
    try {
      providerPayment = await fetchRazorpayPayment(paymentId);
    } catch {
      return res.status(502).json({ error: 'Unable to confirm payment status with Razorpay; retry verification' });
    }

    if (
      providerPayment.id !== paymentId ||
      providerPayment.order_id !== orderId ||
      providerPayment.amount !== Number(order.amount_minor) ||
      providerPayment.currency !== order.currency ||
      providerPayment.status !== 'captured' ||
      providerPayment.captured !== true
    ) {
      return res.status(409).json({
        error: 'Payment is not confirmed as captured for this order; no subscription was activated',
      });
    }

    const activation = await db.activateCapturedPaymentOrder({
      orderId: order.id,
      userId: user.id,
      paymentId,
      amountMinor: providerPayment.amount,
      currency: providerPayment.currency as 'INR' | 'USD',
    });

    if (activation === 'not_eligible') {
      return res.status(409).json({ error: 'Payment order is expired, mismatched or no longer eligible' });
    }

    const updatedUser = await db.getUserById(user.id);
    if (!updatedUser) {
      return res.status(500).json({ error: 'Subscription was activated but account could not be reloaded' });
    }

    return res.json({
      success: true,
      alreadyActivated: activation === 'already_activated',
      user: db.sanitizeUser(updatedUser),
    });
  } catch (error) {
    console.error('[Billing Verify Payment Error]: Payment reconciliation failed');
    return res.status(500).json({ error: 'Payment verification could not be completed' });
  }
});

/**
 * Personalized Doodle Advisory & Interview Polling details
 */
billingRouter.get('/doodle-info', async (req: Request, res: Response) => {
  const user = await getUserFromReq(req);
  const links = getDoodleLinks(user?.name, user?.title);
  res.json({
    success: true,
    ...links,
    bookingInstructions: 'Use your Doodle 1:1 advisory link to schedule technical architecture reviews, mock behavioral interviews, or offer negotiation coaching.',
  });
});

/**
 * Backward compatibility: Initiate checkout session
 */
billingRouter.post('/create-checkout-session', async (_req: Request, res: Response) => {
  return res.status(410).json({
    error: 'Legacy checkout is disabled. Use the authenticated Razorpay order endpoint when paid checkout is available.',
  });
});

/**
 * Activate or upgrade user subscription tier
 */
billingRouter.post('/activate-tier', async (req: Request, res: Response) => {
  const user = await getUserFromReq(req);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required to activate plan tier' });
  }

  // Legacy client-supplied payment/order IDs must never grant paid entitlements.
  return res.status(410).json({
    error: 'Direct tier activation is disabled. Paid access requires verified provider reconciliation.',
  });
});

/**
 * Cancel or downgrade subscription
 */
billingRouter.post('/cancel-subscription', async (req: Request, res: Response) => {
  try {
    const user = await getUserFromReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const updated = await db.updateUserSubscription(user.id, 'free', undefined, undefined, 'cancelled');

    await db.logActivity(
      user.id,
      'Plan downgraded to FREE',
      'security',
      'User downgraded subscription plan to Free Starter.'
    );

    res.json({
      success: true,
      message: 'Subscription downgraded to Free Starter tier',
      user: updated,
    });
  } catch (err: any) {
    console.error('[Billing Cancel Error]:', err);
    res.status(500).json({ error: 'Failed to cancel subscription' });
  }
});
