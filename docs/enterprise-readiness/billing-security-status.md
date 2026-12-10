# Billing security status

## Current safety posture

Paid subscription activation is intentionally unavailable until the payment lifecycle is implemented and independently verified.

The previous implementation had unsafe trust boundaries:
- Synthetic `order_*` identifiers and sandbox-like signatures could be accepted as payment proof.
- The verification route substituted a synthetic signature when the client omitted one.
- The legacy `/activate-tier` route accepted client-supplied or generated payment/order IDs and directly granted paid entitlements.
- Checkout order creation could fall back to a fabricated local sandbox order when Razorpay was unavailable.
- The compatibility checkout route allowed unauthenticated order creation.

## Containment implemented

- Signature verification rejects synthetic order IDs and refuses verification when live credentials are absent.
- Order creation never fabricates a local order; provider/network failures fail closed.
- The authenticated order endpoint requires a signed-in user and configured live Razorpay credentials.
- The legacy unauthenticated checkout endpoint is retired.
- Both client-triggered activation endpoints are closed. No request-supplied tier or payment ID can grant paid access.
- Placeholder Razorpay public credentials are no longer returned.

## What remains before paid checkout can be enabled

1. Persist a server-created order record bound to user, plan, billing cycle, currency, exact amount, provider order ID and creation state.
2. On callback, verify the HMAC signature using the real configured secret and fetch the payment/order from Razorpay server-to-server.
3. Require captured/paid status and match provider order, payment, owner, amount, currency and plan to the persisted order.
4. Activate entitlements transactionally and idempotently; reject replayed payment IDs and duplicate callbacks.
5. Add authenticated, signature-verified webhooks with replay protection and reconciliation for delayed capture, failure, refund, dispute and cancellation.
6. Calculate entitlement expiry from the selected billing cycle and define renewal/grace-period semantics.
7. Add route-level tests for unauthenticated order creation, missing credentials, forged signatures, wrong owner/amount/currency, unpaid/authorized-only payments, replay, webhook retries and expiry.
8. Run a provider sandbox test using actual Razorpay test credentials before enabling checkout; never treat synthetic IDs as payment evidence.

## Release rule

Do not advertise or enable paid checkout until all remaining items above have passing automated tests and a documented end-to-end provider test. Free-tier use remains separate from paid entitlement activation.
