# Offline mobile trial budget

Use [private-trial-budget.sql](private-trial-budget.sql) only in a disposable local database with synthetic identities, mocked AI and no network access. Keep paid generation, personal models and store sales off. Test the optional front with a stub. This file is separate from the deployed migrations.

Apply [the test prerequisites](prerequisites.sql) and `2026-12-26_native_generation.sql` before this script. Run it before signup. It expects empty user, checkout, profile and daily statistics tables, the original test-only Stripe constraint, no store billing grant, the reviewed guest function and the existing site cost controls. It changes only the two guest dispatch points. Discard the database after testing.

No attempts are enabled automatically. In the local fixture, require one `system_settings` row for `emergency_brake` with value `false`. An active brake or unknown state blocks new work. Never clear a real brake for a test. To allow one UTC day in the mock fixture, the database owner can run

```sql
INSERT INTO public.native_test_budget(day,enabled)
VALUES ((now() AT TIME ZONE 'UTC')::date,true);
```

To stop new requests immediately, run `UPDATE public.native_test_budget SET enabled=false;` in the fixture. Current provider calls can finish and existing drafts remain readable.

- Each day permits three first drafts and three optional fronts. A lower API cap still limits drafts. Failed dispatches count. Replays consume no new allowance.
- Each dispatch reserves an estimated $0.20, at most $1.20 per UTC day. The SQL checks site text, photo and mobile estimates against $100 before each reservation. Mobile attempts leave site counters and web trial limits unchanged.
- The deployed shared path can reserve $0.20 at $99.78, leaving less than $0.0201 for another paid listing. This fixture isolates that counter. **Do not use it on a shared provider budget.** Later web requests cannot see private counters and could take combined estimates over $100. For a shared rollout retain the deployed accounting until all admission paths enforce one aggregate ceiling or the trials have a separate, independently enforced provider allowance.

Run `node_modules/.bin/vitest run --maxWorkers=1 src/api/__tests__/nativeTrialBudget.test.ts` from the backend directory.
