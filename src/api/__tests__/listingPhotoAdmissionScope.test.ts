import { beforeEach, afterEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), jobs: new Map<string, string>() }));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: { getUser: async (id: string) => ({ data: { user: { id } } }) },
    rpc: m.rpc,
    from: (table: string) => {
      const result = async () => ({
        data:
          table === "profiles"
            ? {
                id: "owner",
                subscription_status: "active",
                subscription_plan: "pro",
              }
            : { value: "false" },
        error: null,
      });
      return {
        select: () => ({ eq: () => ({ single: result, maybeSingle: result }) }),
      };
    },
  },
}));
vi.mock("../../../utils/duplicateIpAutoPause", () => ({
  detectAndPauseDuplicateIpAccount: async () => ({ paused: false }),
}));
vi.mock("../../../utils/apiLogger", () => ({
  ApiLogger: { extractRequestMetadata: () => ({}) },
}));
import handler from "../../../api/listing-model-photos";
import {
  startListingPhotos,
  admitPhotoOnly,
} from "../../../utils/listingPhotoJobs";

const one = ["data:image/jpeg;base64,YQ=="];
const four = ["Yg==", "Yw==", "ZA==", "ZQ=="].map(
  (x) => `data:image/jpeg;base64,${x}`,
);
async function photoOnly(
  sources: string[],
  sourceKey?: string,
  owner = "owner",
) {
  const res: any = {
    statusCode: 200,
    setHeader() {},
    status(n: number) {
      this.statusCode = n;
      return this;
    },
    json(body: any) {
      this.body = body;
      return this;
    },
  };
  await handler(
    {
      method: "POST",
      headers: { authorization: `Bearer ${owner}` },
      body: { action: "create", sources, sourceKey },
    } as any,
    res,
  );
  expect(res.statusCode).toBe(200);
  return res.body;
}
const linked = (sources: string[], key?: string, owner = "owner") =>
  startListingPhotos(owner, "committed-generation", sources, key);

beforeEach(() => {
  vi.stubEnv("LISTING_MODEL_PHOTOS_ENABLED", "true");
  vi.stubEnv("USER_MODELS_ENABLED", "true");
  vi.stubEnv("VERCEL_APP_SUPABASE_URL", "https://fixture.supabase.co");
  m.jobs.clear();
  m.rpc.mockReset();
  // Isolate the existing atomic owner/fingerprint lookup. Ready jobs ensure
  // the real admission paths never invoke a paid provider or start a worker.
  m.rpc.mockImplementation(async (_name, args) => {
    expect(["create", "admit"]).toContain(args.p_action);
    const key = `${args.p_user_id}:${args.p_input.fingerprint}`;
    if (!m.jobs.has(key)) m.jobs.set(key, `job-${m.jobs.size + 1}`);
    return { data: { id: m.jobs.get(key), state: "ready" }, error: null };
  });
});
afterEach(() => vi.unstubAllEnvs());

for (const [name, admit] of [
  ["text-linked", linked],
  ["photos-only endpoint", photoOnly],
] as const) {
  it(`${name}: distinct one/four-photo batch items cannot share an empty client key`, async () => {
    const first = await admit(one, "[]");
    const second = await admit(four, "[]");
    expect(second?.jobId).not.toBe(first?.jobId);
    expect((await admit(one, "[]"))?.jobId).toBe(first?.jobId);
    expect((await admit(one, "[]", "other"))?.jobId).not.toBe(first?.jobId);
  });

  it.each([undefined, "", "{", "null", "{}", '[""]', "[1]", "x".repeat(8193)])(
    `${name}: unusable key %j falls back to submitted photos`,
    async (key) => {
      const first = await admit(one, key);
      expect((await admit(four, key))?.jobId).not.toBe(first?.jobId);
      expect((await admit(one))?.jobId).toBe(first?.jobId);
    },
  );

  it(`${name}: valid client revisions keep existing reuse across payload representations`, async () => {
    const first = await admit(
      one,
      '["https://images1.vinted.net/item/original.jpg"]',
    );
    const resized = ["data:image/jpeg;base64,YQYQ=="];
    expect(
      (await admit(resized, '["https://images1.vinted.net/item/original.jpg"]'))
        ?.jobId,
    ).toBe(first?.jobId);
    expect(
      (await admit(one, '["https://images1.vinted.net/item/other.jpg"]'))
        ?.jobId,
    ).not.toBe(first?.jobId);
  });

  it(`${name}: fallback reuses signed source identity when only access tokens rotate`, async () => {
    const url =
      "https://fixture.supabase.co/storage/v1/object/sign/phone-uploads/item/photo.jpg";
    const first = await admit([`${url}?token=first`], "[]");
    expect((await admit([`${url}?token=rotated`], "[]"))?.jobId).toBe(
      first?.jobId,
    );
    expect(
      (await admit([url.replace("photo.jpg", "different.jpg")], "[]"))?.jobId,
    ).not.toBe(first?.jobId);
  });
}

it("passes the original pair fingerprint and no Back admission for old clients", async () => {
  const before = await startListingPhotos(
    "owner",
    "old-generation",
    one,
    "[]",
    "legacy-pair",
  );
  const input = m.rpc.mock.calls[0][1].p_input;
  expect(input).toMatchObject({
    legacyPair: true,
    generationId: "old-generation",
    sources: one,
  });
  expect(input).not.toHaveProperty("includeBack");
  expect(input.limits).toBeUndefined();
  expect((await linked(one, "[]"))?.jobId).toBe(before?.jobId);
  expect(m.rpc.mock.calls[1][1].p_input.legacyPair).toBeUndefined();
});

it("preserves native safety on a worker claim without changing web or extension admission keys", async () => {
  const key = '["item"]';
  const web = await linked(one, key);
  const app = await startListingPhotos(
    "owner",
    "generation",
    one,
    key,
    undefined,
    undefined,
    true,
  );
  const photo = await admitPhotoOnly("owner", one, key, undefined, false, true);
  expect(app?.jobId).not.toBe(web?.jobId);
  expect(photo.jobId).toBe(app?.jobId);
  expect(m.rpc.mock.calls.at(-1)?.[1].p_input.fingerprint).toMatch(
    /^native-v1:/,
  );
});

it("bundles a single front, and requests one additional reservation only for explicit backs", async () => {
  const limits = {
    pricingLimitsMode: "current" as const,
    effectiveTier: "starter" as const,
    monthlyLimit: 25,
    dailyLimit: null,
    burstLimit: 20,
    freeLifetimeLimit: 1,
    hasUnlimitedDaily: true,
  };
  const front = await linked(four, "[]");
  expect(m.rpc.mock.calls[0][1].p_input.includeBack).toBe(false);
  const attempt = () =>
    startListingPhotos("owner", "text-reservation", four, "[]", { limits });
  const first = await attempt();
  expect(first?.jobId).not.toBe(front?.jobId);
  expect(m.rpc.mock.calls[1][1]).toMatchObject({
    p_action: "create",
    p_input: { generationId: "text-reservation", includeBack: true, limits },
  });
  expect((await attempt())?.jobId).toBe(first?.jobId);
  expect(m.jobs.size).toBe(2);
});
