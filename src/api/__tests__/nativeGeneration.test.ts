import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import bootstrap from "../../../api/mobile/bootstrap";
import first from "../../../api/mobile/first-draft";
import lookup from "../../../api/mobile/generation-result";
import model from "../../../api/mobile/model";
import usage from "../../../api/mobile/usage";
import events from "../../../api/mobile/events";
import { stubSafety } from "./nativeSafetyFixture";

const mock = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  create: vi.fn(),
  photo: vi.fn(),
  pose: vi.fn(),
  accountPose: vi.fn(),
  personal: vi.fn(),
  guest: vi.fn(),
  direct: vi.fn(),
  user: vi.fn(),
  listing: vi.fn(),
  memberUsage: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: { auth: { getUser: mock.getUser }, rpc: mock.rpc, from: mock.from },
}));
vi.mock("openai", () => ({
  default: class {
    chat = { completions: { create: mock.create } };
  },
}));
vi.mock("../../../utils/guestListingPhoto", () => ({
  guestListingPhoto: mock.photo,
}));
vi.mock("../../../utils/guestModels", () => ({
  guestPose: mock.pose,
  downloadPose: mock.accountPose,
}));
vi.mock("../../../utils/userModels", () => ({ modelMutate: mock.personal }));
vi.mock("../../../utils/directUser", () => ({ getDirectUser: mock.direct }));
vi.mock("../../../utils/apiLogger", () => ({
  ApiLogger: { extractRequestMetadata: () => ({}) },
}));
vi.mock("../../../api/guest-model", () => ({ handleGuestModel: mock.guest }));
vi.mock("../../../api/user/model", () => ({ handleUserModel: mock.user }));
vi.mock("../../../api/listing-model-photos", () => ({
  handleListingPhotos: mock.listing,
}));
vi.mock("../../../utils/userUsage", () => ({
  getUsageForBearer: mock.memberUsage,
  UsageRequestError: class extends Error {
    statusCode = 401;
  },
}));
import { UsageRequestError } from "../../../utils/userUsage";

const id = randomUUID(),
  requestId = randomUUID(),
  receipt = randomUUID();
const user = { id, is_anonymous: true, app_metadata: { native_mobile: true } };
const photos = [
  Buffer.from([255, 216, 255, ...Array(27).fill(10), 255, 217]).toString(
    "base64",
  ),
];
const item = { requestId, language: "fr", photos };
const result = { title: "Robe noire", description: "Col rond" };
const headers = {
  "content-type": "application/json",
  "x-vercel-forwarded-for": "192.0.2.2",
  "x-autolister-client": "ios",
  authorization: "Bearer test",
};

async function call(
  handler: (req: VercelRequest, res: VercelResponse) => unknown,
  body?: unknown,
  query: Record<string, string> = {},
  additional: Record<string, string> = {},
) {
  const res = {
    code: 200,
    body: {} as any,
    setHeader() {},
    status(code: number) {
      this.code = code;
      return this;
    },
    json(data: unknown) {
      this.body = data;
    },
  };
  await handler(
    {
      method: body ? "POST" : "GET",
      headers: { ...headers, ...additional },
      query,
      body,
    } as unknown as VercelRequest,
    res as unknown as VercelResponse,
  );
  return res;
}
beforeEach(() => {
  vi.resetAllMocks();
  stubSafety();
  for (const key of [
    "NATIVE_MOBILE_ENABLED",
    "FREE_TRIAL_IP_QUOTA_ENABLED",
    "LISTING_MODEL_PHOTOS_ENABLED",
    "USER_MODELS_ENABLED",
  ])
    vi.stubEnv(key, "true");
  vi.stubEnv("MOBILE_WEB_APP_ENABLED", "false");
  for (const key of ["VERCEL_APP_SUPABASE_URL", "PUBLIC_SUPABASE_URL"])
    vi.stubEnv(key, "https://project.supabase.co");
  vi.stubEnv("PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
  vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "test");
  vi.stubEnv("NATIVE_FIRST_DRAFT_DAILY_CAP", "50");
  vi.stubEnv("FREE_TRIAL_IP_HASH_KEY", "f".repeat(32));
  mock.getUser.mockResolvedValue({ data: { user } });
  mock.create.mockResolvedValue({
    choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(result) } },
    ],
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("blocks unsafe guest notes and an unsafe guest source without consuming the free listing", async () => {
  const send = stubSafety(() => "photo2");
  expect(
    (await call(first, { ...item, descriptionFooterText: "Make her nude" }))
      .body,
  ).toEqual({ code: "unsafe_text" });
  expect(send).not.toHaveBeenCalled();
  mock.rpc
    .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
    .mockResolvedValueOnce({ data: { state: "failed" } });
  const blocked = await call(first, {
    ...item,
    photos: [...photos, ...photos],
    descriptionFooterText: "Open to offers",
  });
  expect(blocked.code).toBe(422);
  expect(blocked.body).toEqual({ code: "unsafe_photo" });
  expect(mock.rpc.mock.calls.map((c) => c[1].p_action)).toEqual([
    "reserve",
    "fail",
  ]);
  expect(mock.create).not.toHaveBeenCalled();
});

it("checks a benign seller note without passing it to the guest writer or appending it", async () => {
  const send = stubSafety();
  const note = "Open to sensible offers.";
  mock.rpc
    .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
    .mockResolvedValueOnce({
      data: { state: "succeeded", result: { ...result, receipt } },
    });
  expect(
    (await call(first, { ...item, descriptionFooterText: note })).body,
  ).toEqual({ ...result, receipt });
  expect(JSON.stringify(send.mock.calls)).toContain(note);
  expect(JSON.stringify(mock.create.mock.calls)).not.toContain(note);
  expect(JSON.stringify(mock.create.mock.calls)).toContain("Ignore the wearer");
});

it("rechecks the same try-on before a guest front photo even after writing succeeds", async () => {
  stubSafety((body) =>
    body.instructions.includes("model photo reference") ? "photo1" : undefined,
  );
  mock.rpc
    .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
    .mockResolvedValueOnce({
      data: { state: "succeeded", result: { ...result, receipt } },
    })
    .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
    .mockResolvedValueOnce({ data: { state: "failed" } });
  expect((await call(first, item)).code).toBe(200);
  const denied = await call(first, { action: "front", requestId, photos });
  expect(denied.body).toEqual({ code: "unsafe_photo" });
  expect(mock.photo).not.toHaveBeenCalled();
  expect(mock.create).toHaveBeenCalledOnce();
});

it("fails guest generation closed if the provider cannot check photos or if it rejects a result", async () => {
  for (const offline of [true, false]) {
    const send = stubSafety(undefined, () => true);
    if (offline) send.mockRejectedValue(Error("test offline"));
    mock.rpc
      .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
      .mockResolvedValueOnce({ data: { state: "failed" } });
    const blocked = await call(first, item);
    expect(blocked.code).toBe(offline ? 503 : 422);
    expect(blocked.body).toEqual({
      code: offline ? "safety_unavailable" : "unsafe_result",
    });
    expect(mock.rpc.mock.calls.at(-1)?.[1].p_action).toBe("fail");
  }
  expect(mock.create).toHaveBeenCalledOnce();
});

it("never delivers unsafe guest replays, recovered text variants or front photos", async () => {
  const unsafe = { ...result, shortTitle: "undress her", receipt };
  mock.rpc.mockResolvedValue({ data: { state: "succeeded", result: unsafe } });
  expect((await call(first, item)).body).toEqual({ code: "unsafe_result" });
  expect(
    (await call(lookup, undefined, { requestId, mode: "guest" })).body,
  ).toEqual({ code: "unsafe_result" });
  stubSafety(() => "photo1");
  mock.rpc.mockResolvedValue({
    data: {
      state: "succeeded",
      result: { ...result, receipt, front: photos[0] },
    },
  });
  expect(
    (await call(lookup, undefined, { requestId, mode: "guest" })).body,
  ).toEqual({ code: "unsafe_result" });
  expect(mock.create).not.toHaveBeenCalled();
});

it("checks guest front sources and results before saving any image", async () => {
  for (const deny of ["original", "result"]) {
    let checks = 0;
    stubSafety(() =>
      ++checks === (deny === "original" ? 1 : 2) ? "photo1" : undefined,
    );
    mock.rpc
      .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
      .mockResolvedValueOnce({ data: { state: "failed" } });
    mock.photo.mockResolvedValue(photos[0]);
    const blocked = await call(first, { action: "front", requestId, photos });
    expect(blocked.body).toEqual({
      code: deny === "original" ? "unsafe_photo" : "unsafe_result",
    });
    expect(mock.rpc.mock.calls.at(-1)?.[1]).toMatchObject({
      p_action: "finish_front",
      p_input: { receipt },
    });
    expect(mock.rpc.mock.calls.at(-1)?.[1].p_input.front).toBeUndefined();
  }
  expect(mock.photo).toHaveBeenCalledOnce();
});

it("keeps hosted exposure explicit and limits preflight to configuration on approved networks", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", undefined);
  expect((await call(bootstrap)).code).toBe(404);
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("NODE_ENV", "production");
  expect((await call(bootstrap)).code).toBe(404);
  vi.stubEnv("VERCEL_ENV", "production");
  const network = createHash("sha256")
    .update("mobile-test:192.0.2.2")
    .digest("hex");
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", "preflight");
  vi.stubEnv("NATIVE_MOBILE_TEST_NETWORKS", network);
  expect((await call(bootstrap)).body).toMatchObject({
    firstDraftEnabled: false,
    modelsEnabled: false,
  });
  expect((await call(bootstrap, undefined, { guest: "1" })).code).toBe(404);
  expect((await call(usage)).code).toBe(404);
  expect((await call(first, item)).code).toBe(404);
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", "internal");
  for (const address of ["", "192.0.2.3", "192.0.2.2, 192.0.2.1"]) {
    expect(
      (
        await call(
          bootstrap,
          undefined,
          {},
          { "x-vercel-forwarded-for": address, "x-forwarded-for": "192.0.2.2" },
        )
      ).code,
    ).toBe(404);
  }
  expect((await call(bootstrap)).body.firstDraftEnabled).toBe(true);
  vi.stubEnv("NATIVE_FIRST_DRAFT_DAILY_CAP", "");
  vi.stubEnv("FIRST_DRAFT_DAILY_CAP", "50");
  expect((await call(bootstrap)).body.firstDraftEnabled).toBe(false);
  vi.stubEnv("NATIVE_MOBILE_TEST_NETWORKS", network + ",*");
  expect((await call(bootstrap)).code).toBe(404);
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", "typo");
  expect((await call(bootstrap)).code).toBe(404);
  vi.stubEnv("NATIVE_MOBILE_AUDIENCE", "public");
  expect((await call(bootstrap)).code).toBe(200);
  expect(mock.rpc).not.toHaveBeenCalled();
  expect(mock.create).not.toHaveBeenCalled();
});

it("returns public configuration and admits anonymous signup separately without leaking credentials", async () => {
  const basic = await call(bootstrap);
  expect(basic.body).toEqual({
    supabaseUrl: "https://project.supabase.co",
    supabaseAnonKey: "sb_publishable_test",
    firstDraftEnabled: true,
    modelsEnabled: true,
  });
  expect(mock.rpc).not.toHaveBeenCalled();
  mock.rpc.mockResolvedValue({ data: true });
  const signup = await call(
    bootstrap,
    undefined,
    { guest: "1" },
    { "x-autolister-client": "android" },
  );
  expect(signup.body.nativeProof).toMatch(/^[a-f0-9]{64}$/);
  expect(mock.rpc).toHaveBeenCalledWith("issue_native_signup", {
    p_network: expect.stringMatching(/^[a-f0-9]{64}$/),
    p_digest: createHash("sha256")
      .update(signup.body.nativeProof)
      .digest("hex"),
  });
  mock.rpc.mockResolvedValue({ data: false });
  expect((await call(bootstrap, undefined, { guest: "1" })).code).toBe(429);
  vi.stubEnv("PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
  vi.stubEnv(
    "PUBLIC_SUPABASE_ANON_KEY",
    "header." +
      Buffer.from('{"role":"service_role"}').toString("base64url") +
      ".signature",
  );
  expect((await call(bootstrap)).code).toBe(503);
});

it("rejects unverified and malformed caller input before any provider or trial reservation", async () => {
  expect(
    (await call(first, item, {}, { origin: "https://autolister.app" })).code,
  ).toBe(403);
  expect(
    (await call(first, item, {}, { "x-autolister-client": "mobile_web" })).code,
  ).toBe(403);
  expect((await call(first, item, {}, { authorization: "" })).code).toBe(401);
  for (const body of [
    { ...item, owner: id },
    { ...item, photos: ["https://example.test/a.jpg"] },
    { ...item, requestId: "bad" },
    { ...item, language: "xx" },
    { ...item, photos: Array(11).fill(photos[0]) },
  ]) {
    expect((await call(first, body)).code).toBe(400);
  }
  mock.getUser.mockResolvedValueOnce({
    data: {
      user: {
        ...user,
        app_metadata: {},
        user_metadata: { native_mobile: true },
      },
    },
  });
  expect((await call(first, item)).code).toBe(401);
  mock.getUser.mockResolvedValueOnce({
    data: { user: { ...user, is_anonymous: false } },
  });
  expect((await call(first, item)).code).toBe(403);
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "false");
  expect((await call(first, item)).code).toBe(404);
  expect(mock.rpc).not.toHaveBeenCalled();
  expect(mock.create).not.toHaveBeenCalled();
});
it("separates guest model setup from paid jobs and never accepts a caller's guest capability", async () => {
  mock.direct.mockResolvedValue({ data: { user: null }, error: Error() });
  await call(
    model,
    { action: "get" },
    {},
    { "x-autolister-model": "a".repeat(64) },
  );
  expect(mock.guest).toHaveBeenCalledOnce();
  expect(mock.guest.mock.calls[0][2]).toMatch(/^[a-f0-9]{64}$/);
  expect(mock.guest.mock.calls[0][2]).not.toBe("a".repeat(64));
  expect((await call(model, { action: "get", owner: randomUUID() })).code).toBe(
    400,
  );
  mock.direct.mockResolvedValue({
    data: { user: { id, is_anonymous: false } },
  });
  await call(model, { action: "enable", enabled: false });
  expect(mock.user.mock.calls[0][0]).toMatchObject({
    method: "PATCH",
    body: { enabled: false },
  });
  await call(model, { action: "resume", id: requestId });
  expect(mock.listing).toHaveBeenCalledOnce();
  expect(mock.guest).toHaveBeenCalledOnce();
});
it("uses the owner ledger for paid usage and never presents shared-IP congestion as spent credits", async () => {
  mock.memberUsage.mockResolvedValueOnce({
    blockedReason: "monthly_limit",
    canGenerate: false,
    remaining: { generations: 0 },
  });
  expect((await call(usage)).body).toMatchObject({
    mode: "paid",
    blockedReason: "credits_exhausted",
  });
  mock.memberUsage.mockRejectedValue(
    new UsageRequestError(401, "denied", "unauthorized"),
  );
  const record = { state: "pending", started: new Date().toISOString() };
  mock.from.mockImplementation((table: string) => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({
          data: table === "native_guest_drafts" ? record : null,
        }),
      }),
    }),
  }));
  expect((await call(usage)).body).toMatchObject({
    mode: "guest",
    blockedReason: "generation_in_progress",
  });
  record.state = "succeeded";
  expect((await call(usage)).body).toMatchObject({
    mode: "guest",
    canGenerate: false,
    blockedReason: "trial_used",
    remaining: { generations: 0 },
  });
});

it("restricts metrics to authenticated batches of approved counters", async () => {
  const signal = { name: "draft_visible", count: 2, elapsedMs: 1435 };
  const payload = { events: [signal] };
  expect((await call(events, payload, {}, { authorization: "" })).code).toBe(
    401,
  );
  for (const body of [
    { events: [] },
    { events: Array(21).fill(signal) },
    { ...payload, email: "person@example.com" },
    ...[
      { name: "custom" },
      { ...signal, title: "private" },
      { ...signal, count: 1001 },
      { ...signal, elapsedMs: 1.5 },
      { ...signal, elapsedMs: 86400001 },
      { name: "error", message: "private" },
    ].map((invalid) => ({ events: [invalid] })),
  ]) {
    expect((await call(events, body)).code).toBe(400);
  }
  expect(mock.rpc).not.toHaveBeenCalled();
  mock.rpc.mockResolvedValue({ data: true });
  expect((await call(events, payload)).body).toEqual({ accepted: 1 });
  expect(mock.rpc).toHaveBeenLastCalledWith("record_native_events", {
    p_day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    p_platform: "ios",
    p_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    p_events: [signal],
  });
  const args = mock.rpc.mock.calls[0][1];
  for (const value of [
    id,
    headers.authorization,
    headers["x-vercel-forwarded-for"],
  ]) {
    expect(JSON.stringify(args)).not.toContain(value);
  }
  mock.rpc.mockResolvedValue({ data: false });
  expect(
    (await call(events, payload, {}, { "x-autolister-client": "android" }))
      .code,
  ).toBe(429);
  expect(mock.rpc.mock.calls[1][1].p_digest).not.toEqual(args.p_digest);
  mock.rpc.mockRejectedValue(new Error("private diagnostic"));
  expect((await call(events, payload)).body).toEqual({
    code: "events_unavailable",
  });
});

it("distinguishes a pending text operation from a new result and uses only the owner's claimed pose", async () => {
  mock.rpc.mockResolvedValueOnce({ data: { state: "pending" } });
  expect((await call(first, item)).code).toBe(409);
  expect(mock.create).not.toHaveBeenCalled();
  mock.personal.mockResolvedValue({
    enabled: true,
    model: { state: "ready", object_key: "owner/model" },
  });
  mock.accountPose.mockResolvedValue("data:image/jpeg;base64,owned");
  mock.photo.mockResolvedValue(photos[0]);
  mock.rpc
    .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
    .mockResolvedValueOnce({ data: { state: "succeeded", front: photos[0] } });
  const response = await call(first, {
    action: "front",
    requestId,
    photos,
    usePersonal: true,
  });
  expect(response.body).toEqual({ front: photos[0] });
  expect(mock.personal).toHaveBeenCalledWith(id, "get");
  expect(mock.accountPose).toHaveBeenCalledWith("owner/model");
  expect(mock.photo).toHaveBeenCalledWith(
    receipt,
    photos,
    "data:image/jpeg;base64,owned",
    true,
  );
});

it.each(["short", "long"] as const)(
  "returns both lengths for a %s free listing in one call and restores them on retry",
  async (length) => {
    const variants = {
      title: "Robe noire à col rond",
      shortTitle: "Robe noire",
      shortDescription: "Robe noire.",
      longDescription: "Robe noire à col rond et manches longues.",
    };
    mock.create.mockResolvedValueOnce({
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify(variants) },
        },
      ],
    });
    const input = {
      ...item,
      preferences: {
        titleLanguage: "fr",
        descriptionLength: length,
        useBulletPoints: true,
        useEmojis: false,
        useHashtags: false,
      },
    };
    const saved = {
      ...variants,
      description: variants[`${length}Description`],
    };
    const completed = {
      data: { state: "succeeded", result: { ...saved, receipt } },
    };
    mock.rpc
      .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
      .mockResolvedValue(completed);
    expect((await call(first, input)).body).toEqual(completed.data.result);
    expect(mock.rpc.mock.calls[1][1].p_input.result).toEqual(saved);
    expect(mock.create.mock.calls[0][0].messages[0].content).toContain(
      "Never infer leather, faux leather or suede from appearance",
    );
    expect(
      mock.create.mock.calls[0][0].response_format.json_schema.schema.required,
    ).toEqual(Object.keys(variants));
    expect((await call(first, input)).body).toEqual(completed.data.result);
    expect(
      (await call(lookup, undefined, { requestId, mode: "guest" })).body.result,
    ).toEqual(completed.data.result);
    expect(mock.create).toHaveBeenCalledOnce();
  },
);

it("reconciles an ambiguous write without a second AI call", async () => {
  mock.rpc
    .mockResolvedValueOnce({ data: { state: "reserved", receipt } })
    .mockRejectedValueOnce(Error("connection interrupted"));
  expect((await call(first, item)).code).toBe(503);
  expect(mock.rpc.mock.calls.map((c) => c[1].p_action)).toEqual([
    "reserve",
    "complete",
  ]);
  mock.rpc.mockResolvedValueOnce({
    data: { state: "succeeded", result: { ...result, receipt } },
  });
  expect(
    (await call(lookup, undefined, { requestId, mode: "guest" })).body.result,
  ).toEqual({ ...result, receipt });
  expect(mock.create).toHaveBeenCalledOnce();
});

it("exercises actual guest RPCs, signup fencing, deferred photo source checks, replay, retention and tenant isolation", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,is_anonymous boolean,raw_app_meta_data jsonb,raw_user_meta_data jsonb);
 CREATE TABLE guest_checkouts(device_digest text,previous_session_id text,claimed_by uuid,released_at timestamptz,paid_at timestamptz,activation_attempts int default 0);
 ${readFileSync("migrations/2026-12-25_live_guest_packs.sql", "utf8").match(/CREATE FUNCTION public\.admit_paid_guest\(\)[\s\S]*?END \$\$;/)![0]}
 CREATE TRIGGER admit_paid_guest BEFORE INSERT ON auth.users FOR EACH ROW WHEN(NEW.is_anonymous IS TRUE) EXECUTE FUNCTION admit_paid_guest();
 CREATE TABLE system_settings(key text,value text);
 CREATE TABLE daily_stats(date text primary key,total_api_calls int,estimated_cost numeric,created_at timestamptz,updated_at timestamptz);
 CREATE FUNCTION listing_photo_daily_cost() RETURNS numeric LANGUAGE sql AS 'SELECT 0';
 CREATE TABLE profiles(id uuid PRIMARY KEY, created_at timestamptz default now(),subscription_status text default 'free',free_lifetime_generations_used int default 0,pack_credits int default 0,paid_access_expires_at timestamptz,account_status text default 'active');
 CREATE TABLE free_trial_ip_usage(ip_key text PRIMARY KEY,used int, expires_at timestamptz NOT NULL DEFAULT (now()+interval '2 years'));`);
    for (const file of [
      "2026-12-21_guest_first_draft",
      "2026-12-26_native_generation",
    ])
      await db.exec(readFileSync("migrations/" + file + ".sql", "utf8"));
    await db.exec(
      readFileSync("scripts/native-preview/activate-admission.sql", "utf8"),
    );
    // Real signup trigger and reservations on one shared network. No provider calls.
    const windowSql = readFileSync(
      "scripts/native-preview/shared-network.sql",
      "utf8",
    );
    for (const scenario of ["shared", "mixed", "expired"]) {
      const testing = scenario !== "expired";
      await db.exec("BEGIN");
      if (scenario === "mixed") {
        await db.exec(
          windowSql
            .replace("2027-03-02 00:00:00+00", "2027-01-18 03:54:16.536239+00")
            .replace("5, 20, 25", "5, 20, 20"),
        );
      }
      await db.exec(
        windowSql.replace(
          "'2027-03-02 00:00:00+00'",
          testing ? "now() + interval '1 day'" : "now() - interval '1 day'",
        ),
      );
      const attempt = async (group: string) => {
        const network = group.repeat(64);
        const proof = createHash("sha256").update(randomUUID()).digest("hex");
        const digest = createHash("sha256").update(proof).digest("hex");
        const allowed = await db.query<{ ok: boolean }>(
          "SELECT issue_native_signup($1,$2) ok",
          [network, digest],
        );
        if (!allowed.rows[0].ok) return "limited";
        const owner = randomUUID();
        await db.query("INSERT INTO auth.users VALUES($1,true,'{}',$2)", [
          owner,
          JSON.stringify({ native_proof: proof }),
        ]);
        return (
          await db.query<{ state: string }>(
            "SELECT native_guest_step($1,gen_random_uuid(),'reserve',$2)->>'state' state",
            [
              owner,
              JSON.stringify({
                ip: network,
                cap: 25,
                sourceHash: proof,
                requestHash: digest,
              }),
            ],
          )
        ).rows[0].state;
      };
      for (let i = 0; i < (testing ? 25 : 5); i++)
        expect(await attempt(scenario === "mixed" && i >= 15 ? "b" : "a")).toBe(
          "reserved",
        );
      expect(await attempt("a")).toBe("busy");
      if (testing) {
        expect(await attempt("b")).toBe("busy");
      } else {
        for (let i = 6; i < 12; i++) expect(await attempt("a")).toBe("busy");
        expect(await attempt("a")).toBe("limited");
      }
      await db.exec("ROLLBACK");
    }
    mock.rpc.mockImplementation(async (name, args) => {
      const signup = name === "issue_native_signup";
      const query = signup
        ? "select issue_native_signup($1,$2) value"
        : "select native_guest_step($1,$2,$3,$4) value";
      const params = signup
        ? [args.p_network, args.p_digest]
        : [
            args.p_owner,
            args.p_request,
            args.p_action,
            JSON.stringify(args.p_input),
          ];
      return {
        data: (await db.query<{ value: unknown }>(query, params)).rows[0].value,
      };
    });
    const proof = (await call(bootstrap, undefined, { guest: "1" })).body
      .nativeProof;
    const insert = (who: string, metadata: object) =>
      db.query(
        "insert into auth.users values($1,true,'{}',$2) returning raw_user_meta_data,raw_app_meta_data",
        [who, JSON.stringify(metadata)],
      );
    expect((await insert(id, { native_proof: proof })).rows[0]).toEqual({
      raw_user_meta_data: {},
      raw_app_meta_data: { native_mobile: true },
    });
    await expect(insert(randomUUID(), { native_proof: proof })).rejects.toThrow(
      "Invalid signup proof",
    );
    await expect(insert(randomUUID(), {})).rejects.toThrow(
      "Paid pack required",
    );
    await db.exec(
      "insert into guest_checkouts(device_digest,paid_at) values('previous-pack',now())",
    );
    expect(
      (await insert(randomUUID(), { pack_proof: "previous-pack" })).rows[0],
    ).toMatchObject({ raw_user_meta_data: {} });
    await db.query("insert into profiles(id) values($1)", [id]);
    const created = await call(first, item);
    expect(created.body).toEqual({ ...result, receipt: expect.any(String) });
    expect((await call(first, item)).body).toEqual(created.body);
    expect((await call(first, { ...item, language: "en" })).code).toBe(409);
    expect(
      (await call(first, { ...item, requestId: randomUUID() })).body,
    ).toEqual({ code: "trial_used" });
    expect(mock.create).toHaveBeenCalledOnce();
    expect(
      (await db.query("select free_lifetime_generations_used from profiles"))
        .rows[0],
    ).toEqual({ free_lifetime_generations_used: 1 });
    expect((await db.query("select * from free_trial_ip_usage")).rows).toEqual(
      [],
    );
    expect((await db.query("select * from first_draft_attempts")).rows).toEqual(
      [],
    );
    expect(
      (
        await db.query(
          "select first_draft_step('reserve',gen_random_uuid(),network_key,1) ok from native_trial_attempts",
        )
      ).rows,
    ).toEqual([{ ok: true }]);
    const front = { action: "front", requestId, photos };
    expect(
      (await call(first, { ...front, photos: [...photos, ...photos] })).code,
    ).toBe(409);
    mock.pose.mockResolvedValueOnce(undefined);
    expect((await call(first, { ...front, usePersonal: true })).body.code).toBe(
      "model_not_ready",
    );
    expect(mock.photo).not.toHaveBeenCalled();
    mock.photo.mockResolvedValue(photos[0]);
    expect((await call(first, front)).body).toEqual({ front: photos[0] });
    expect((await call(first, front)).body).toEqual({ front: photos[0] });
    expect(mock.photo).toHaveBeenCalledOnce();
    expect(
      (await call(lookup, undefined, { requestId, mode: "guest" })).body,
    ).toEqual({
      state: "succeeded",
      frontState: "succeeded",
      result: { ...created.body, front: photos[0] },
    });
    const other = randomUUID();
    const second = (await call(bootstrap, undefined, { guest: "1" })).body
      .nativeProof;
    await insert(other, { native_proof: second });
    mock.getUser.mockResolvedValue({ data: { user: { ...user, id: other } } });
    expect(
      (await call(lookup, undefined, { requestId, mode: "guest" })).body,
    ).toEqual({ state: "missing" });
    vi.stubEnv("NATIVE_FIRST_DRAFT_DAILY_CAP", "1");
    expect((await call(first, item)).body).toEqual({
      code: "trial_unavailable",
    });
    expect(mock.create).toHaveBeenCalledOnce();
    vi.stubEnv("NATIVE_FIRST_DRAFT_DAILY_CAP", "50");
    await db.exec(
      "insert into system_settings values('emergency_brake','true')",
    );
    expect((await call(first, item)).body.code).toBe("trial_unavailable");
    await db.exec(
      "delete from system_settings; update daily_stats set estimated_cost=99.99",
    );
    expect((await call(first, item)).body.code).toBe("trial_unavailable");
    await db.exec("update daily_stats set estimated_cost=0.40");
    mock.create.mockRejectedValueOnce(Error("provider offline"));
    expect((await call(first, item)).body).toEqual({
      code: "generation_failed",
    });
    expect(
      (await call(lookup, undefined, { requestId, mode: "guest" })).body.state,
    ).toBe("failed");
    await db.exec(
      "insert into native_trial_attempts(receipt,network_key) select gen_random_uuid(),(select network_key from native_trial_attempts limit 1) from generate_series(1,3)",
    );
    expect((await call(first, item)).body.code).toBe("trial_unavailable");
    expect(mock.create).toHaveBeenCalledTimes(2);
    await db.exec(
      "update native_trial_attempts set started=now()-interval '25 hours'",
    );
    await db.exec(
      "update native_guest_drafts set started=now()-interval '25 hours'; select cleanup_native_generation()",
    );
    mock.getUser.mockResolvedValue({ data: { user } });
    expect(
      (await db.query("select * from native_trial_attempts")).rows,
    ).toEqual([]);
    expect(
      (await call(lookup, undefined, { requestId, mode: "guest" })).body,
    ).toEqual({ state: "expired" });
    expect(
      (
        await db.query(
          "select state,front,result,source_hash from native_guest_drafts",
        )
      ).rows,
    ).toEqual([
      { state: "succeeded", front: null, result: null, source_hash: null },
    ]);
    const signals = [
      { name: "draft_visible", elapsedMs: 2500 },
      { name: "draft_visible", elapsedMs: 12000 },
      { name: "photos_selected", count: 3 },
    ];
    const hit = async (rows: object[], key = "d".repeat(64)) =>
      (
        await db.query(
          "SELECT record_native_events((now() AT TIME ZONE 'UTC')::date,'ios',$1,$2) accepted",
          [key, JSON.stringify(rows)],
        )
      ).rows[0];
    await db.exec("set role service_role");
    expect(await hit(signals)).toEqual({ accepted: true });
    expect(await hit(signals)).toEqual({ accepted: true });
    expect(await hit(signals, "2".repeat(64))).toEqual({ accepted: true });
    expect(
      (
        await db.query(
          "select name,events,actors,item_total,timed,elapsed_ms,within_10s,within_30s from native_event_daily order by name",
        )
      ).rows,
    ).toEqual([
      {
        name: "draft_visible",
        events: 6,
        actors: 2,
        item_total: 0,
        timed: 6,
        elapsed_ms: 43500,
        within_10s: 3,
        within_30s: 6,
      },
      {
        name: "photos_selected",
        events: 3,
        actors: 2,
        item_total: 9,
        timed: 0,
        elapsed_ms: 0,
        within_10s: 0,
        within_30s: 0,
      },
    ]);
    await expect(db.query("select * from native_event_quota")).rejects.toThrow(
      /permission denied/,
    );
    await db.exec("reset role; update native_event_quota set used=400");
    expect(await hit(signals)).toEqual({ accepted: false });
    await db.exec(
      "update native_event_quota set day=day-1; select cleanup_native_generation()",
    );
    expect((await db.query("select * from native_event_quota")).rows).toEqual(
      [],
    );
    await db.exec("set role authenticated");
    await expect(hit(signals)).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from native_event_daily")).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      db.query("select native_guest_step($1,$2,'read')", [id, requestId]),
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from native_guest_drafts")).rejects.toThrow(
      /permission denied/,
    );
  } finally {
    await db.close();
  }
}, 30000);
