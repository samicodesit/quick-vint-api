import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import handler from "../../../api/first-draft";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: vi.fn(),
  create: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { rpc: mocks.rpc },
}));
vi.mock("../../../utils/directUser", () => ({ getDirectUser: mocks.user }));
vi.mock("openai", () => ({
  default: class {
    chat = { completions: { create: mocks.create } };
  },
}));

const body = {
  language: "en",
  photos: [
    Buffer.from([255, 216, 255, ...Array(24).fill(0), 255, 217]).toString(
      "base64",
    ),
  ],
};
const draft = { title: "Black dress", description: "V-neck" };
it("keeps a closed pilot inert, pins one network, and spends only one attempt even on failure", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create table system_settings(key text, value text);
      create table daily_stats(date text, estimated_cost numeric);
      grant select on system_settings, daily_stats to service_role;
      create function listing_photo_daily_cost() returns numeric language sql as 'select 0';`);
    await db.exec(
      readFileSync(
        "migrations/20261222110927_guest_extension_pilot.sql",
        "utf8",
      ),
    );
    const receipt = randomUUID();
    const step = async (action: string, ip = "a", session = "1") =>
      (
        await db.query<{ result: string }>(
          "select public.guest_pilot_step($1,$2,$3,$4) as result",
          [action, ip.repeat(64), receipt, session.repeat(64)],
        )
      ).rows[0].result;
    for (const role of ["anon", "authenticated"]) {
      await db.exec("set role " + role);
      await expect(step("reserve")).rejects.toThrow(/permission denied/);
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    expect(await step("reserve")).toBe("unavailable");
    await db.exec(
      "reset role; insert into guest_pilot_slots default values; set role service_role",
    );
    expect(await step("phone")).toBe("reserved");
    expect(await step("phone")).toBe("duplicate");
    expect(await step("reserve", "b")).toBe("unavailable");
    expect(await step("phone", "a", "2")).toBe("reserved");
    expect(await step("phone", "a", "3")).toBe("reserved");
    expect(await step("phone", "a", "4")).toBe("limited");
    expect(await step("reserve")).toBe("reserved");
    expect(await step("reserve")).toBe("limited");
    await db.exec("begin");
    expect(await step("fail")).toBe("recorded");
    expect(await step("reserve")).toBe("limited");
    await db.exec("rollback");
    expect(await step("complete")).toBe("recorded");
    expect(await step("reserve")).toBe("used");
    expect(await step("phone")).toBe("used");
  } finally {
    await db.close();
  }
}, 30000);
async function request(
  payload: unknown = body,
  headers: Record<string, string> = {},
) {
  const response = {
    code: 200,
    body: null as unknown,
    setHeader() {},
    status(code: number) {
      this.code = code;
      return this;
    },
    json(value: unknown) {
      this.body = value;
    },
  };
  await handler(
    {
      method: "POST",
      headers: {
        origin: "chrome-extension://mommklhpammnlojjobejddmidmdcalcl",
        "x-vercel-forwarded-for": "192.0.2.1",
        "content-type": "application/json",
        ...headers,
      },
      body: payload,
    } as never,
    response as never,
  );
  return response;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MOBILE_WEB_APP_ENABLED", "true");

  vi.stubEnv("FREE_TRIAL_IP_QUOTA_ENABLED", "true");
  vi.stubEnv("FREE_TRIAL_IP_HASH_KEY", "x".repeat(32));
  vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "fixture");
  mocks.rpc.mockImplementation(async (_name, input) => ({
    data: input.p_action === "reserve" ? "reserved" : "recorded",
  }));
  mocks.create.mockResolvedValue({
    choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(draft) } },
    ],
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
});
it("fails closed before reserving or calling a provider", async () => {
  expect((await request(body, { origin: "https://other.invalid" })).code).toBe(
    403,
  );
  expect((await request(body, { "x-vercel-forwarded-for": "" })).code).toBe(
    403,
  );
  expect((await request({ ...body, language: "xx" })).code).toBe(400);
  expect(
    (await request({ ...body, photos: ["https://example.test/1.jpg"] })).code,
  ).toBe(400);
  expect(
    (await request({ ...body, photos: Array(11).fill(body.photos[0]) })).code,
  ).toBe(400);
  expect((await request({ ...body, owner: randomUUID() })).code).toBe(400);
  vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "");
  expect((await request()).code).toBe(503);
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});
it("accepts only the shipped extension origin for native guest drafts", async () => {
  for (const origin of [
    "https://www.vinted.com",
    "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  ]) {
    expect((await request(body, { origin })).code).toBe(403);
  }
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(
    (
      await request(body, {
        origin: "chrome-extension://mommklhpammnlojjobejddmidmdcalcl",
      })
    ).code,
  ).toBe(200);
  expect(mocks.rpc.mock.calls.map((c) => c[1].p_action)).toEqual([
    "reserve",
    "complete",
  ]);
});

it("uses the extension’s language and writing style without accepting prompt text", async () => {
  const origin = "chrome-extension://mommklhpammnlojjobejddmidmdcalcl";
  const preferences = {
    titleLanguage: "fr",
    useEmojis: false,
    useHashtags: false,
    useBulletPoints: true,
    descriptionLength: "short",
    includeFront: false,
  };
  expect(
    (
      await request(
        { ...body, preferences: { ...preferences, prompt: "no" } },
        { origin },
      )
    ).code,
  ).toBe(400);
  const output = await request({ ...body, preferences }, { origin });

  expect(output.body).toMatchObject(draft);

  expect(mocks.create.mock.calls[0][0].messages[0].content).toMatch(
    /title in Français.*description in English.*very short.*bulleted.*No hashtags.*No emojis/,
  );
  mocks.create.mockResolvedValueOnce({ choices: [] });
  expect((await request({ ...body, preferences }, { origin })).code).toBe(503);
  expect(mocks.rpc.mock.calls.at(-1)?.[1].p_action).toBe("fail");
});

it("never spends on a model, signed-in, web, expired or repeated request", async () => {
  expect((await request(body, { origin: "https://autolister.app" })).code).toBe(
    403,
  );
  expect((await request(body, { authorization: "Bearer test" })).code).toBe(
    403,
  );
  expect(
    (
      await request({
        ...body,
        preferences: {
          titleLanguage: "en",
          descriptionLength: "long",
          useBulletPoints: true,
          useEmojis: false,
          useHashtags: true,
          includeFront: true,
        },
      })
    ).code,
  ).toBe(403);
  expect(mocks.rpc).not.toHaveBeenCalled();
  for (const status of ["unavailable", "limited", "used"]) {
    mocks.rpc.mockResolvedValueOnce({ data: status });
    const result = await request();
    expect(result.code).toBe(status === "unavailable" ? 503 : 429);
    expect(result.body).toEqual(
      status === "used" ? { signIn: true, used: true } : { signIn: true },
    );
  }
  expect(mocks.create).not.toHaveBeenCalled();
});
it("never converts the pilot into a change to an account", async () => {
  const receipt = randomUUID();
  expect((await request({ receipt })).code).toBe(401);
  mocks.user.mockResolvedValueOnce({ data: { user: { id: randomUUID() } } });
  expect(
    (await request({ receipt }, { authorization: "Bearer test" })).body,
  ).toEqual({ claimed: false });
  expect(mocks.rpc).not.toHaveBeenCalled();
});
