import { APIConnectionTimeoutError, APIError } from "openai/core/error";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import handler from "../../../api/first-draft";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  user: vi.fn(),
  create: vi.fn(),
  front: vi.fn(),
  pose: vi.fn(),
  usage: vi.fn(),
  eq: vi.fn(),
  gt: vi.fn(),
  review: vi.fn(),
  failedReview: vi.fn(),
  waitUntil: vi.fn(),
}));
vi.mock("@vercel/functions", () => ({ waitUntil: mocks.waitUntil }));
vi.mock("../../../utils/guestDraftReview", () => ({
  recordGuestDraftReview: mocks.review,
  recordFailedGuestDraftReview: mocks.failedReview,
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    rpc: mocks.rpc,
    from: (table: string) => {
      expect(table).toBe("free_trial_ip_usage");
      return {
        select: () => ({
          eq: mocks.eq,
          gt: mocks.gt,
          maybeSingle: mocks.usage,
        }),
      };
    },
  },
}));
vi.mock("../../../utils/guestListingPhoto", () => ({
  guestListingPhoto: mocks.front,
}));
vi.mock("../../../utils/guestModels", () => ({ guestPose: mocks.pose }));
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
async function request(
  payload: unknown = body,
  headers: Record<string, string> = {},
  onWrite?: (chunk: string) => void,
) {
  const response = {
    code: 200,
    body: null as unknown,
    setHeader() {},
    chunks: "",
    write(chunk: string) {
      this.chunks += chunk;
      onWrite?.(chunk);
    },
    end(chunk: string) {
      this.body = JSON.parse(
        this.chunks.endsWith("\n") ? chunk : this.chunks + chunk,
      );
      return this;
    },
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
        origin: "https://autolister.app",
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
  vi.stubEnv("FIRST_DRAFT_DAILY_CAP", "20");
  vi.stubEnv("FREE_TRIAL_IP_QUOTA_ENABLED", "true");
  vi.stubEnv("FREE_TRIAL_IP_HASH_KEY", "x".repeat(32));
  vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "fixture");
  mocks.rpc.mockResolvedValue({ data: true });
  mocks.eq.mockReturnThis();
  mocks.gt.mockReturnThis();
  mocks.front.mockResolvedValue(undefined);
  mocks.create.mockResolvedValue({
    choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(draft) } },
    ],
  });
});
afterEach(async () => {
  await Promise.all(mocks.waitUntil.mock.calls.map(([work]) => work));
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
  vi.stubEnv("FIRST_DRAFT_DAILY_CAP", "");
  expect((await request()).code).toBe(404);
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});
it("keeps the public trial reference separate from the claim receipt and seller content", async () => {
  const trial = randomUUID();
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    const result = await request(body, { "x-autolister-trial": trial });
    expect(result.code).toBe(200);
    expect(log).toHaveBeenCalledWith("GUEST_TRIAL", {
      source: "web",
      trial,
      outcome: "complete",
      reserveMs: expect.any(Number),
      textMs: expect.any(Number),
      photoMs: undefined,
      totalMs: expect.any(Number),
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain(
      (result.body as { receipt: string }).receipt,
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain(body.photos[0]);
    await mocks.waitUntil.mock.calls[0][0];
    expect(mocks.review).toHaveBeenCalledWith({
      ...draft,
      source: "web",
      trialId: trial,
      reviewId: expect.any(String),
      committedAt: expect.any(Number),
      photos: body.photos,
      front: undefined,
      modelPhotoRequested: false,
      titleLanguage: "en",
      descriptionLanguage: "en",
    });
    expect(JSON.stringify(mocks.review.mock.calls)).not.toContain(
      (result.body as { receipt: string }).receipt,
    );
  } finally {
    log.mockRestore();
  }
});
it("records the provider error on the trial without logging the payload or changing the fallback", async () => {
  const trial = randomUUID();
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    mocks.create.mockRejectedValueOnce(
      new APIError(
        400,
        {
          type: "invalid_request_error",
          code: "invalid_image",
          message: "private " + body.photos[0],
        },
        undefined,
        new Headers({ "x-request-id": "req_abcdef123456" }),
      ),
    );
    const result = await request(body, { "x-autolister-trial": trial });
    expect(result.code).toBe(503);
    expect(result.body).toEqual({ signIn: true });
    expect(log).toHaveBeenCalledWith(
      "GUEST_TRIAL",
      expect.objectContaining({
        trial,
        source: "web",
        outcome: "unavailable",
        failureRecorded: true,
        failure: {
          stage: "text",
          reason: "provider_error",
          status: 400,
          code: "invalid_image",
          type: "invalid_request_error",
          requestId: "req_abcdef123456",
        },
      }),
    );
    const logged = JSON.stringify(log.mock.calls);
    for (const secret of [
      "private",
      body.photos[0],
      mocks.rpc.mock.calls[0][1].p_receipt,
      mocks.rpc.mock.calls[0][1].p_ip,
    ])
      expect(logged).not.toContain(secret);
    expect(mocks.rpc.mock.calls.map((c) => c[1].p_action)).toEqual([
      "reserve",
      "fail",
    ]);
  } finally {
    log.mockRestore();
  }
});

it("queues the exact failed request images for private review after the response", async () => {
  const trialId = randomUUID();
  mocks.create.mockResolvedValueOnce({
    _request_id: "req_blank",
    choices: [
      {
        finish_reason: "stop",
        message: { content: '{"title":"","description":""}' },
      },
    ],
  });
  const result = await request(body, { "x-autolister-trial": trialId });

  expect(result.code).toBe(503);
  expect(result.body).toEqual({ signIn: true });
  expect(mocks.waitUntil).toHaveBeenCalledTimes(1);
  await mocks.waitUntil.mock.calls[0][0];
  const [{ photos, ...evidence }] = mocks.failedReview.mock.calls[0];
  expect(
    photos.map((photo: string) => "data:image/jpeg;base64," + photo),
  ).toEqual(
    mocks.create.mock.calls[0][0].messages[1].content.map(
      (image: { image_url: { url: string } }) => image.image_url.url,
    ),
  );
  expect(evidence).toMatchObject({
    trialId,
    source: "web",
    startedAt: expect.any(Number),
    failure: { stage: "text", reason: "empty_listing", requestId: "req_blank" },
  });
  expect(JSON.stringify(evidence)).not.toContain(
    mocks.rpc.mock.calls[0][1].p_receipt,
  );
  expect(mocks.review).not.toHaveBeenCalled();
});

it.each([
  ["refusal", "stop", { refusal: "private" }],
  ["length", "length", { content: "private" }],
  ["content_filter", "content_filter", {}],
  ["invalid_json", "stop", { content: "private" }],
  [
    "empty_listing",
    "stop",
    { content: JSON.stringify({ title: "", description: "" }) },
  ],
  [
    "invalid_listing",
    "stop",
    { content: JSON.stringify({ title: "private", description: "" }) },
  ],
] as const)(
  "distinguishes %s without retaining model text",
  async (reason, finish_reason, message) => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      mocks.create.mockResolvedValueOnce({
        _request_id: "req_0123456789",
        choices: [{ finish_reason, message }],
      });
      expect((await request()).code).toBe(503);
      expect(log).toHaveBeenCalledWith(
        "GUEST_TRIAL",
        expect.objectContaining({
          failure: expect.objectContaining({
            stage: "text",
            reason,
            ...(reason === "invalid_listing" && {
              field: "description",
              code: "too_small",
            }),
            requestId: "req_0123456789",
          }),
        }),
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain("private");
    } finally {
      log.mockRestore();
    }
  },
);

it("keeps the original cause if marking the trial failed also fails", async () => {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    mocks.rpc
      .mockResolvedValueOnce({ data: true })
      .mockRejectedValueOnce(new Error("private"));
    mocks.create.mockResolvedValueOnce({ choices: [] });
    expect((await request()).code).toBe(503);
    expect(log).toHaveBeenLastCalledWith(
      "GUEST_TRIAL",
      expect.objectContaining({
        failure: expect.objectContaining({
          stage: "text",
          reason: "missing_choice",
        }),
        failureRecorded: false,
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  } finally {
    log.mockRestore();
  }
});

it("keeps timeout and database failures distinct, including streamed extension requests", async () => {
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    mocks.create.mockRejectedValueOnce(new APIConnectionTimeoutError());
    const response = await request(body, {
      origin: "chrome-extension://mommklhpammnlojjobejddmidmdcalcl",
    });
    expect(response.body).toEqual({ signIn: true, status: 503 });
    expect(log).toHaveBeenLastCalledWith(
      "GUEST_TRIAL",
      expect.objectContaining({
        source: "extension",
        failure: { stage: "text", reason: "timeout" },
      }),
    );
    const error = { code: "57014", message: "private" };
    mocks.rpc.mockResolvedValueOnce({ error });
    expect((await request()).code).toBe(503);
    expect(log).toHaveBeenLastCalledWith(
      "GUEST_TRIAL",
      expect.objectContaining({
        failure: { stage: "reserve", reason: "database_error", code: "57014" },
      }),
    );
    mocks.rpc
      .mockResolvedValueOnce({ data: true })
      .mockResolvedValueOnce({ data: false });
    expect((await request()).code).toBe(503);
    expect(log).toHaveBeenLastCalledWith(
      "GUEST_TRIAL",
      expect.objectContaining({
        failure: { stage: "complete", reason: "commit_rejected" },
      }),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  } finally {
    log.mockRestore();
  }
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
  expect(mocks.front).not.toHaveBeenCalled();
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
  expect(output.chunks).toBe(" ");
  expect(output.body).toMatchObject(draft);
  const { trackingId, receipt } = output.body as {
    trackingId: string;
    receipt: string;
  };
  expect(trackingId).toBeTruthy();
  expect(trackingId).not.toBe(receipt);
  await mocks.waitUntil.mock.calls[0][0];
  expect(mocks.review).toHaveBeenCalledWith(
    expect.objectContaining({ trialId: trackingId, source: "extension" }),
  );
  expect(mocks.front).not.toHaveBeenCalled();
  expect(mocks.create.mock.calls[0][0].messages[0].content).toMatch(
    /title in Français.*description in English.*very short.*bulleted.*No hashtags.*No emojis/,
  );
  mocks.create.mockResolvedValueOnce({ choices: [] });
  expect(
    (await request({ ...body, preferences }, { origin })).body,
  ).toMatchObject({ status: 503 });
});

it("commits once and sends usable web text before attempting the optional photo", async () => {
  const headers = { accept: "application/x-ndjson" };
  const withPhoto = { ...body, includeFront: true };
  const order: string[] = [];
  mocks.front.mockImplementationOnce(async () => {
    order.push("photo");
    return body.photos[0];
  });
  const result = await request(withPhoto, headers, () =>
    order.push(mocks.rpc.mock.calls.at(-1)?.[1].p_action),
  );
  expect(order).toEqual(["complete", "photo"]);
  expect(JSON.parse(result.chunks)).toEqual({
    ...draft,
    receipt: expect.any(String),
  });
  expect(result.body).toEqual({ front: body.photos[0] });
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
  mocks.front.mockRejectedValueOnce(Error());
  const fallback = await request(withPhoto, headers);
  expect(JSON.parse(fallback.chunks)).toMatchObject(draft);
  expect(fallback.body).toEqual({});
  mocks.rpc
    .mockResolvedValueOnce({ data: true })
    .mockResolvedValueOnce({ data: false });
  expect((await request(withPhoto, headers)).chunks).toBe("");
  expect(mocks.front).toHaveBeenCalledTimes(2);
  expect(mocks.waitUntil).toHaveBeenCalledTimes(3);
  await Promise.all(mocks.waitUntil.mock.calls.map(([work]) => work));
  expect(mocks.review).toHaveBeenCalledTimes(2);
  expect(mocks.failedReview).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      photos: body.photos,
      failure: { stage: "complete", reason: "commit_rejected" },
    }),
  );
});

it("uses the chosen guest model and never substitutes the example if it expires", async () => {
  const headers = { "x-autolister-model": "a".repeat(64) };
  mocks.pose.mockResolvedValueOnce("personal");
  mocks.front.mockResolvedValue(body.photos[0]);
  await request(body, headers);
  expect(mocks.pose).not.toHaveBeenCalled();
  await request({ ...body, includeFront: true }, headers);
  expect(mocks.front).toHaveBeenCalledWith(
    expect.any(String),
    body.photos,
    "personal",
  );
  const result = await request({ ...body, includeFront: true }, headers);
  expect(result.body).toMatchObject(draft);
  expect(mocks.front).toHaveBeenCalledTimes(1);
});
it("keeps guest model photos off on web and extension until explicitly requested", async () => {
  const origin = "chrome-extension://mommklhpammnlojjobejddmidmdcalcl";
  const preferences = {
    titleLanguage: "en",
    useEmojis: true,
    useHashtags: true,
    useBulletPoints: false,
    descriptionLength: "long",
    includeFront: true,
  };
  expect((await request({ ...body, preferences })).code).toBe(400);
  mocks.front.mockResolvedValue(body.photos[0]);
  expect((await request()).body).toEqual({
    ...draft,
    receipt: expect.any(String),
  });
  expect(
    (
      await request(
        { ...body, includeFront: false },
        { accept: "application/x-ndjson" },
      )
    ).body,
  ).not.toHaveProperty("front");
  expect(
    (await request({ ...body, includeFront: true }, { origin })).code,
  ).toBe(400);
  expect(mocks.front).not.toHaveBeenCalled();
  expect((await request({ ...body, includeFront: true })).body).toMatchObject({
    front: body.photos[0],
  });
  const result = await request({ ...body, preferences }, { origin });
  expect(result.body).toMatchObject({ ...draft, front: body.photos[0] });
  expect(mocks.front).toHaveBeenLastCalledWith(
    (result.body as { receipt: string }).receipt,
    body.photos,
  );
  mocks.front.mockRejectedValueOnce(new Error("photo unavailable"));
  const fallback = await request({ ...body, preferences }, { origin });
  expect(fallback.body).toEqual({
    ...draft,
    receipt: expect.any(String),
    trackingId: expect.any(String),
  });
  const headers = { origin, accept: "application/x-ndjson" };
  const split = await request({ ...body, preferences }, headers);
  expect(JSON.parse(split.chunks)).toMatchObject({
    ...draft,
    trackingId: expect.any(String),
  });
  expect(split.body).toEqual({ front: body.photos[0] });
  const plain = await request(
    { ...body, preferences: { ...preferences, includeFront: false } },
    headers,
  );
  expect(plain.chunks).toBe(" ");
  expect(plain.body).toMatchObject(draft);
  expect(plain.body).not.toHaveProperty("front");
});

it("distinguishes confirmed guest usage from transient reservation denials", async () => {
  const origin = "chrome-extension://mommklhpammnlojjobejddmidmdcalcl";
  mocks.rpc.mockResolvedValue({ data: false });
  for (const data of [null, { used: 0 }]) {
    mocks.usage.mockResolvedValueOnce({ data });
    const retry = await request(body, { origin });
    expect(retry.code).toBe(429);
    expect(retry.body).toEqual({ signIn: true });
  }
  mocks.usage.mockResolvedValueOnce({ data: { used: 1 } });
  const spent = await request(body, { origin });
  expect(spent.code).toBe(429);
  expect(spent.body).toEqual({ signIn: true, used: true });
  expect(mocks.eq).toHaveBeenCalledWith(
    "ip_key",
    mocks.rpc.mock.calls[0][1].p_ip,
  );
  expect(mocks.gt).toHaveBeenCalledWith("expires_at", expect.any(String));
  expect(mocks.create).not.toHaveBeenCalled();
});

it("does not generate when over budget and never charges failed drafts", async () => {
  mocks.rpc.mockResolvedValueOnce({ data: false });
  expect((await request()).code).toBe(429);
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.waitUntil).not.toHaveBeenCalled();
  mocks.create.mockResolvedValueOnce({ choices: [] });
  expect((await request()).code).toBe(503);
  expect(mocks.rpc.mock.calls.map((c) => c[1].p_action)).toEqual([
    "reserve",
    "reserve",
    "fail",
  ]);
});
it("returns a receipt after completion and binds the claim to the authenticated owner", async () => {
  const { body: result } = await request();
  const { receipt } = result as { receipt: string };
  expect(result).toEqual({ ...draft, receipt: expect.any(String) });
  expect(mocks.rpc.mock.calls[0][1]).toEqual({
    p_action: "reserve",
    p_cap: 20,
    p_ip: expect.stringMatching(/^[a-f0-9]{64}$/),
    p_receipt: receipt,
  });
  expect(mocks.rpc.mock.calls[1][1]).toEqual({
    p_action: "complete",
    p_receipt: receipt,
  });
  expect((await request({ receipt })).code).toBe(401);
  const id = randomUUID();
  mocks.user.mockResolvedValueOnce({ data: { user: { id } } });
  vi.stubEnv("FIRST_DRAFT_DAILY_CAP", "");
  expect(
    (await request({ receipt }, { authorization: "Bearer fixture" })).body,
  ).toEqual({ claimed: true });
  expect(mocks.rpc.mock.calls[2][1]).toEqual({
    p_action: "claim",
    p_receipt: receipt,
    p_owner: id,
  });
  expect(mocks.create).toHaveBeenCalledTimes(1);
});

it("links feedback only through the verified web receipt handoff", async () => {
  const receipt = randomUUID(),
    id = randomUUID();
  mocks.user.mockResolvedValue({ data: { user: { id } } });
  expect(
    (
      await request(
        { receipt, webFeedback: true },
        { authorization: "Bearer fixture" },
      )
    ).body,
  ).toEqual({ claimed: true });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("claim_feedback_draft", {
    p_receipt: receipt,
    p_owner: id,
  });
});

it("keeps a native receipt retryable until a verified owner gets a definitive claim", async () => {
  const receipt = randomUUID();
  const headers = {
    origin: "chrome-extension://mommklhpammnlojjobejddmidmdcalcl",
    authorization: "Bearer fixture",
  };
  mocks.user.mockResolvedValueOnce({ data: { user: null }, error: {} });
  expect((await request({ receipt }, headers)).code).toBe(401);
  expect(mocks.rpc).not.toHaveBeenCalled();
  const owner = randomUUID();
  mocks.user.mockResolvedValue({ data: { user: { id: owner } } });
  mocks.rpc
    .mockResolvedValueOnce({ data: null })
    .mockResolvedValueOnce({ data: false });
  expect((await request({ receipt }, headers)).code).toBe(503);
  expect((await request({ receipt }, headers)).body).toEqual({
    claimed: false,
  });
  expect(mocks.rpc).toHaveBeenLastCalledWith("first_draft_step", {
    p_action: "claim",
    p_receipt: receipt,
    p_owner: owner,
  });
  expect(mocks.create).not.toHaveBeenCalled();
});

it("serializes the budget and counts only successful work once across guest and account", async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
 CREATE TABLE system_settings(key text,value text);
 CREATE TABLE daily_stats(date text primary key,total_api_calls int,estimated_cost numeric,created_at timestamptz,updated_at timestamptz);
 CREATE FUNCTION listing_photo_daily_cost() RETURNS numeric LANGUAGE sql AS 'SELECT 0';
 CREATE TABLE profiles(id uuid PRIMARY KEY, created_at timestamptz default now(),subscription_status text default 'free',free_lifetime_generations_used int default 0,pack_credits int default 0,paid_access_expires_at timestamptz);
 CREATE TABLE free_trial_ip_usage(ip_key text PRIMARY KEY,used int, expires_at timestamptz NOT NULL DEFAULT (now()+interval '2 years'));`);
    await db.exec(
      readFileSync("migrations/2026-12-21_guest_first_draft.sql", "utf8"),
    );
    const owner = randomUUID(),
      id = randomUUID(),
      ip = "a".repeat(64),
      other = randomUUID();
    const step = async (action: string, receipt = id, key = ip, cap = 3) =>
      (
        await db.query<{ ok: boolean }>(
          "select first_draft_step($1,$2,$3,$4,$5) as ok",
          [action, receipt, key, cap, owner],
        )
      ).rows[0].ok;
    expect(await step("reserve")).toBe(true);
    expect(await step("reserve", other)).toBe(false);
    expect(await step("claim")).toBe(false);
    expect(await step("complete")).toBe(true);
    expect(await step("complete")).toBe(false);
    await db.query("insert into profiles(id) values($1)", [owner]);
    expect(await step("claim")).toBe(true);
    expect(await step("claim")).toBe(false);
    await db.exec(
      "update first_draft_attempts set started=now()-interval '10 minutes'",
    );
    expect(await step("reserve", other)).toBe(false);
    expect(await step("reserve", other, "b".repeat(64))).toBe(true);
    expect(await step("fail", other)).toBe(true);
    expect(await step("complete", other)).toBe(false);
    expect(await step("reserve", randomUUID(), "c".repeat(64), 2)).toBe(false);
    expect(
      (await db.query("select used from free_trial_ip_usage")).rows,
    ).toEqual([{ used: 1 }]);
    expect(
      (
        await db.query(
          "select free_lifetime_generations_used as used from profiles",
        )
      ).rows,
    ).toEqual([{ used: 1 }]);
    await db.exec("set role anon");
    await expect(step("claim")).rejects.toThrow(/permission denied/);
  } finally {
    await db.close();
  }
}, 30000);
