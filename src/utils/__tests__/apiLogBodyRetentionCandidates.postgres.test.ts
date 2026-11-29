import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

it("selects the oldest eligible request bodies across retention groups with a shared limit", async () => {
  const db = new PGlite();
  const now = "2026-11-29T20:00:00Z";
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE TABLE public.api_logs (
        id uuid PRIMARY KEY,
        created_at timestamptz NOT NULL,
        endpoint text,
        full_request_body jsonb
      );
      GRANT SELECT ON public.api_logs TO service_role;
      INSERT INTO api_logs VALUES
        ('00000000-0000-0000-0000-000000000001', '2026-10-28T20:00Z', '/event/listing_report_submitted', '{"text":"protected"}'),
        ('00000000-0000-0000-0000-000000000002', '2026-10-29T20:00Z', '/api/generate', '{"analyticsOnly":true}'),
        ('00000000-0000-0000-0000-000000000003', '2026-10-30T20:00Z', '/api/generate', '{"analyticsOnly":true}'),
        ('00000000-0000-0000-0000-000000000004', '2026-11-20T20:00Z', '/event/generation_output_edited', '{"context":{"textCaptureVersion":1}}'),
        ('00000000-0000-0000-0000-000000000005', '2026-11-22T20:00Z', '/event/generation_output_edited', '{"context":{"textCaptureVersion":1}}'),
        ('00000000-0000-0000-0000-000000000006', '2026-11-28T19:59Z', '/api/generate', '{"analyticsOnly":true,"inputPhotoReview":{"status":"ready"}}'),
        ('00000000-0000-0000-0000-000000000007', '2026-11-28T20:00Z', '/api/generate', '{"analyticsOnly":true,"inputPhotoReview":{"status":"ready"}}'),
        ('00000000-0000-0000-0000-000000000008', '2026-11-29T13:59Z', NULL, '{"ordinary":true}'),
        ('00000000-0000-0000-0000-000000000009', '2026-11-29T13:59Z', '/api/other', '{"ordinary":true}'),
        ('00000000-0000-0000-0000-000000000010', '2026-11-29T14:00Z', '/api/generate', '{"ordinary":true}'),
        ('00000000-0000-0000-0000-000000000011', '2026-10-17T14:00Z', '/api/generate', NULL),
        ('00000000-0000-0000-0000-000000000012', '2026-11-25T20:00Z', '/event/generation_output_edited', '{"context":{}}');
    `);
    const sql = readFileSync(
      "migrations/2026-11-29_api_log_body_retention_candidates.sql",
      "utf8",
    );
    await db.exec(sql.replace(/INDEX CONCURRENTLY/g, "INDEX"));
    const query = `SELECT * FROM public.select_api_log_body_compaction_candidates($1, $2, $3)`;
    await db.exec("SET ROLE service_role");
    const selected = async (limit: number) =>
      (
        await db.query<{ id: string }>(query, [
          now,
          "2026-11-29T14:00:00Z",
          limit,
        ])
      ).rows.map(({ id }) => Number(id.slice(-3)));
    expect(await selected(500)).toEqual([2, 4, 12, 6, 8, 9]);
    expect(await selected(4)).toEqual([2, 4, 12, 6]);
    expect(await selected(0)).toEqual([]);
    await db.exec("RESET ROLE; SET ROLE authenticated");
    await expect(
      db.query(query, [now, "2026-11-29T14:00:00Z", 500]),
    ).rejects.toThrow(/permission denied/);
  } finally {
    await db.close();
  }
});
