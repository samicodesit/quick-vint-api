# Mobile store billing

On 28 December 2026 both device tests delivered 10 credits in isolation. Signed test notifications reached the Apple preview and the Google release endpoint. Keep live checkout off during closed testing.

## Apple testing before the first manual release

The [review environment](https://developer.apple.com/help/app-review/before-submitting-for-review/configure-in-app-purchases) uses Apple sandbox transactions. Keep the release service in production mode. Set `NATIVE_IOS_SANDBOX_BUYER` only to a dedicated confirmed test account UUID with no customer data. While `NATIVE_STORE_SALES_ENABLED=false`, only that signed-in account on iOS can start sandbox purchases. It uses the same products, pricing and delivery code. Apple verifies signatures and current state against the sandbox. The database binds each receipt to the sandbox wallet of this account and refuses transfers. The switch does not grant credits. Android and ordinary customers remain paused.

Use the V2 sandbox notification URL ending in `/api/mobile/store-notifications?platform=ios-sandbox`. Keep the production URL on `?platform=ios`. Verify Apple's signed TEST delivery, a purchase and a same-account restore. Explain the test login in App Review notes. Before public distribution, reconcile outstanding test transactions, retire test access and validate live configuration. Enabling sales blocks new starts on the dedicated test account.

The checkout guard runs only when store billing is configured. If PostgreSQL reports the missing native_plan_id column, it checks the existing billing fields before allowing a free seller to check out or a Stripe subscriber to manage a plan. Any other lookup failure stops the purchase. Apply and verify the database update before enabling sales. Keep the plan check active during a pause in sales. Concurrent cross-store purchases and purchases without a shared identity still need reconciliation.

## Configure an isolated test deployment

1. Use a separate Supabase project for test users and balances. Follow the [isolated database setup](../scripts/native-preview/README.md) for the seller plans, test guest checkout and admission prerequisites, then apply `2026-12-26_native_generation.sql` before `2026-12-26_native_store.sql`. The latter creates private store tables and leaves the billing RPC closed. Only on the separate test database, apply `scripts/native-preview/activate-store.sql` after the base migrations. It installs the nullable plan reference and credit reservation triggers, and enables service access to the RPC. Before production activation, prevent duplicate recurring Stripe checkout on active native plans, reconcile delayed subscription expiry, and protect any legacy debit path that bypasses pack attribution. Keep the existing web checkout and generation migrations.
2. Set `NATIVE_MOBILE_ENABLED=true` and `NATIVE_STORE_MODE=sandbox` on a private nonproduction deployment. Sandbox is rejected when `VERCEL_ENV=production`. Point the private app build and sandbox callbacks there. For live receipts use `NATIVE_STORE_MODE=production` and the live database. Verify routing for App Review purchases before submission.
3. Configure the six product IDs below, with the same spelling in both stores and the app. Keep the sales switch off until server verification keys, notification delivery and the app catalog are ready.
4. To allow private checkout in the isolated environment set `NATIVE_STORE_SALES_ENABLED=true`. To stop new sales, set that flag to false. Keep the database, stores, notification routes, mobile identity and purchase verification running to honor previous purchases.

| Product ID        | Store setup              | Allowance     |
| ----------------- | ------------------------ | ------------- |
| `credits_10`      | Consumable, quantity one | 10 listings   |
| `credits_30`      | Consumable, quantity one | 30 listings   |
| `starter_monthly` | Auto-renewing, monthly   | 25 per month  |
| `starter_annual`  | Auto-renewing, yearly    | 30 per month  |
| `pro_monthly`     | Auto-renewing, monthly   | 250 per month |
| `pro_annual`      | Auto-renewing, yearly    | 275 per month |

Use one Apple subscription group. Configure one regular recurring base price per Google subscription. The app reads localized prices from the stores. A change to a store ID requires the matching change in the app and the server override `NATIVE_IOS_<UPPERCASE_PRODUCT>` or `NATIVE_ANDROID_<UPPERCASE_PRODUCT>`.

### Apple

- Configure `NATIVE_IOS_BUNDLE_ID`, production numeric `NATIVE_IOS_APP_ID`, `NATIVE_IOS_ISSUER_ID`, `NATIVE_IOS_KEY_ID` and the In-App Purchase signing key in `NATIVE_IOS_PRIVATE_KEY`. The key accepts literal or escaped newlines.
- Set `NATIVE_IOS_ROOTS_BASE64` to a comma-separated list of base64-encoded DER [Apple root certificates](https://www.apple.com/certificateauthority/). Keep online verification available. The [App Store Server Library](https://github.com/apple/app-store-server-library-node) verifies the signed transaction, notification and renewal data against the configured app and environment.
- Set App Store Server Notifications V2 to post to `/api/mobile/store-notifications?platform=ios`. Use the correct environment URL. Verify a signed test notification before testing paid events.

### Google Play

- Set `NATIVE_PLAY_PACKAGE` and `NATIVE_PLAY_SERVICE_ACCOUNT_JSON`. Grant the server identity the app-level permissions needed to verify purchases, consume packs and acknowledge subscriptions. Store credentials stay on the backend.
- Configure [Real-time developer notifications](https://developer.android.com/google/play/billing/rtdn-reference) for subscriptions, one-time products and voided purchases. Set a wrapped [authenticated Pub/Sub push](https://cloud.google.com/pubsub/docs/authenticate-push-subscriptions) to `/api/mobile/store-notifications?platform=android`. Set `NATIVE_PLAY_PUSH_EMAIL` to the verified push service account and `NATIVE_PLAY_PUSH_AUDIENCE` to the configured OIDC audience.
- Use license testers for sandbox. Each event triggers a fresh lookup via [ProductPurchaseV2](https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.productsv2) or [SubscriptionPurchaseV2](https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.subscriptionsv2). Only a matching package, product, account token and environment can grant access.

## Purchase and recovery flow

Mobile POSTs send JSON and the headers `X-AutoLister-Client` (`ios` or `android`) and `Authorization` (Bearer Supabase access token). A native guest can buy without signing up.

1. POST `/api/mobile/purchases` with `{ action: "start", platform, productId }`. Supply the returned `accountToken` UUID to StoreKit as `appAccountToken` or Google Play as `obfuscatedAccountId`. Start is blocked for inactive accounts, overdue payments and conflicting subscriptions.
2. After store approval, POST `{ action: "verify", platform, productId, proof }` to the same endpoint. The app sends the StoreKit 2 signed transaction or Google Play purchase token in `proof`. Never log these values, guest tokens, bearer headers or notification bodies.
3. A response contains `status` and `applied`. A status of `granted` means verification succeeded even if an earlier notification already credited the account. The server acknowledges or consumes on Google Play only after the database commits. The app finishes StoreKit transactions after a successful response. Refresh `/api/mobile/usage` before resuming the listing. For pack buyers the plan can still be free. Use `canGenerate` and `remaining.generations`.
4. A pending payment, interrupted response or acknowledgement failure warrants reconciliation on resume. Never invite a second purchase to repair an unconfirmed first purchase. Repeated verification of a pack preserves its remaining balance. A duplicate renewal preserves usage. A refund removes only unused credits attributable to that purchase.
5. For optional account recovery POST `{ guestToken }` to `/api/mobile/link-account` under the verified member bearer. Linking carries over the guest wallet and records the spent trial. A completed first draft follows the verified link when there is no existing member draft. Retry `payment_pending` after open listing or photo work completes. A conflicting subscription must be resolved separately. The API does not merge paid subscriptions or reassign a member's receipts.
6. Explicit Restore uses `action: "restore"` with the same purchase proof fields. A verified proof can recover the original anonymous wallet without moving draft contents. Consumed Google Play purchases may no longer be returned after reinstall. Offer optional account recovery after purchase. A seller who already linked their wallet should sign in to that account.

## Checks before release

Run `pnpm exec vitest run src/api/__tests__/nativePurchases.test.ts src/api/__tests__/nativeStoreDatabase.test.ts src/api/__tests__/guestAccess.test.ts src/api/__tests__/sellerPlansSql.test.ts`. Endpoint fixtures substitute the stores. PGlite runs actual grant, reservation, refund and usage code against local synthetic users.

On approved sandbox devices, test both packs, a monthly and annual plan, purchase cancellation, a deferred payment, termination between payment and response, repeated restore, optional linking, expiry, renewal, grace, charge reversal and a previously subscribed Stripe account. Confirm that notifications still arrive when new sales are paused. Check the balance after each operation and after resuming the original listing. Investigate callback failures and reconcile unresolved transactions before live sales.
