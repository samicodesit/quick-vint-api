# Native generation and measurement

## Private rollout

For private testing, follow the [isolated database setup](../scripts/native-preview/README.md) first. Use its preview admission prerequisite in the empty test project. The live guest pack migration is production-only. Apply `migrations/2026-12-26_native_generation.sql` after the existing web first-draft, guest model and admission trigger, before `2026-12-26_native_store.sql`. The base migrations leave the existing anonymous signup trigger, member profiles and reservation hooks unchanged. Activate signup only after verifying the separate test database and cost controls, by applying `scripts/native-preview/activate-admission.sql` there. Verify the two mobile purge jobs separately from web cleanup. Apply the remaining native migrations and verify safeguards before enabling anonymous signup and `NATIVE_MOBILE_ENABLED=true`. Keep signup rate limits in place. No new store grants are issued by the generation routes.

Use the API's existing Supabase service client plus `PUBLIC_SUPABASE_URL` matching `VERCEL_APP_SUPABASE_URL` and `PUBLIC_SUPABASE_PUBLISHABLE_KEY` or the public anon key. Guest admission requires the Vercel-provided network address, `FREE_TRIAL_IP_QUOTA_ENABLED=true`, and `FREE_TRIAL_IP_HASH_KEY` of at least 32 characters. Keep that key private and stable. Free text uses `VERCEL_APP_OPENAI_API_KEY` and `NATIVE_FIRST_DRAFT_DAILY_CAP` of 1 to 500. Leave the separate web cap unchanged. Both `USER_MODELS_ENABLED` and `LISTING_MODEL_PHOTOS_ENABLED` enable photos. Keep the existing model cron active even when new native requests are disabled. Native personal model creation also requires `NATIVE_PERSONAL_MODELS_ENABLED=true`. Keep it off on the shared database until the web and mobile model capacities have been separated.

On Vercel, set `NATIVE_MOBILE_AUDIENCE` explicitly. For a configuration check, use `preflight`. Only the bootstrap GET without a guest query can respond, with both generation flags false. Use `internal` for approved device tests. Both settings require `NATIVE_MOBILE_TEST_NETWORKS`, a comma-separated list of lowercase SHA-256 digests of the UTF-8 string `mobile-test:` followed by the canonical Vercel client IP. Use the same rule for the paired desktop. Keep the list private. Any device sharing an allowed IP can reach the routes, so use a controlled network. Network filtering does not replace authentication. New production sales remain disabled in either private mode. A reviewer or public rollout requires an independently approved change to `public`. Store notifications and the authenticated operator route remain independent of this gate.

The mobile guest attempt counter expires after 24 hours. Five attempts per network and the configured rolling cap include failed provider calls. Success still consumes exactly one trial per guest. Mobile attempts never enter the web trial or IP usage tables. Emergency stops, the overall spending ceiling and personal model capacity remain shared. Use synthetic fixtures offline before using any live service.

Every request sends `X-Autolister-Client` set to `ios` or `android`, without a browser Origin header. JSON POST requests require `Content-Type: application/json`. After bootstrap, send the Supabase session's access token as a bearer token. No seller login is needed for an anonymous session.

## Generation flow

1. Fetch `GET /api/mobile/bootstrap?guest=1` once immediately before Supabase anonymous signup. Send its one-use `nativeProof` as `options.data.native_proof` within five minutes. Omit the query parameter to fetch public configuration without minting a proof.
2. Use `GET /api/mobile/usage` to choose between guest and paid generation. Only `trial_used` and `credits_exhausted` represent a payment opportunity. A shared network, service limit, payment review or paused account must not trigger the purchase sheet.
3. Persist a fresh UUID v4 request ID before sending either generation request. For guest text POST to `/api/mobile/first-draft` with `requestId`, `language`, and `photos` containing 1 to 10 JPEGs as raw base64, at most 3.2 million characters combined. Request the optional front separately with `action` set to `front`, the original request ID, the identical ordered source bytes, and optional `usePersonal`. The deferred front and guest recovery window close 24 hours after start. The model may fail independently of a successful text draft.
4. For paid generation POST to `/api/mobile/generate` with `requestId`, the same image format or an owned completed v2 `uploadId`, title and description language codes, description length, and bullet preference. Batch requests use `generationMode` set to `batch` with `batchPosition` set to `first` or `later`. Set `modelPhotosEligible` for model photos. Explicitly request a second photo with `includeBackPhoto`.
5. Recover interrupted work with `GET /api/mobile/generation-result?mode=guest&requestId=...` or `mode=paid`. Keep the initial owner, mode and request ID on retries. A pending or unavailable response is not a new generation.
6. Manage the model via `POST /api/mobile/model` with `action` set to `create`, `get`, `enable` or a permitted paid `retry`. Fetch the model after purchase to claim the anonymous owner's model. Use `GET /api/mobile/model?id=...` for a paid listing photo job. Report attachment only after saving the images to the device.

## Opted-in funnel

Buffer pre-session events locally. Submit only after consent and authentication. `POST /api/mobile/events` accepts a JSON object with `events` containing 1 to 20 entries. Each entry has a fixed `name`, optional integer `elapsedMs` from 0 to 86400000 and optional integer `count` from 0 to 1000. A successful response includes `accepted`. Discard failed telemetry without blocking the seller. Never send photos, text, URLs, exception messages, titles, receipts or identifiers.

Supported event names are `photos_selected`, `draft_requested`, `draft_visible`, `copied_title`, `copied_description`, `vinted_opened`, `second_item`, `purchase_verified`, `continued`, `listed` and `error`. Treat `listed` as a seller report and `purchase_verified` as a client signal. Reconcile revenue with the server receipt ledger independently.

The restricted quota table uses a pseudonymous HMAC scoped to UTC day, platform and authenticated identity. It remembers event names for daily deduplication and caps each actor at 400 events. The cron clears it after UTC rollover. No per-event logs are retained by this feature. Only aggregated counts, timing sums and thresholds remain. Cross-day, cross-device and ordered user journeys cannot be inferred. Distinct actors across multiple days or platforms must not be added as unique sellers.

Use an authorized read-only operator session to review daily counts and speed.

```sql
select day, platform, name, actors, events, item_total, timed,
       round(elapsed_ms::numeric / nullif(timed, 0) / 1000, 1) as average_seconds,
       round(100.0 * within_10s / nullif(timed, 0), 1) as percent_within_10s,
       round(100.0 * within_30s / nullif(timed, 0), 1) as percent_within_30s
from public.native_event_daily
where day >= (now() at time zone 'UTC')::date - 7
order by day desc, platform, name;
```
