import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it, vi, afterEach } from "vitest";
import handler from "../../../api/user/web-feedback";

const { rpc, auth } = vi.hoisted(() => ({ rpc: vi.fn(), auth: vi.fn() }));
vi.mock("../../../utils/supabaseClient", () => ({ supabase: { rpc } }));
vi.mock("../../../utils/directUser", () => ({ getDirectUser: auth }));
const suggestion = { feedback: "Add a size filter", locale: "en" };
async function request(
  body: unknown,
  authorization?: string,
  origin = "https://autolister.app",
) {
  vi.stubEnv("MOBILE_WEB_APP_ENABLED", "true");
  const res = {
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    json: vi.fn().mockReturnThis(),
  };
  await handler(
    {
      method: "POST",
      headers: { origin, authorization, "content-type": "application/json" },
      body,
    } as never,
    res as never,
  );
  return res.status.mock.calls[0][0];
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it("only submits feedback for a verified owner or receipt and never accepts credit instructions", async () => {
  const receipt = randomUUID(),
    id = randomUUID();
  expect(await request(suggestion)).toBe(401);
  for (const body of [
    { ...suggestion, owner: id },
    { ...suggestion, decision: "approve" },
    { ...suggestion, feedback: "   " },
    { ...suggestion, feedback: "a".repeat(12) },
    { ...suggestion, feedback: "x".repeat(601) },
  ])
    expect(await request(body, "Bearer x")).toBe(400);
  expect(
    await request(
      { ...suggestion, receipt },
      undefined,
      "https://other.invalid",
    ),
  ).toBe(403);
  expect(await request({ ...suggestion, receipt }, "Bearer x")).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValue({ data: "submitted" });
  expect(await request({ ...suggestion, receipt })).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith("web_feedback_step", {
    p_action: "guest",
    p_receipt: receipt,
    p_feedback: suggestion.feedback,
    p_locale: "en",
  });
  auth.mockResolvedValue({ data: { user: { id } } });
  expect(await request(suggestion, "Bearer x")).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith("web_feedback_step", {
    p_action: "member",
    p_owner: id,
    p_feedback: suggestion.feedback,
    p_locale: "en",
  });
  rpc.mockResolvedValue({ data: "dismissed" });
  expect(await request({ dismiss: true }, "Bearer x")).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith("web_feedback_step", {
    p_action: "dismiss",
    p_owner: id,
  });
  rpc.mockResolvedValue({ error: {} });
  expect(await request(suggestion, "Bearer x")).toBe(503);
});
it("does not grant on feedback or sign-in, and only allows one manual decision and adjustment", async () => {
  const db = new PGlite(),
    a = randomUUID(),
    b = randomUUID(),
    c = randomUUID(),
    r = randomUUID();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE TABLE profiles(id uuid PRIMARY KEY, created_at timestamptz default now(),subscription_status text default 'free',free_lifetime_generations_used int default 0,pack_credits int default 0,paid_access_expires_at timestamptz,account_status text default 'active');
 CREATE TABLE credit_ledger(user_id uuid,type text,delta int,balance_after int,metadata jsonb);
 CREATE TABLE free_trial_ip_usage(ip_key text PRIMARY KEY,used int, expires_at timestamptz);
 INSERT INTO profiles(id,pack_credits) VALUES ('${a}',7),('${b}',0),('${c}',0);`);
    await db.exec(
      readFileSync("migrations/2026-12-21_guest_first_draft.sql", "utf8"),
    );
    await db.exec(
      readFileSync(
        "migrations/20261223135220_web_paywall_feedback.sql",
        "utf8",
      ),
    );
    const scalar = async (sql: string, ...params: unknown[]) =>
      (await db.query<{ v: unknown }>("select " + sql + " as v", params))
        .rows[0].v;
    const send = (owner: string | null, receipt: string | null = null) =>
      scalar(
        "web_feedback_step($1,$2,$3,'I want more filters','en')",
        owner ? "member" : "guest",
        owner,
        receipt,
      );
    const review = (id: unknown, d = "approve") =>
      scalar("review_web_feedback($1,$2)", id, d);
    const count = () => scalar("(select count(*)::int from credit_ledger)");
    const balance = (id: string) =>
      scalar("(select pack_credits from profiles where id=$1)", id);
    expect(
      await scalar(
        "has_function_privilege('authenticated','public.review_web_feedback(uuid,text)','execute')",
      ),
    ).toBe(false);
    expect(
      await scalar(
        "has_table_privilege('anon','public.web_paywall_feedback','select')",
      ),
    ).toBe(false);
    expect(await send(a)).toBe("submitted");
    expect(await send(a)).toBe("already");
    expect(await send(null, r)).toBe("unavailable");
    await db.query(
      "insert into first_draft_attempts(receipt,ip_key,state) values ($1,repeat('a',64),'complete')",
      [r],
    );
    expect(await send(null, r)).toBe("submitted");
    expect(await send(null, r)).toBe("already");
    const gid = await scalar(
      "(select id from web_paywall_feedback where receipt=$1)",
      r,
    );
    expect(await review(gid)).toBe("unavailable");
    expect(await scalar("claim_feedback_draft($1,$2)", r, b)).toBe(true);
    expect(await scalar("claim_feedback_draft($1,$2)", r, c)).toBe(false);
    expect(await send(b)).toBe("already");
    expect(await balance(a)).toBe(7);
    expect(await balance(b)).toBe(0);
    expect(await count()).toBe(0);
    expect(await review(gid, "dismiss")).toBe("dismissed");
    expect(await review(gid)).toBe("already_dismissed");
    expect(await count()).toBe(0);
    const mid = await scalar(
      "(select id from web_paywall_feedback where owner_id=$1)",
      a,
    );
    expect(await review(mid, "other")).toBe("unavailable");
    expect(await review(mid)).toBe("granted");
    expect(await review(mid)).toBe("already_granted");
    expect(await review(mid, "dismiss")).toBe("already_granted");
    expect(await balance(a)).toBe(12);
    expect(await count()).toBe(1);
    expect(await scalar("(select type from credit_ledger)")).toBe("adjustment");
    expect(await scalar("web_feedback_step('dismiss',$1)", c)).toBe(
      "dismissed",
    );
    expect(await send(c)).toBe("already");
  } finally {
    await db.close();
  }
}, 20000);
