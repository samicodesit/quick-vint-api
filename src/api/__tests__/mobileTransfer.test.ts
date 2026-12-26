import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it, vi } from "vitest";
import handler from "../../../api/mobile/transfer";
import { CHROME_EXTENSION_ORIGIN } from "../../../utils/allowedOrigins";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn() }));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { rpc: mocks.rpc, auth: { getUser: mocks.getUser } },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

const extension = { origin: CHROME_EXTENSION_ORIGIN };
const phone = { authorization: "Bearer anonymous-device" };
const items = [
  {
    title: "Linen shirt",
    description: "Loose fit.\nSmall mark on cuff.",
    count: 2,
  },
  { title: "Trousers", description: "Worn once", count: 1 },
];
async function send(body: unknown, headers: Record<string, string> = {}) {
  const res = {
    code: 200,
    data: {} as any,
    setHeader() {},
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
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-vercel-forwarded-for": "192.0.2.1",
        ...headers,
      },
      body,
    } as any,
    res as any,
  );
  return res;
}

it("also gates extension requests on the restricted network", async () => {
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "true");
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", "internal");
  vi.stubEnv("NATIVE_MOBILE_TEST_NETWORKS", "");
  vi.stubEnv("MOBILE_TRANSFER_ENABLED", "true");
  expect((await send({ action: "open" }, extension)).code).toBe(404);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("rejects foreign origins, unsupported payloads, and unauthenticated starts", async () => {
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "true");
  vi.stubEnv("MOBILE_TRANSFER_ENABLED", "false");
  expect((await send({ action: "open" }, extension)).code).toBe(404);
  vi.stubEnv("MOBILE_TRANSFER_ENABLED", "true");
  const pair = {
    id: "123e4567-e89b-42d3-a456-426614174056",
    key: "f".repeat(64),
  };
  expect((await send({ action: "open" })).code).toBe(403);
  expect(
    (await send({ action: "open" }, { origin: "https://autolister.app" })).code,
  ).toBe(403);
  expect((await send({ action: "read", ...pair, index: 0 })).code).toBe(403);
  expect(
    (await send({ action: "start", ...pair, items }, extension)).code,
  ).toBe(403);
  expect((await send({ action: "start", ...pair, items })).code).toBe(401);
  expect(
    (
      await send(
        {
          action: "start",
          ...pair,
          items: Array(12).fill({ ...items[0], count: 10 }),
        },
        phone,
      )
    ).code,
  ).toBe(400);
  expect(
    (
      await send({
        action: "put",
        ...pair,
        index: 0,
        jpeg: "not an image at all",
      })
    ).code,
  ).toBe(400);
  expect(
    (await send({ action: "put", ...pair, index: 100, jpeg: "B".repeat(200) }))
      .code,
  ).toBe(400);
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: "expired" });
  expect((await send({ action: "start", ...pair, items }, phone)).code).toBe(
    401,
  );
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("pairs once, requires complete ordered photos, isolates users and erases private drafts", async () => {
  vi.stubEnv("MOBILE_TRANSFER_ENABLED", "true");
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "true");
  vi.stubEnv("FREE_TRIAL_IP_HASH_KEY", "a".repeat(32));
  const db = new PGlite();
  try {
    await db.exec(
      "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;",
    );
    await db.exec(
      readFileSync("migrations/2026-12-26_mobile_transfer.sql", "utf8"),
    );
    await db.exec("set role authenticated");
    await expect(
      db.query("select public.mobile_transfer('open',null,null)"),
    ).rejects.toThrow(/permission denied/);
    await db.exec("set role anon");
    await expect(
      db.query("select * from public.mobile_transfer_photos"),
    ).rejects.toThrow(/permission denied/);
    await db.exec("set role service_role");
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "local",
          is_anonymous: true,
          app_metadata: { native_mobile: true },
        },
      },
    });
    mocks.rpc.mockImplementation(async (name, args) => {
      expect(name).toBe("mobile_transfer");
      const keys = Object.keys(args);
      const query =
        "select public.mobile_transfer(" +
        keys.map((k, i) => k + " => $" + (i + 1)).join(",") +
        ") as data";
      const values = keys.map((k) =>
        k === "p_items" ? JSON.stringify(args[k]) : args[k],
      );
      return (await db.query(query, values)).rows[0];
    });
    const { id, reader, writer } = (await send({ action: "open" }, extension))
      .data;
    expect(reader).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(mocks.rpc.mock.calls)).not.toContain(reader);
    const desktop = (action: string, extra: object = {}) =>
      send({ action, id, key: reader, ...extra }, extension);
    const start = () =>
      send({ action: "start", id, key: writer, items }, phone);
    expect((await desktop("status")).data).toEqual({ started: false });
    const { upload } = (await start()).data;
    expect(upload).toMatch(/^[a-f0-9]{64}$/);
    expect((await start()).code).toBe(410);
    expect((await desktop("status")).data).toEqual({ started: true });
    expect((await desktop("status", { key: upload })).code).toBe(410);
    expect((await desktop("read", { index: 0 })).code).toBe(409);
    const jpeg = (n: number) =>
      Buffer.from([255, 216, 255, ...Array(128).fill(n), 255, 217]).toString(
        "base64",
      );
    const put = (index: number, n = index) =>
      send({ action: "put", id, key: upload, index, jpeg: jpeg(n) });
    const finish = () => send({ action: "finish", id, key: upload });
    expect((await put(1)).code).toBe(200);
    expect((await put(1)).code).toBe(200);
    expect((await put(1, 2)).code).toBe(409);
    expect((await put(3)).code).toBe(409);
    expect((await finish()).code).toBe(409);
    expect((await put(2)).code).toBe(200);
    expect((await put(0)).code).toBe(200);
    expect((await finish()).code).toBe(200);
    expect((await finish()).code).toBe(200);
    expect((await put(0)).code).toBe(409);
    expect((await desktop("status")).data).toEqual({ items });
    for (let index = 0; index < 3; index++)
      expect((await desktop("read", { index })).data).toEqual({
        jpeg: jpeg(index),
      });
    expect((await desktop("close")).code).toBe(200);
    expect((await desktop("status")).code).toBe(410);
    for (let i = 0; i < 7; i++)
      expect((await send({ action: "open" }, extension)).code).toBe(200);
    expect((await send({ action: "open" }, extension)).code).toBe(429);
    await db.exec("reset role");
    expect(
      (await db.query("SELECT * FROM public.mobile_transfer_photos")).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.query(
          "SELECT * FROM public.mobile_transfers WHERE items IS NOT NULL",
        )
      ).rows,
    ).toHaveLength(0);
    const { id: otherId, reader: otherKey } = (
      await send(
        { action: "open" },
        { ...extension, "x-vercel-forwarded-for": "192.0.2.2" },
      )
    ).data;
    await db.exec(
      "update public.mobile_transfers set expires_at = now() - interval '1 minute'",
    );
    expect((await desktop("status", { id: otherId, key: otherKey })).code).toBe(
      410,
    );
    expect((await send({ action: "open" }, extension)).code).toBe(200);
    expect(
      (await db.query("select * from public.mobile_transfers")).rows,
    ).toHaveLength(1);
  } finally {
    await db.close();
  }
}, 25000);
