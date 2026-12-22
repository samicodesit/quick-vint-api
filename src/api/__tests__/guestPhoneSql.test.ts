import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

it("bounds guest QR opens without consuming the free listing or disclosing the capability", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE TABLE system_settings(key text,value text);
      CREATE TABLE daily_stats(date text primary key,total_api_calls int,estimated_cost numeric,created_at timestamptz,updated_at timestamptz);
      CREATE FUNCTION listing_photo_daily_cost() RETURNS numeric LANGUAGE sql AS 'SELECT 0';
      CREATE TABLE free_trial_ip_usage(ip_key text PRIMARY KEY,used int, expires_at timestamptz NOT NULL DEFAULT (now()+interval '2 years'));`);
    for (const migration of [
      "2026-12-21_guest_first_draft",
      "2026-12-22_guest_phone_upload",
    ]) {
      await db.exec(readFileSync("migrations/" + migration + ".sql", "utf8"));
    }
    const ip = "a".repeat(64),
      other = "b".repeat(64);
    const open = async (n: number, key = ip, cap = 20) =>
      (
        await db.query<{ result: string }>(
          "select reserve_guest_phone_upload($1,$2,$3) as result",
          [String(n).padStart(64, "0"), key, cap],
        )
      ).rows[0].result;
    await db.exec("set role anon");
    await expect(open(1)).rejects.toThrow(/permission denied/);
    await db.exec("set role authenticated");
    await expect(open(1)).rejects.toThrow(/permission denied/);
    await db.exec("set role service_role");
    expect(await open(1)).toBe("reserved");
    expect(await open(1, other)).toBe("duplicate");
    expect(await open(2)).toBe("reserved");
    expect(await open(3)).toBe("reserved");
    expect(await open(4)).toBe("limited");
    expect(await open(4, other, 1)).toBe("limited");
    await db.exec("reset role");
    expect((await db.query("select * from daily_stats")).rows).toHaveLength(0);
    expect(
      (await db.query("select * from free_trial_ip_usage")).rows,
    ).toHaveLength(0);
    await db.exec(
      "insert into system_settings values('emergency_brake','true')",
    );
    expect(await open(4, other)).toBe("unavailable");
    await db.exec("update system_settings set value='false'");
    const receipt = randomUUID();
    await db.query("select first_draft_step('reserve',$1,$2,20)", [
      receipt,
      ip,
    ]);
    expect(await open(4, other, 1)).toBe("limited");
    await db.query("select first_draft_step('complete',$1)", [receipt]);
    expect(await open(4)).toBe("used");
    expect(await open(4, other)).toBe("reserved");
    await db.exec(
      "update guest_phone_opens set opened_at=now()-interval '3 days'",
    );
    expect(await open(5, other)).toBe("reserved");
    expect(await open(4, other)).toBe("duplicate");
    expect(
      (
        await db.query(
          "select * from guest_phone_opens where ip_key is not null",
        )
      ).rows,
    ).toHaveLength(1);
  } finally {
    await db.close();
  }
}, 30000);
