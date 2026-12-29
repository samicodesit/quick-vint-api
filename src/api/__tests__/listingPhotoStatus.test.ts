import { beforeEach, expect, it, vi } from "vitest";
import { stubSafety } from "./nativeSafetyFixture";
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  sign: vi.fn(),
  download: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    rpc: m.rpc,
    storage: {
      from: () => ({ createSignedUrl: m.sign, download: m.download }),
    },
  },
}));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));
import { getListingPhotoJob } from "../../../utils/listingPhotoJobs";
const job = (state = "running") => ({
  kind: "listing",
  state,
  expires_at: new Date(Date.now() + 60000).toISOString(),
  source_expires_at: new Date(Date.now() + 60000).toISOString(),
  retry_count: 0,
  payload: {
    plan: { eligible: true },
    primary: { state: "ready", key: "accepted-front" },
    secondary: {
      state: "rejected",
      candidateKey: "rejected-back",
      key: "unsafe",
    },
  },
});
beforeEach(() => {
  vi.clearAllMocks();
  m.sign.mockImplementation(async (key) => ({
    data: { signedUrl: `https://photos.example/${key}` },
  }));
});
it("blocks an unreviewed older model photo before signing and reports terminal safety failures", async () => {
  vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "fixture");
  try {
    stubSafety(() => "photo1");
    m.download.mockResolvedValue({ data: new Blob(["synthetic"]) });
    m.rpc.mockResolvedValueOnce({ data: job("ready") });
    await expect(
      getListingPhotoJob("owner", "job", true),
    ).rejects.toMatchObject({ code: "unsafe_result" });
    expect(m.sign).not.toHaveBeenCalled();
    m.rpc.mockResolvedValueOnce({
      data: { ...job("skipped"), error_code: "unsafe_result" },
    });
    expect(await getListingPhotoJob("owner", "job", true)).toEqual({
      jobId: "job",
      status: "failed",
      canRetry: false,
      code: "unsafe_result",
    });
    expect(m.sign).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
it.each(["running", "queued", "failed", "ready"])(
  "exposes only validated slots while %s",
  async (state) => {
    m.rpc.mockResolvedValue({ data: job(state) });
    const result = await getListingPhotoJob("owner", "job");
    expect(result).toHaveProperty("photos", [
      {
        id: "job-primary",
        slot: "primary",
        url: "https://photos.example/accepted-front",
      },
    ]);
    expect(m.sign).toHaveBeenCalledTimes(1);
    expect(m.rpc).toHaveBeenCalledWith("listing_photo_mutate", {
      p_user_id: "owner",
      p_action: "get",
      p_input: { id: "job" },
    });
  },
);
it.each([
  ["running", true, false, 2, []],
  ["ready", true, false, 2, ["primary", "secondary"]],
  ["ready", false, true, 1, ["primary"]],
  ["ready", false, false, 1, ["primary"]],
] as const)(
  "publishes the settled batch slots for %s with Back %s and unavailable %s",
  async (state, includeBack, backUnavailable, expectedPhotos, slots) => {
    const row = job(state);
    Object.assign(row.payload, {
      includeBack,
      backUnavailable,
      secondary: { state: "ready", key: "accepted-back" },
    });
    m.rpc.mockResolvedValue({ data: row });
    const result = await getListingPhotoJob("owner", "job");
    expect(result).toMatchObject({
      status: state === "running" ? "generating" : "ready",
      expectedPhotos,
      backUnavailable,
      photos: slots.map((slot) => ({ slot })),
    });
    expect(m.sign).toHaveBeenCalledTimes(slots.length);
  },
);
it.each(["cancelled", "skipped"])(
  "does not expose photos for %s jobs",
  async (state) => {
    m.rpc.mockResolvedValue({ data: job(state) });
    expect(await getListingPhotoJob("owner", "job")).not.toHaveProperty(
      "photos",
    );
    expect(m.sign).not.toHaveBeenCalled();
  },
);
it("does not sign expired jobs or missing ownership", async () => {
  m.rpc
    .mockResolvedValueOnce({ data: { ...job(), expires_at: "2020-01-01" } })
    .mockResolvedValueOnce({ data: null });
  expect(await getListingPhotoJob("owner", "job")).not.toHaveProperty("photos");
  expect(await getListingPhotoJob("other", "job")).toBeNull();
  expect(m.sign).not.toHaveBeenCalled();
});

it.each([
  ["running", false, false],
  ["queued", false, true],
  ["running", true, false],
] as const)(
  "signals saved sources independently of %s status (%s)",
  async (state, saved, needsResume) => {
    const row = job(state);
    Object.assign(row.payload, {
      sourceKeys: ["owner/job/source-0.jpeg"],
      sources: saved ? [] : ["temporary"],
    });
    m.rpc.mockResolvedValue({ data: row });
    expect(await getListingPhotoJob("owner", "job")).toMatchObject({
      sourcesReady: saved,
      needsResume,
      autoRecoverable: false,
    });
  },
);

it.each([
  ["photo_quality_failed", undefined, 0, true],
  ["photo_provider_timeout", "owner/job/0/secondary.jpg", 0, true],
  ["photo_provider_timeout", "other/job/0/secondary.jpg", 0, false],
  ["photo_provider_timeout", undefined, 0, false],
  ["photo_operation_failed", undefined, 0, false],
  ["photo_quality_failed", undefined, 1, false],
] as const)(
  "limits automatic recovery for %s with %s on attempt %i",
  async (errorCode, candidateKey, retry_count, autoRecoverable) => {
    const row = job("failed");
    Object.assign(row, { user_id: "owner", id: "job", retry_count });
    Object.assign(row.payload, {
      sourceKeys: ["owner/job/source-0.jpeg"],
      sources: [],
      secondary: { state: "failed", errorCode, candidateKey },
    });
    m.rpc.mockResolvedValue({ data: row });
    expect(await getListingPhotoJob("owner", "job")).toMatchObject({
      autoRecoverable,
    });
  },
);
