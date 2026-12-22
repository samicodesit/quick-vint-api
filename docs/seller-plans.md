# Seller pricing rollout

This is a local release candidate. Obtain approval before production changes. Do not edit existing Stripe Prices, subscriptions, renewal dates, customer balances or pack ledgers.

## Offers

| Plan    | Monthly billing        | Annual billing | Monthly allowance on annual billing |
| ------- | ---------------------- | -------------- | ----------------------------------- |
| Starter | €3.99 for 25 credits   | €29.99         | 30 credits                          |
| Pro     | €11.99 for 250 credits | €99.99         | 275 credits                         |

Extra credits cost €2.99 for 10 or €6.99 for 30. Packs never expire. Plan credits refresh each month, without rollover. There is no daily plan quota on the new prices. Burst and spending safeguards remain.

One listing includes one optional model image for eligible items. A requested back costs one more credit, only for a successful pair. Upload a clear back view. Batch defaults to one image. Photo-only generation holds one credit across the first attempt and its single retry. The checked front image and debit finalize together. A failed last attempt returns the held credit. An unused retry keeps the hold until source expiry cleanup, normally after 24 hours. An accepted text listing still costs one credit if the optional image fails. A failed back is refunded and excluded from subsequent retries. These generation rules apply to new requests from existing customers too. Existing queued jobs keep their original behavior. A guest preview is restricted to eligible clothing and uses a built-in model. A usable text draft can succeed without an image.

## Existing customers

Keep the old price IDs mapped indefinitely. A null seller_interval retains the previous monthly allowances (75 Starter, 250 Pro, 600 Business), earlier legacy arrangements and custom terms. Existing daily limits still apply where the original plan has them. Scheduled cancellation retains access until its end. Never migrate by tier name. A newly purchased seller price opts the account into the new terms. A renewal on an old price does not. Keep management and cancellation accessible in Stripe. Review portal price switches before enabling them, especially annual changes and proration. The two updated clients sell the new catalog. Older clients and signed offers can still use the old checkout contract during transition. Retire old sales paths separately after measuring remaining client versions.

## Staging and release

1. Confirm backups and the installed reservation, listing photo, invoice and IP quota migrations. Apply 2026-12-21_guest_first_draft.sql then 2026-12-22_seller_plans.sql once before switching API traffic. The migration checks the installed refund function definition and stops on a mismatch. Verify the August 23 invoice usage periods and November 18 photo metrics and allowance migrations first. Check privileges and schema refresh. Rehearse on an isolated database. Coordinate the worker and API switch so old workers drain first.
2. The sandbox already contains four products with six distinct fixed EUR prices. Reuse those prices in test mode. Only after approval, create equivalent live prices and verify the account and mode. Use STRIPE_SELLER_STARTER_MONTHLY_PRICE_ID, STRIPE_SELLER_PRO_MONTHLY_PRICE_ID, STRIPE_SELLER_STARTER_ANNUAL_PRICE_ID, STRIPE_SELLER_PRO_ANNUAL_PRICE_ID, STRIPE_SELLER_PACK_10_PRICE_ID and STRIPE_SELLER_PACK_30_PRICE_ID. Use monthly or yearly recurrence as shown and one-time pack prices. Keep all existing webhook and price settings. Verify paid webhooks, receipts and pack grants before releasing clients.
3. Express Checkout uses the pinned Stripe Elements API with `allowed_payment_method_types`. For wallet checkout register each HTTPS payment domain in the matching Stripe environment. Enable supported wallets, set STRIPE_SELLER_EXPRESS=true on the API and PUBLIC_STRIPE_SELLER_KEY to the matching publishable key at web build time. Test on a real eligible device, including subscription renewal consent, cancellation, pack checkout, account changes and hosted fallback. Disable the public key and rebuild to use only hosted checkout. The extension opens hosted Stripe Checkout. No remote payment script runs inside the extension.
4. Configure FREE_TRIAL_IP_QUOTA_ENABLED=true, FREE_TRIAL_IP_HASH_KEY, PUBLIC_FIRST_DRAFT_ENABLED=true and a bounded FIRST_DRAFT_DAILY_CAP (1 to 500). Enable LISTING_MODEL_PHOTOS_ENABLED, USER_MODELS_ENABLED and PUBLIC_USER_MODELS_ENABLED for photos. Confirm provider access, budget alarms, guest image bundling and the shared guest and signed-in quota. New users receive one lifetime trial. Existing accounts keep their remaining trial. IP checks can affect shared networks and cannot guarantee one anonymous attempt per person.
5. Exercise a legacy renewal, annual refill, failed payment, cancellation, webhook retry, pack retry and failed back. Compare credits and Stripe amounts with the catalog. Review costs and first-draft quality before increasing guest traffic. Do not send sample email or use production payments in QA.
6. If problems occur, disable guest or wallet entry as appropriate and pause new sales. Keep the compatible fulfillment API and ledger for paid orders, including any pending sessions. Reconcile receipts and pending reservations before any rollback. Do not drop billing columns or delete credits.

The migration locks down pack credits, reservation settlement and profile updates. Verify the restricted permissions before opening sales. Each migration commits independently. After a lock timeout, confirm which migration committed before retrying. Reconcile any paid orders before restoring a backup.

The sandbox checks covered all six prices, hosted and embedded Apple Pay on iPhone, four renewals using Stripe test clocks and signed local replays of Stripe test events. The iPhone purchases were one-time packs. Repeat wallet checks after changing UI or domains. Test the live endpoint configuration separately after approval. Keep the extension on hosted Checkout where Stripe controls wallet availability.

## Homepage and verification

The redesigned site is the default in this build. Remove the obsolete PUBLIC_HOME_REDESIGN_TEST setting at the next approved release. Restoring the flag alone cannot re-enable the split. Historical reports use a fixed enrollment cutoff of 2026-12-22 00:32:35 UTC, with seven days for follow-up. Keep the existing attribution records. In the decision snapshot the seven-day first-draft rate was 38/207 on the redesign and 24/191 on the original. Only one first payment was attributed across both variants, so the data does not establish a revenue lift.

Run the extension gate with `AUTOLISTER_API_PATH` set to the absolute path of this web checkout. From this web directory, run `AUTOLISTER_API_PATH="$PWD" npm --prefix ../mobile-first-draft-20261221-extension test` when using the paired worktrees. Otherwise the extension tests can load a different sibling checkout and miss updated phone upload code.

During development use `npm run test:paywall` in the relevant repository and `npm run test:site` after the web build for homepage changes. The extension covers English and German end to end and checks all 18 translations in one browser. Keep the full release checks before publishing. Review the revised billing terms, wallet consent and fulfillment settings before taking live payments.
