# Production Log Runbook

Use this before investigating user reports from production logs.

## Rules

- Do not guess from `view-logs` list rows alone. Fetch `log-detail` for any event or API call where request body/context matters.
- Keep secrets out of transcripts and commits. Put admin tokens in a local shell variable.
- Hard wall: production admin/API/Vercel log queries must be run with network escalation on the first attempt in Codex. Do not try `curl`, `vercel logs`, or production helper scripts sandboxed first.
- Use UTC timestamps from logs. Convert only for the user-facing summary if needed.
- In `/home/mests/projects/autolister`, the parent is not a git repo. `quick-vint` and `quick-vint-api` are symlinked repos; use `git -C <repo> ...`.
- For edits in symlinked repos, prefer `apply_patch`. Sandboxed shell writes, copies, and redirections into symlink targets can fail with read-only filesystem errors.

## Admin API

Load the local admin token from the parent workspace:

```sh
set -a
. /home/mests/projects/autolister/.env.local
set +a
```

Or set it manually:

```sh
ADMIN_TOKEN='paste-token-here'
```

List rows for an email:

```sh
curl -sS 'https://autolister.app/api/admin?action=view-logs&log_type=all&search=user%40example.com&limit=100' \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -o /tmp/user-all-logs.json
```

Print the rows:

```sh
node -e 'const d=require("/tmp/user-all-logs.json"); for (const l of d.logs||[]) console.log(`${l.created_at} ${l.endpoint} ${l.response_status} ${l.user_email||""} ${l.id}`)'
```

Fetch full detail for a row:

```sh
curl -sS "https://autolister.app/api/admin?action=log-detail&id=LOG_ID" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -o /tmp/log-detail-LOG_ID.json
```

Parse the body:

```sh
node -e 'const d=require("/tmp/log-detail-LOG_ID.json"); const l=d.log||d; const b=typeof l.full_request_body==="string"?JSON.parse(l.full_request_body):l.full_request_body; console.log(JSON.stringify({endpoint:l.endpoint, created_at:l.created_at, status:l.response_status, body:b}, null, 2))'
```

## What Each Log Level Proves

### Web and extension guest drafts

For a failed Overview trial, query production Vercel logs for
`/api/first-draft` around its UTC start. Match `GUEST_TRIAL.trial` to the web
`first_draft_step` event's `workspaceItemId` when available. Read the logged
outcome even for HTTP 200 because the extension can stream headers early.

On unavailable trials, inspect `failure.stage` and `failure.reason`. Provider
errors can include status, code, type and a request ID. Invalid listings can
include a field and validation code. An empty listing alone cannot establish
why the model returned empty fields. If present, `failureRecorded` indicates
whether the database confirmed the failed state. Verify usage separately.
Never infer the original cause from a fallback event or a missing field.
Raw messages, photos, listing text and claim receipts stay out of this log.

### Daily Vinted DOM canary

For real authenticated Vinted create-page selector/injection proof, search admin
logs for `dom-canary@autolister.app`, select the newest `/api/dom-canary` row,
and fetch its `log-detail`. Do not use the email, list row, or Windows
`LastTaskResult` as the verdict.

The detail's `full_request_body` must have `status: "passed"`, path `/items/new`,
`result.injected: true`, and true DOM flags for `title`, `description`,
`fileInput`, `tools`, `generateButton`, `signInButton`, `phoneButton`,
`titleLanguage`, and `descriptionLanguage`. Report its `occurredAt`,
`extensionVersion`, URL, and `result.dom.titleText`. An
`auth_required` failure is not selector-drift evidence.

This evidence comes from the installed Windows `AutoLister DOM Canary` task,
which runs around 16:30 Europe/Amsterdam against the authenticated real Vinted
page. Reuse the latest fresh result; do not trigger the browser task unless the
user explicitly requests a new run.

- `view-logs`: timeline, endpoint, status, user email, log id. Not enough for image source or extension version proof.
- `log-detail` for `/event/*`: event context. Use this for `extensionVersion`, page URL, `imageSources`, `imageSourceSummary`, and `imageSourceMode`.
- `log-detail` for `/api/generate`: generation request metadata and output. Use this for `imageUrlKinds`, `imageMetadata`, model, status, generated title, and payload source.
- Vercel request logs: endpoint hits and HTTP status. Use this for endpoints that are not fully represented in admin logs.

## Extension Version Checks

Event rows usually store version here:

- `full_request_body.extensionVersion`
- `full_request_body.context.extensionVersion`

`/api/generate` rows may not store the extension version even when the request header was sent. Do not treat a missing generate-row version as proof of an old build.

Existing helper:

```sh
node scripts/inspect-user-extension-version.mjs --email user@example.com
```

In Codex, run this helper with network escalation on the first attempt.

## Image Source / Upload Checks

Start with the existing helper when investigating a user's generation:

```sh
set -a
. /home/mests/projects/autolister/.env.local
set +a
cd /home/mests/projects/autolister/quick-vint-api
pnpm run ops:inspect-generation -- user@example.com --index 0
```

It saves list/detail output under `/tmp/autolister-admin-log-inspection/<email>/`.
Use raw `log-detail` calls below when you need event context, failed generations, or exact surrounding events.

For `/event/generate_click` and `/event/generate_request`, inspect:

- `context.imageSources[*].promptSource`
- `context.imageSources[*].capturedUploadAvailable`
- `context.imageSources[*].capturedUploadSource`
- `context.imageSourceSummary`
- `context.imageSourceMode`

For `/api/generate`, inspect:

- `full_request_body.imageUrlKinds`
- `full_request_body.imageMetadata[*].generationPayloadSource`
- `full_request_body.imageMetadata[*].promptSource`
- `full_request_body.imageMetadata[*].sourceKind`
- `full_request_body.imageMetadata[*].sourceUrl`
- `full_request_body.imageMetadata[*].capturedUploadAvailable`
- `image_urls` top-level column, which may be a JSON string summary rather than raw URLs.

Interpretation:

- `imageSourceMode: "vinted_dom_without_captured_upload"` means the page had Vinted-rendered photos and the frontend had no captured original file objects.
- `promptSource: "vinted_dom_image"` plus `capturedUploadAvailable: false` means no temp upload was available for generation.
- `generationPayloadSource: "manual_upload_storage_url"` means manual upload temp storage was used.
- `generationPayloadSource: "phone_upload_storage_url"` means phone/batch upload temp storage was used.
- `imageUrlKinds: ["data_url", ...]` means `/api/generate` received compressed image data, not temp signed URLs.

Existing Vinted edit pages normally have only Vinted-hosted DOM photos. The extension can only use temp uploads when it captured the original files during manual file input, phone upload injection, or batch injection.

## Batch host-photo failure observations

Compatible extensions add `hostPhotoEvidenceVersion: 1` when batch native-photo
confirmation fails. Read the actual client version and `log-detail`, rather
than assigning compatibility from the server capture release. Loaded, failed
and pending preview counts describe at most 100 displayed blob/data images.
`nativeSrcAttributePhotoCount` independently counts native CDN `src` values;
the displayed `currentSrc` can still be a local preview.

Native request counts describe only Resource Timing entries for same-origin
`/api/v2/photos`, started after this photo injection. At most the newest 200
resource entries and 50 matching requests are inspected. Separate counters
describe 2xx, 4xx, 5xx, other and unavailable response statuses. The last known
HTTP status and first error status retain only bounded numeric codes. Zero
means unavailable or no observed error, respectively. These are not per-photo
identities or response text. Availability
and truncation flags qualify these observations. No URLs, request bodies,
headers, photo identifiers or response text are retained by this observation.

Zero entries do not prove that no upload occurred. Pending requests, older
buffered-out entries and other transport paths can be absent. A 2xx response
does not prove native attachment, ordering or batch completion. Compare the
preview evidence with the exact batch, item, generation attempt and retained
source-photo evidence. These fields observe failure without changing the
confirmation gate, timeout, retries, generation, credits or cancellation.
Controlled pending-upload and retained-preview tests establish diagnostic
separation, not the original customer's cause or recovery.

## Phone Upload Logs

Phone-page `own_context_exception` records can include
`context.exceptionProvenance` version 1 in issue/log detail. It preserves the
`error` or `unhandledrejection` handler, an ErrorEvent location when available,
and the first three stack locations before URL redaction. Locations contain
only fixed script categories and positive integer line/column values up to
10,000,000. No URLs, query strings, arbitrary filenames or function names are
retained in this field. The existing redacted stack remains available.

Compare the primary location with the ordered frames. An owned caller can
admit an exception whose throw site is external or opaque. A captured event
alone does not establish an application defect. Older clients have no
provenance field; a server capture release does not establish the phone's
loaded asset version. This diagnostic does not reconstruct historical locations
or prove native iOS behavior, photo receipt or generation recovery.

The separately loaded `/phone-upload-runtime.js` identifies the owned upload
code as `phone_runtime`. `exceptionProvenance.pageRuntime: 1` identifies HTML
that loads that script. `phone_page` still means a frame attributed to the
document URL, which can include injected code. Check the actual script URL and
loaded HTML before assigning ownership. An inline sourceURL comment was tested
and rejected because Linux WebKit kept attributing it to the document URL.
Neither the marker nor a `phone_page` frame identifies an external injector or
proves the cause of Error La. Absence of the marker can mean older cached HTML.

`/api/phone-upload` currently writes admin logs for failures, not successful uploads. A successful upload can exist in Vercel request logs without a matching admin `api_logs` row.

For compatible manual uploads, `/event/manual_upload_start`,
`/event/manual_upload_storage_ready` and `/event/manual_upload_storage_error`
retain bounded SYSTEM summaries. Read `log-detail` for the operation ID,
`manualUploadSessionKey`, counts, client version, occurrence time and receipt
time. The key is a SHA-256 correlation value, not an upload credential or proof
of phone ownership. These summaries contain no filenames, image URLs or seller
text. They use the existing 30-day bounded analytics retention.

Successful multipart storage emits `UPLOAD_STORED` in Vercel runtime logs. Its
`sessionKey` matches `manualUploadSessionKey`; up to ten entries contain stored
order, byte count and SHA-256 of the exact stored bytes. The server emits this
only after storage completes. It proves storage, not that a closed tab received
the response or that Generate completed. Phone and manual requests share this
endpoint; distinguish their client source before attributing a product path.
Do not use a client completion summary or an uncorrelated HTTP 200 as a
substitute for this match. Older clients/events may lack retained summaries.

An auth outcome can arrive before the original failure because the durable
queue retries independently. Recheck late originals by exact account, operation,
client and version. Absence at the first inspection is not proof of permanent
loss, and a refresh outcome does not establish a blocked Generate recovery.

For compatible 1.4.41+ extension refresh failures, the minimal retained log also
contains bounded queue transport facts: `queueAgeMs`, `queueSendAttempts`,
`queueLastStatus`, `queueLastAttemptAgeMs` and `queueLastFailure`. Status zero
means no usable HTTP response. The finite failure categories are `network`,
`credentials`, `server`, `capacity` and `unacknowledged`. Compare occurrence and
receipt times with these facts. Queue age and attempt counts describe the current
queue entry; recreation from the bounded original journal or legacy state can
omit earlier attempts. Neither a client field nor an unrelated HTTP success
proves a historical provider or browser cause.

These summaries contain correlation and transport facts only, with no message,
stack, credentials, image URLs or listing text. They use the existing 30-day
bounded summary retention, including when the failure carries drop counters.
Older client versions lack the new transport fields. The server release alone
does not establish client compatibility. On an attributable same-owner renewal,
the extension permits one retry of the original after network/credential failure.
Explicit server Retry-After and server/capacity cooldowns remain in force.

Use Vercel for endpoint-hit proof:

```sh
vercel logs --environment production \
  --since 2026-07-16T18:19:00Z \
  --until 2026-07-16T18:45:30Z \
  --limit 200 \
  --json \
  --no-branch \
  --query '/api/phone-upload' \
  > /tmp/phone-upload-vercel.jsonl
```

Summarize unique request rows:

```sh
node -e 'const fs=require("fs"); const lines=fs.readFileSync("/tmp/phone-upload-vercel.jsonl","utf8").split(/\n/).filter(l=>l.trim().startsWith("{")); const m=new Map(); for (const line of lines){const o=JSON.parse(line); if(!m.has(o.id)) m.set(o.id,o)} for (const o of [...m.values()].sort((a,b)=>a.timestamp-b.timestamp)) console.log(`${new Date(o.timestamp).toISOString()} ${o.requestMethod} ${o.requestPath} ${o.responseStatusCode} ${o.level} ${o.id}`)'
```

Vercel request logs usually do not prove which user made the request unless the app emitted identifying runtime logs. Use admin event/generate detail for user-attributed payload proof.

## Extension auth action correlation

The candidate `codex/auth-action-correlation` adds the fields below. Check actual
client delivery before expecting them; the already submitted 1.4.18 package does
not contain this candidate. Their absence in older records cannot establish that
no user action was blocked.

For the verified account and a tight UTC window, read `log-detail` for the refresh
and `/event/auth_action_result` rows. Match the refresh `operationId` against the
action's `authRefreshOperationId`. The action has its own `operationId`; a refresh
initiated by it also carries that ID as `parentOperationId`.

- `entryPoint=scheduled_refresh` identifies the initiating timer, not proof that
  no foreground action was affected. Check for `refresh_joined` and action results
  linked to the same refresh.
- `credentials_returned` proves only a credential response. `blocked` records
  an actual missing session or API 401 at Generate. `succeeded` records successful
  Generate completion despite the refresh failure.
- `recovered` links a matching successful retry to its earlier blocked action
  in the same content document and known account. Verify the generation attempt
  and successful output; do not substitute an auth success on another client.
- A changed photo/settings scope, account, expired retry window or destroyed
  content document does not establish recovery. Telemetry loss or absence is not
  proof of success. Network status 0 and `navigator.onLine` do not identify the
  underlying DNS/TLS/connection cause.

These action records are business evidence, without new incident emails or
watchdog flows. Original genuine auth failures remain incidents.

## Referenced operations outside the newest issue detail window

`GET /api/admin?action=issue-detail&id=<incidentId>` returns the newest 50
retained operations. `moreOperations: true` means an older reference may still
exist beyond that window. It does not establish a lost receipt.

For an exact refresh reference from `auth_session_result`, add both
`user_id=<authenticatedOwnerUuid>` and `operation_id=<failedOperationUuid>`.
This reads only the matching retained flow in that incident and account. Read
the outcome with `log-detail` first, then compare operation, verified ownership,
release, phase and time. A flow summary does not reconstruct an expired or
displaced full failure example, and a session outcome does not prove Generate
or listing completion. An empty result does not establish recovery or absence
of customer impact. Normal retention and admin authentication still apply.

## Codex Network Rule

Codex sandboxed commands may fail with errors like:

- `curl: (6) Could not resolve host: autolister.app`
- `getaddrinfo EAI_AGAIN sentry.io`

Do not use those failures as a discovery step. For read-only production log/admin/Vercel queries, request network escalation before the first command.

Do not rely on a capped Vercel result set for absence. If checking a specific endpoint, use `--query '/api/endpoint'` and a tight `--since/--until` window.
