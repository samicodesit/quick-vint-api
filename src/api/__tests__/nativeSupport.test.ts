import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import deletion from "../../../api/mobile/delete-account";
import report from "../../../api/mobile/report";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: { getUser: mocks.getUser },
    rpc: mocks.rpc,
    from: mocks.from,
  },
}));

const guest = {
  id: randomUUID(),
  is_anonymous: true,
  app_metadata: { native_mobile: true },
};
const member = {
  id: randomUUID(),
  is_anonymous: false,
  email_confirmed_at: "2026-01-01",
};
const reason = { reason: "offensive", requestId: randomUUID() };
beforeEach(() => {
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "true");
  vi.stubEnv("ADMIN_SECRET", "staff-only");
  vi.stubEnv("FREE_TRIAL_IP_HASH_KEY", "local-test-only".repeat(4));
  mocks.getUser.mockResolvedValue({ data: { user: guest } });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

async function send(
  handler: typeof deletion,
  body: unknown,
  token = "device",
  method = "POST",
  offset = "0",
) {
  const res = {
    code: 0,
    data: null as any,
    cache: "",
    setHeader(name: string, value: string) {
      if (name === "Cache-Control") this.cache = value;
    },
    status(code: number) {
      this.code = code;
      return this;
    },
    json(value: unknown) {
      this.data = value;
    },
  };
  await handler(
    {
      method,
      query: { offset },
      headers: {
        "content-type": "application/json",
        "x-autolister-client": "ios",
        authorization: "Bearer " + token,
      },
      body,
    } as any,
    res as any,
  );
  expect(res.cache).toBe("private, no-store");
  return res;
}

it("accepts only explicit deletion for the authenticated owner and fails closed on write errors", async () => {
  expect((await send(deletion, { confirm: false })).code).toBe(400);
  expect(
    (await send(deletion, { confirm: true, userId: member.id })).code,
  ).toBe(400);
  expect((await send(report, { reason: "offensive", photos: [] })).code).toBe(
    400,
  );
  expect((await send(report, { reason: "invalid" })).code).toBe(400);
  expect((await send(report, reason, "")).code).toBe(401);
  mocks.getUser.mockResolvedValueOnce({
    data: { user: { ...guest, app_metadata: {} } },
  });
  expect((await send(deletion, { confirm: true })).code).toBe(401);
  mocks.getUser.mockResolvedValueOnce({
    data: { user: { ...member, email_confirmed_at: null } },
  });
  expect((await send(deletion, { confirm: true })).code).toBe(403);
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce({ error: { message: "private" } });
  const result = await send(deletion, { confirm: true });
  expect(result.code).toBe(503);
  expect(result.data).toEqual({ code: "support_unavailable" });
  mocks.rpc.mockResolvedValueOnce({ data: "limited" });
  expect((await send(report, reason)).code).toBe(429);
});

it("only the staff bearer may read the relevant pending queue, including when native entry is paused", async () => {
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "false");
  expect((await send(report, reason)).code).toBe(404);
  expect((await send(report, null, "device", "GET")).code).toBe(401);
  expect((await send(deletion, null, "staff-only", "GET", "-1")).code).toBe(
    400,
  );
  expect(mocks.from).not.toHaveBeenCalled();
  const queue = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    range: vi.fn().mockResolvedValue({ data: [] }),
  };
  mocks.from.mockReturnValue(queue);
  expect((await send(report, null, "staff-only", "GET", "50")).data).toEqual({
    requests: [],
  });
  expect(mocks.from).toHaveBeenCalledWith("native_support_requests");
  expect(queue.eq).toHaveBeenCalledWith("kind", "report");
  expect(queue.is).toHaveBeenCalledWith("reviewed_at", null);
  expect(queue.range).toHaveBeenCalledWith(50, 99);
  expect((await send(deletion, null, "staff-only", "GET")).code).toBe(200);
  expect(queue.eq).toHaveBeenCalledWith("kind", "deletion");
});

it("queues guest and verified member work exactly once without an account mutation", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,is_anonymous boolean,raw_app_meta_data jsonb,
        email text,phone text,email_confirmed_at timestamptz,phone_confirmed_at timestamptz);`);
    await db.query(
      "INSERT INTO auth.users(id,is_anonymous,raw_app_meta_data,email_confirmed_at) VALUES ($1,true,$2,null),($3,false,'{}',now())",
      [guest.id, JSON.stringify(guest.app_metadata), member.id],
    );
    await db.exec(
      readFileSync("migrations/2026-12-26_native_support.sql", "utf8"),
    );
    await db.exec("SET ROLE anon");
    await expect(
      db.query("SELECT * FROM public.native_support_requests"),
    ).rejects.toThrow(/permission denied/);
    await db.exec("SET ROLE authenticated");
    await expect(
      db.query(
        "SELECT public.submit_native_support('deletion','ios',$1,true,null,null)",
        [guest.id],
      ),
    ).rejects.toThrow(/permission denied/);
    await db.exec("SET ROLE service_role");
    mocks.rpc.mockImplementation(async (name, args) => {
      expect(name).toBe("submit_native_support");
      const { p_kind, p_platform, p_owner, p_guest, p_reason, p_generation } =
        args;
      return (
        await db.query(
          "SELECT public.submit_native_support($1,$2,$3,$4,$5,$6) AS data",
          [p_kind, p_platform, p_owner, p_guest, p_reason, p_generation],
        )
      ).rows[0];
    });
    const r = await send(report, reason);
    expect(r.code).toBe(202);
    expect(r.data.status).toBe("queued");
    expect((await send(report, reason)).data).toEqual(r.data);
    const d = await send(deletion, { confirm: true });
    expect(d.code).toBe(202);
    expect((await send(deletion, { confirm: true })).data).toEqual(d.data);
    mocks.getUser.mockResolvedValue({ data: { user: member } });
    const md = await send(deletion, { confirm: true });
    expect(md.code).toBe(202);
    expect(md.data.requestId).not.toEqual(d.data.requestId);
    const rows = (
      await db.query("select * from public.native_support_requests")
    ).rows;
    expect(rows).toHaveLength(3);
    expect(rows).toContainEqual(
      expect.objectContaining({
        kind: "report",
        owner_id: guest.id,
        reason: reason.reason,
        generation_id: reason.requestId,
      }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({
        kind: "deletion",
        identity_kind: "member",
        owner_id: member.id,
        reviewed_at: null,
      }),
    );
    // A reference can confirm deletion after the guest session is gone.
    // Unknown references and database errors must never imply completion.
    const check = (reference: string) => send(deletion, { reference }, "");
    expect((await check(randomUUID())).code).toBe(400);
    expect((await check(md.data.requestId + "x")).code).toBe(400);
    const forged =
      d.data.requestId.split(".")[0] + "." + md.data.requestId.split(".")[1];
    expect((await check(forged)).code).toBe(400);
    expect(mocks.from).not.toHaveBeenCalled();
    const lookup = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn(async () => {
        const id = lookup.eq.mock.calls.find(([key]) => key === "id")?.[1];
        lookup.eq.mockClear();
        const { rows } = await db.query(
          "SELECT id FROM native_support_requests WHERE kind='deletion' AND id=$1",
          [id],
        );
        return { data: rows[0] ?? null, error: null };
      }),
    };
    mocks.from.mockReturnValue(lookup);
    expect((await check(d.data.requestId)).data).toEqual({ status: "pending" });
    await db.exec("reset role");
    await db.exec("begin");
    await db.query("delete from auth.users where id=$1", [guest.id]);
    expect((await check(d.data.requestId)).data).toEqual({ status: "deleted" });
    expect((await check(md.data.requestId)).data).toEqual({
      status: "pending",
    });
    await db.exec("rollback");
    lookup.maybeSingle.mockRejectedValueOnce(Error("offline"));
    expect((await check(d.data.requestId)).code).toBe(503);
    expect((await db.query("select * from auth.users")).rows).toHaveLength(2);
    await db.query(
      "update auth.users set email_confirmed_at=null where id=$1",
      [member.id],
    );
    expect((await send(deletion, { confirm: true })).code).toBe(401);
  } finally {
    await db.close();
  }
}, 25000);
