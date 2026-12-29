import { Blob } from "node:buffer";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubSafety } from "./nativeSafetyFixture";

const listMock = vi.fn();
const uploadMock = vi.fn();
const createSignedUrlMock = vi.fn();
const createSignedUrlsMock = vi.fn();
const downloadMock = vi.fn();
const removeMock = vi.fn();
const getUserMock = vi.fn();
const rpcMock = vi.fn();
const profileMock = vi.fn();
const continueWorkMock = vi.fn();
const reviewWork = vi.hoisted(() => [] as Promise<unknown>[]);
const moveMock = vi.fn();
vi.mock("@vercel/functions", () => ({
  waitUntil: (work: Promise<unknown>) => reviewWork.push(work),
}));

vi.mock("../../../utils/incidents/service", () => ({
  continueIncidentWork: continueWorkMock,
}));

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    rpc: rpcMock,
    from: (table: string) => {
      expect(table).toBe("profiles");
      return { select: () => ({ eq: () => ({ maybeSingle: profileMock }) }) };
    },
    storage: {
      from: vi.fn(() => ({
        list: listMock,
        upload: uploadMock,
        update: uploadMock,
        createSignedUrl: createSignedUrlMock,
        createSignedUrls: createSignedUrlsMock,
        download: downloadMock,
        remove: removeMock,
        move: moveMock,
      })),
    },
    auth: {
      getUser: getUserMock,
    },
  },
}));

vi.mock("../../../utils/criticalEndpointAlert", () => ({
  reportCriticalEndpointFailure: vi.fn(),
}));

function createResponse() {
  let resolveFinished: (() => void) | null = null;
  const finished = new Promise<void>((resolve) => {
    resolveFinished = resolve;
  });
  const response = {
    statusCode: 200,
    body: null as any,
    headers: {} as Record<string, unknown>,
    finished,
    setHeader: vi.fn((name: string, value: unknown) => {
      response.headers[name] = value;
      return response;
    }),
    getHeader: vi.fn((name: string) => response.headers[name]),
    end: vi.fn(() => response),
    status: vi.fn((code: number) => {
      response.statusCode = code;
      return response;
    }),
    json: vi.fn((body: any) => {
      response.body = body;
      resolveFinished?.();
      return response;
    }),
  };
  return response;
}

it.each(["GET", "POST"])(
  "denies %s access to retained private photos",
  async (method) => {
    const handler = (await import("../../../api/phone-upload.js"))
      .default as any;
    const res = createResponse();
    await handler(
      {
        method,
        headers: {},
        query: { sessionId: "_review-00000000-0000-4000-8000-000000000001" },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(400);
  },
);

it("rejects a private namespace in the multipart body", async () => {
  const handler = (await import("../../../api/phone-upload.js")).default as any;
  const res = createResponse();
  const req = createMultipartUploadRequest({
    sessionId: "_review-00000000-0000-4000-8000-000000000001",
    uploadOrder: 0,
    filename: "photo.jpg",
  });
  req.query.sessionId = "normal-session";
  await handler(req, res as any);
  await res.finished;
  expect(res.statusCode).toBe(400);
});

it("acknowledges cleanup without waiting for a slow server-side move", async () => {
  const handler = (await import("../../../api/phone-upload.js")).default as any;
  const sessionId = "00000000-0000-4000-8000-000000000001";
  listMock.mockResolvedValue({
    data: [{ name: "000000-upload.jpg", created_at: new Date().toISOString() }],
    error: null,
  });
  let finish!: () => void;
  moveMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ error: null });
      }),
  );
  const res = createResponse();
  await handler(
    {
      method: "POST",
      headers: {},
      query: { action: "cleanup", sessionId },
    } as any,
    res as any,
  );
  expect(res.statusCode).toBe(200);
  expect(res.body.cleanupPending).toBe(true);
  expect(moveMock).toHaveBeenCalled();
  finish();
  await Promise.all(reviewWork.splice(0));
});

it("keeps a native upload session owner-bound and reads only completed JPEGs in order", async () => {
  vi.stubEnv("NATIVE_MOBILE_ENABLED", "true");
  vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "fixture");
  try {
    const handler = (
      await vi.importActual<typeof import("../../../api/mobile/uploads")>(
        "../../../api/mobile/uploads",
      )
    ).default;
    const { readNativeUpload } = await import("../../../api/phone-upload.js");
    const sessionId = "172a7744-518a-45f2-9fd0-450947edabac";
    const uploaderId = "8009d1ad-ea95-45f6-b1e6-afc8427f09c2";
    const request = {
      method: "POST",
      headers: {
        authorization: "Bearer token",
        "x-autolister-client": "android",
      },
      query: {
        sessionId,
        uploaderId,
        action: "open",
        v: "2",
        expectedCount: "2",
        prepare: "1",
        mode: "single",
      },
    };
    const res = createResponse();
    getUserMock.mockResolvedValue({ data: { user: { id: "owner" } } });
    uploadMock.mockResolvedValue({ data: {}, error: null });
    await handler(request as never, res as never);
    expect(res.statusCode).toBe(201);
    const marker = JSON.parse(
      uploadMock.mock.calls
        .find(([key]) => key === sessionId + "/_session.json")![1]
        .toString(),
    );
    expect(marker).toMatchObject({
      ownerId: "owner",
      client: "mobile_web",
      expectedCount: 2,
    });
    const files = [0, 1].map((n) =>
      Buffer.from([255, 216, 255, 1, 2, 3, n, 255, 217]),
    );
    downloadMock.mockImplementation(async (path: string) => ({
      data: path.endsWith("_session.json")
        ? new Blob([JSON.stringify(marker)])
        : new Blob([files[path.endsWith("000000-upload.jpg") ? 0 : 1]], {
            type: "image/jpeg",
          }),
    }));
    expect(await readNativeUpload(sessionId, "token")).toBeUndefined();
    const makeUpload = () => {
      const req = createMultipartUploadRequest({
        sessionId,
        uploadOrder: 0,
        filename: "photo.jpg",
        body: files[0].toString("latin1"),
      });
      req.headers = { ...req.headers, ...request.headers };
      req.query = { sessionId, v: "2", expectedCount: "2" };
      return req;
    };
    const blocked = createResponse();
    stubSafety(() => "photo1");
    const prior = uploadMock.mock.calls.length;
    await handler(makeUpload(), blocked as never);
    await blocked.finished;
    expect(blocked.statusCode).toBe(422);
    expect(blocked.body).toEqual({ code: "unsafe_photo" });
    expect(uploadMock).toHaveBeenCalledTimes(prior);
    const denied = createResponse();
    const web = (
      await vi.importActual<typeof import("../../../api/phone-upload")>(
        "../../../api/phone-upload",
      )
    ).default;
    await web(makeUpload(), denied as never);
    await denied.finished;
    expect(denied.statusCode).toBe(403);
    expect(uploadMock).toHaveBeenCalledTimes(prior);
    // A staged file can be used just for writing. Any model request must
    // independently recheck the original bytes at admission.
    stubSafety((body) =>
      body.instructions.includes("text listing only") ? undefined : "photo1",
    );
    const allowed = createResponse();
    await handler(makeUpload(), allowed as never);
    await allowed.finished;
    expect(allowed.statusCode).toBe(200);
    expect(uploadMock.mock.calls.at(-1)?.[1]).toEqual(files[0]);
    marker.status = "complete";
    getUserMock.mockResolvedValueOnce({ data: { user: { id: "other" } } });
    expect(await readNativeUpload(sessionId, "token")).toBeUndefined();
    expect(await readNativeUpload(sessionId, "token")).toEqual(
      files.map((b) => b.toString("base64")),
    );
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
function createMultipartUploadRequest({
  sessionId,
  uploadOrder,
  filename,
  contentType = "image/jpeg",
  body = "photo-bytes",
}: {
  sessionId: string;
  uploadOrder: number;
  filename: string;
  contentType?: string;
  body?: string;
}) {
  const boundary = "----autolister-test-boundary";
  const payload = Buffer.from(
    [
      `--${boundary}`,
      'Content-Disposition: form-data; name="sessionId"',
      "",
      sessionId,
      `--${boundary}`,
      'Content-Disposition: form-data; name="uploadOrder"',
      "",
      String(uploadOrder),
      `--${boundary}`,
      `Content-Disposition: form-data; name="file"; filename="${filename}"`,
      `Content-Type: ${contentType}`,
      "",
      body,
      `--${boundary}--`,
      "",
    ].join("\r\n"),
    "latin1",
  );
  const req = Readable.from(payload) as any;
  req.method = "POST";
  req.headers = {
    "content-type": `multipart/form-data; boundary=${boundary}`,
    "content-length": String(payload.length),
  };
  req.query = { sessionId };
  return req;
}

function createMultipartMultiUploadRequest({
  sessionId,
  uploadOrder,
  filenames,
  contentType = "image/jpeg",
}: {
  sessionId: string;
  uploadOrder: number;
  filenames: string[];
  contentType?: string;
}) {
  const boundary = "----autolister-test-boundary";
  const parts = [
    `--${boundary}`,
    'Content-Disposition: form-data; name="sessionId"',
    "",
    sessionId,
    `--${boundary}`,
    'Content-Disposition: form-data; name="uploadOrder"',
    "",
    String(uploadOrder),
  ];
  filenames.forEach((filename, index) => {
    parts.push(
      `--${boundary}`,
      `Content-Disposition: form-data; name="file"; filename="${filename}"`,
      `Content-Type: ${contentType}`,
      "",
      `photo-bytes-${index + 1}`,
    );
  });
  parts.push(`--${boundary}--`, "");

  const payload = Buffer.from(parts.join("\r\n"));
  const req = Readable.from(payload) as any;
  req.method = "POST";
  req.headers = {
    "content-type": `multipart/form-data; boundary=${boundary}`,
    "content-length": String(payload.length),
  };
  req.query = { sessionId };
  return req;
}

function mockV2Session(
  overrides: Partial<{
    ownerId: string;
    client: "mobile_web";
    status: "open" | "uploading" | "complete" | "cancelled" | "expired";
    expectedCount: number | null;
    expiresAt: string;
  }> = {},
) {
  downloadMock.mockResolvedValue({
    data: new Blob([
      JSON.stringify({
        v: 2,
        ownerId: overrides.ownerId || "user-1",
        ...(overrides.client ? { client: overrides.client } : {}),
        mode: "batch",
        source: "phone",
        status: "open",
        expectedCount: null,
        createdAt: "2026-08-02T10:00:00.000Z",
        lastActivityAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        ...overrides,
      }),
    ]),
    error: null,
  });
}

describe("guest QR and paid batch access", () => {
  const sessionId = "550e8400-e29b-41d4-a716-446655440099";
  const uploaderId = "550e8400-e29b-41d4-a716-446655440100";
  const headers = {
    origin: "chrome-extension://mommklhpammnlojjobejddmidmdcalcl",
    "content-type": "application/json",
    "x-vercel-forwarded-for": "192.0.2.10",
  };
  const query = { sessionId, v: "2", action: "guest-open", mode: "single" };
  const objects = new Map<string, Buffer>();
  const send = async (overrides: Record<string, unknown> = {}) => {
    const handler = (await import("../../../api/phone-upload.js"))
      .default as any;
    const res = createResponse();
    await handler(
      { method: "POST", headers, query, body: {}, ...overrides } as never,
      res as never,
    );
    return res;
  };
  const photo = async (
    uploadOrder: number,
    expectedCount: string,
    version = "2",
  ) => {
    const handler = (await import("../../../api/phone-upload.js"))
      .default as any;
    const req = createMultipartUploadRequest({
      sessionId,
      uploadOrder,
      filename: "photo.jpg",
    });
    req.query = { sessionId, v: version, expectedCount };
    const res = createResponse();
    await handler(req, res as never);
    await res.finished;
    return res;
  };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MOBILE_WEB_APP_ENABLED", "true");
    vi.stubEnv("FIRST_DRAFT_DAILY_CAP", "20");
    vi.stubEnv("VERCEL_APP_OPENAI_API_KEY", "fixture");
    vi.stubEnv("FREE_TRIAL_IP_QUOTA_ENABLED", "true");
    vi.stubEnv("FREE_TRIAL_IP_HASH_KEY", "x".repeat(32));
    objects.clear();
    rpcMock.mockResolvedValue({ data: "reserved" });
    listMock.mockImplementation(async () => ({
      data: [...objects.keys()].map((path) => ({
        name: path.split("/").at(-1),
      })),
    }));
    uploadMock.mockImplementation(async (path, bytes) => {
      objects.set(path, bytes);
      return { error: null };
    });
    downloadMock.mockImplementation(async (path) => ({
      data: new Blob([objects.get(path)!]),
    }));
    removeMock.mockImplementation(async (paths) => {
      paths.forEach((path: string) => objects.delete(path));
      return { error: null };
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const mock of [
      listMock,
      uploadMock,
      downloadMock,
      removeMock,
      rpcMock,
      profileMock,
      getUserMock,
    ])
      mock.mockReset();
  });
  it("only opens supported guest modes from the shipped extension when guest generation is configured", async () => {
    expect(
      (
        await send({
          headers: { ...headers, origin: "https://autolister.app" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await send({ headers: { ...headers, "x-vercel-forwarded-for": "" } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await send({ query: { ...query, mode: "unsupported" } })).statusCode,
    ).toBe(400);
    expect(
      (await send({ query: { ...query, sessionId: "example" } })).statusCode,
    ).toBe(400);
    expect((await send({ body: { ownerId: "admin" } })).statusCode).toBe(400);
    expect(
      (await send({ query: { ...query, action: "open" } })).statusCode,
    ).toBe(401);
    vi.stubEnv("FIRST_DRAFT_DAILY_CAP", "");
    expect((await send()).statusCode).toBe(503);
    expect(rpcMock).not.toHaveBeenCalled();
    expect(uploadMock).not.toHaveBeenCalled();
  });
  it("makes ordered guest batch photos available for grouping before desktop confirmation without another allowance", async () => {
    const batch = { ...query, mode: "batch" };
    rpcMock.mockResolvedValueOnce({ data: "used" });
    expect((await send({ query: batch })).body).toEqual({ used: true });
    const open = await send({ query: batch });
    expect(open.statusCode).toBe(201);
    expect(open.body.maxPhotos).toBe(20);
    const key = sessionId + "/_session.json";
    const marker = JSON.parse(objects.get(key)!.toString());
    expect(marker).toMatchObject({ mode: "batch", ownerId: "guest" });
    expect(Date.parse(marker.expiresAt) - Date.parse(marker.createdAt)).toBe(
      900000,
    );
    const base = { sessionId, v: "2" };
    const prepare = { ...base, action: "prepare", uploaderId };
    expect(
      (await send({ query: { ...prepare, expectedCount: "21" } })).statusCode,
    ).toBe(400);
    expect(
      (await send({ query: { ...prepare, expectedCount: "2" } })).statusCode,
    ).toBe(200);
    const poll = () =>
      send({ method: "GET", query: { ...base, readyUrlsFromOrder: "0" } });
    expect((await photo(1, "2")).statusCode).toBe(200);
    expect((await poll()).body.files[0].url).toBeUndefined();
    expect((await photo(0, "2")).statusCode).toBe(200);
    createSignedUrlsMock.mockResolvedValueOnce({
      data: [1, 0].map((order) => ({
        path: sessionId + "/00000" + order + "-upload.jpg",
        signedUrl: "https://fixture.invalid/photo-" + order + ".jpg",
      })),
    });
    const ready = await poll();
    expect(ready.body).toMatchObject({
      complete: false,
      expectedCount: 2,
      files: [
        { order: 0, url: "https://fixture.invalid/photo-0.jpg" },
        { order: 1, url: "https://fixture.invalid/photo-1.jpg" },
      ],
    });
    const confirm = await send({
      query: { ...base, action: "complete", expectedCount: "2" },
      body: { orders: [0, 1], expectedCount: 2 },
    });
    expect(confirm.body.complete).toBe(true);
    const status = await send({
      method: "GET",
      query: { ...base, action: "status" },
    });
    expect(status.body).toMatchObject({
      complete: true,
      expiresAt: open.body.expiresAt,
    });
    expect(rpcMock.mock.calls.map(([name]) => name)).toEqual([
      "reserve_guest_phone_upload",
      "reserve_guest_phone_upload",
    ]);
    expect(getUserMock).not.toHaveBeenCalled();
  });
  it("distinguishes confirmed usage from a temporary cap, replay or outage", async () => {
    for (const [result, code] of [
      ["used", 429],
      ["limited", 429],
      ["duplicate", 409],
      ["unavailable", 503],
      [null, 503],
    ]) {
      rpcMock.mockResolvedValueOnce({ data: result });
      const res = await send();
      expect(res.statusCode).toBe(code);
      expect(res.body.used).toBe(result === "used" ? true : undefined);
    }
    expect(uploadMock).not.toHaveBeenCalled();
  });
  it("uses the v2 phone contract without auth, never extending or charging the guest session", async () => {
    const open = await send();
    expect(open.statusCode).toBe(201);
    expect(open.body).toMatchObject({
      v: 2,
      maxPhotos: 20,
      status: "open",
      sessionId,
    });
    expect(rpcMock).toHaveBeenCalledWith("reserve_guest_phone_upload", {
      p_session_key: expect.stringMatching(/^[a-f0-9]{64}$/),
      p_ip: expect.stringMatching(/^[a-f0-9]{64}$/),
      p_cap: 20,
    });
    const status = await send({
      method: "GET",
      query: { sessionId, v: "2", action: "status" },
    });
    expect(status.body.maxPhotos).toBe(20);
    const prepare = {
      sessionId,
      v: "2",
      action: "prepare",
      uploaderId,
      expectedCount: "1",
    };
    expect((await send({ query: prepare })).statusCode).toBe(200);
    expect((await photo(0, "1")).statusCode).toBe(200);
    expect(
      (
        await send({
          query: { sessionId, v: "2", action: "complete", expectedCount: "1" },
          body: { orders: [0], expectedCount: 1 },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      JSON.parse(objects.get(sessionId + "/_session.json")!.toString())
        .expiresAt,
    ).toBe(open.body.expiresAt);
    expect((await photo(0, "1")).statusCode).toBe(409);
    createSignedUrlsMock.mockResolvedValueOnce({
      data: [
        {
          path: sessionId + "/000000-upload.jpg",
          signedUrl: "https://fixture.invalid/photo.jpg",
        },
      ],
    });
    expect(
      (
        await send({
          method: "GET",
          query: { sessionId, v: "2", includeUrls: "0" },
        })
      ).body.count,
    ).toBe(1);
    expect(createSignedUrlsMock.mock.calls[0][1]).toBeLessThanOrEqual(900);
    expect(
      (await send({ query: { sessionId, v: "2", action: "cleanup" } }))
        .statusCode,
    ).toBe(200);
    expect(objects.size).toBe(0);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(getUserMock).not.toHaveBeenCalled();
  });
  it("rejects excess slots, legacy writes, mismatched counts and expired uploads", async () => {
    await send();
    const prepare = {
      sessionId,
      v: "2",
      action: "prepare",
      uploaderId,
      expectedCount: "21",
    };
    expect((await send({ query: prepare })).statusCode).toBe(400);
    expect(
      (await send({ query: { ...prepare, expectedCount: "20" } })).statusCode,
    ).toBe(200);
    expect((await photo(19, "20")).statusCode).toBe(200);
    expect((await photo(20, "20")).statusCode).toBe(400);
    expect((await photo(20, "21")).statusCode).toBe(400);
    expect((await photo(20, "21", "1")).statusCode).toBe(400);
    expect((await send({ query: { ...prepare, v: "1" } })).statusCode).toBe(
      400,
    );
    expect(
      (await send({ query: { ...prepare, action: "complete" } })).statusCode,
    ).toBe(400);
    const key = sessionId + "/_session.json";
    const marker = JSON.parse(objects.get(key)!.toString());
    marker.expiresAt = new Date(Date.now() - 1000).toISOString();
    objects.set(key, Buffer.from(JSON.stringify(marker)));
    expect((await photo(1, "20")).statusCode).toBe(410);
    expect(objects.size).toBe(0);
  });
  it("allows authenticated previews without waiving account or payment blocks", async () => {
    const preview = {
      query: { ...query, action: "open", mode: "batch" },
      headers: {
        ...headers,
        authorization: "Bearer token",
        "x-autolister-batch-access": "preview-v1",
      },
    };
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1" } } });
    rpcMock.mockReturnValue({
      abortSignal: () => Promise.resolve({ error: null }),
    });
    profileMock
      .mockResolvedValueOnce({ data: { account_status: "paused" } })
      .mockResolvedValueOnce({ data: { subscription_status: "past_due" } })
      .mockResolvedValueOnce({ error: { message: "unavailable" } })
      .mockResolvedValueOnce({
        data: { subscription_status: "free", pack_credits: 0 },
      });
    expect((await send(preview)).body.code).toBe("account_paused");
    expect((await send(preview)).body.code).toBe("payment_required");
    expect((await send(preview)).statusCode).toBe(503);
    expect(uploadMock).not.toHaveBeenCalled();
    expect((await send(preview)).statusCode).toBe(201);
    const marker = JSON.parse(
      objects.get(sessionId + "/_session.json")!.toString(),
    );
    expect(marker).toMatchObject({ mode: "batch", ownerId: "user-1" });
  });
  it("checks paid access only on new authenticated batch opens", async () => {
    const batch = { ...query, action: "open", mode: "batch" };
    const auth = {
      ...headers,
      authorization: "Bearer token",
      "x-autolister-batch-access": "paid-v1",
    };
    getUserMock.mockResolvedValue({ data: { user: { id: "user-1" } } });
    rpcMock.mockReturnValue({
      abortSignal: () => Promise.resolve({ error: null }),
    });
    profileMock.mockResolvedValue({
      data: { subscription_status: "free", pack_credits: 0 },
    });
    expect((await send({ headers: auth, query: batch })).body).toMatchObject({
      code: "paid_batch_required",
      requiresPaidBatch: true,
    });
    profileMock.mockResolvedValueOnce({ data: { account_status: "paused" } });
    expect((await send({ headers: auth, query: batch })).body.code).toBe(
      "account_paused",
    );
    profileMock.mockResolvedValueOnce({
      data: { subscription_status: "past_due" },
    });
    expect((await send({ headers: auth, query: batch })).body.code).toBe(
      "payment_required",
    );
    profileMock.mockResolvedValueOnce({
      data: { subscription_status: "free", pack_credits: 1 },
    });
    expect((await send({ headers: auth, query: batch })).statusCode).toBe(201);
    expect(
      (await send({ headers: auth, query: { ...batch, mode: "single" } }))
        .statusCode,
    ).toBe(201);
    expect(
      (
        await send({
          headers: { authorization: auth.authorization },
          query: batch,
        })
      ).statusCode,
    ).toBe(201);
    expect(profileMock).toHaveBeenCalledTimes(4);
  });
});

describe("phone upload endpoint", () => {
  it("records bounded storage proof after a real multipart upload completes", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    let complete!: () => void;
    uploadMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = () => resolve({ error: null });
        }),
    );
    try {
      const handler = (await import("../../../api/phone-upload.js"))
        .default as any;
      const res = createResponse();
      await handler(
        createMultipartUploadRequest({
          sessionId: "fixture-session",
          uploadOrder: 3,
          filename: "private-shirt.jpg",
          body: "abc",
        }),
        res,
      );
      await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
      expect(
        info.mock.calls.filter((call) => call[0] === "UPLOAD_STORED"),
      ).toHaveLength(0);
      complete();
      await res.finished;
      const proof = info.mock.calls.find(
        (call) => call[0] === "UPLOAD_STORED",
      )?.[1];
      expect(proof).toEqual({
        version: 1,
        transport: "legacy",
        sessionKey:
          "d6440983c454c2e5999fdb66bbe9cf5f89a8f5847d6c9578ef14afd26eee122c",
        storedCount: 1,
        photos: [
          {
            order: 3,
            sizeBytes: 3,
            sha256:
              "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
          },
        ],
      });
      expect(JSON.stringify(proof)).not.toMatch(
        /fixture-session|private-shirt|photo-bytes|path|token/,
      );
      expect(res.statusCode).toBe(200);
      expect(res.body.files[0].order).toBe(3);
    } finally {
      info.mockRestore();
    }
  });

  it("keeps a successful upload successful if the diagnostic sink throws", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {
      throw new Error("isolated diagnostic failure");
    });
    uploadMock.mockResolvedValueOnce({ error: null });
    try {
      const handler = (await import("../../../api/phone-upload.js"))
        .default as any;
      const res = createResponse();
      await handler(
        createMultipartUploadRequest({
          sessionId: "fixture-session",
          uploadOrder: 0,
          filename: "private-shirt.jpg",
        }),
        res,
      );
      await res.finished;
      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
    } finally {
      info.mockRestore();
    }
  });

  it("never records storage success when the storage upload fails", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    uploadMock.mockResolvedValueOnce({
      error: new Error("controlled storage failure"),
    });
    try {
      const handler = (await import("../../../api/phone-upload.js"))
        .default as any;
      const res = createResponse();
      await handler(
        createMultipartUploadRequest({
          sessionId: "fixture-session",
          uploadOrder: 0,
          filename: "private-shirt.jpg",
        }),
        res,
      );
      await res.finished;
      expect(res.statusCode).toBeGreaterThanOrEqual(400);
      expect(
        info.mock.calls.filter((call) => call[0] === "UPLOAD_STORED"),
      ).toHaveLength(0);
    } finally {
      info.mockRestore();
    }
  });

  it("routes URL query parameters without invoking the legacy Vercel query parser", async () => {
    const module = await import("../../../api/phone-upload.js");
    const res = createResponse();
    const legacyQueryParser = vi.fn(() => ({
      action: "unexpected",
      sessionId: "invalid",
    }));
    const req = {
      method: "POST",
      url: "/api/phone-upload?action=upload&v=2&sessionId=invalid",
      headers: { "content-type": "application/json" },
    } as any;
    Object.defineProperty(req, "query", {
      configurable: true,
      get: legacyQueryParser,
      set(value) {
        Object.defineProperty(this, "query", {
          value,
          configurable: true,
          writable: true,
        });
      },
    });

    await (module as any).default(req, res);
    expect(legacyQueryParser).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe("Unknown action");
    expect(req.query).toMatchObject({
      action: "upload",
      v: "2",
      sessionId: "invalid",
    });
  });

  it("preserves duplicate and encoded query values", async () => {
    const module = await import("../../../api/phone-upload.js");
    const res = createResponse();
    const req = {
      method: "DELETE",
      url: "/api/phone-upload?tag=a%2Bb&tag=c+d&empty=",
      headers: {},
      query: {},
    } as any;

    await (module as any).default(req, res);
    expect(res.statusCode).toBe(405);
    expect(req.query).toMatchObject({ tag: ["a+b", "c d"], empty: "" });
  });

  it("repairs missing diagnostic ownership from a stored v2 marker without waiting", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440099";
    const ownerId = "123e4567-e89b-42d3-a456-426614174000";
    downloadMock.mockResolvedValue({
      data: new Blob([
        JSON.stringify({
          v: 2,
          ownerId,
          status: "open",
          mode: "single",
          source: "phone",
          expectedCount: null,
          createdAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        }),
      ]),
      error: null,
    });
    let finish!: (value: any) => void;
    rpcMock.mockReturnValue({
      abortSignal: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const module = await import("../../../api/phone-upload.js");
    const res = createResponse();
    await (module as any).default(
      {
        method: "GET",
        headers: {},
        query: { action: "status", v: "2", sessionId },
      },
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(rpcMock).toHaveBeenCalledWith(
      "incident_register_phone",
      expect.objectContaining({ p_user_id: ownerId }),
    );
    expect(continueWorkMock).toHaveBeenCalledWith(expect.any(Promise));
    finish?.({ data: true, error: null });
    await continueWorkMock.mock.calls.at(-1)?.[0];
  });
  beforeEach(() => {
    vi.clearAllMocks();
    rpcMock.mockReturnValue({
      abortSignal: () => Promise.resolve({ error: null }),
    });
  });

  it("returns an opened phone session before diagnostic owner registration completes", async () => {
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    rpcMock.mockReturnValue({ abortSignal: () => pending });
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    uploadMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    let timeout: ReturnType<typeof setTimeout>;
    try {
      const request = handler(
        {
          method: "POST",
          headers: {
            authorization: "Bearer valid-token",
            "content-type": "application/json",
          },
          query: {
            action: "open",
            v: "2",
            mode: "single",
            sessionId: "550e8400-e29b-41d4-a716-446655440000",
          },
        } as any,
        res as any,
      );
      await Promise.race([
        request,
        new Promise((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Phone session waited for telemetry")),
            100,
          );
        }),
      ]);
      expect(res.statusCode).toBe(201);
      expect(continueWorkMock).toHaveBeenCalledWith(expect.any(Promise));
      expect(rpcMock).toHaveBeenCalledWith(
        "incident_register_phone",
        expect.objectContaining({
          p_user_id: "user-1",
          p_key: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      );
    } finally {
      clearTimeout(timeout!);
      finish({ error: null });
    }
    await continueWorkMock.mock.calls[0]?.[0];
  });

  it("opens an authenticated v2 upload session in the existing storage bucket", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    uploadMock.mockResolvedValue({ error: null });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";

    await handler(
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
        },
        query: {
          action: "open",
          v: "2",
          sessionId,
          mode: "batch",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({
      success: true,
      v: 2,
      status: "open",
      sessionId,
    });
    expect(getUserMock).toHaveBeenCalledWith("valid-token");
    expect(uploadMock).toHaveBeenCalledWith(
      `${sessionId}/_session.json`,
      expect.any(Buffer),
      expect.objectContaining({
        contentType: "application/json",
        upsert: false,
      }),
    );
    const marker = JSON.parse(uploadMock.mock.calls[0][1].toString());
    expect(marker).toMatchObject({
      v: 2,
      ownerId: "user-1",
      mode: "batch",
      source: "phone",
      status: "open",
      expectedCount: null,
    });
    expect(
      new Date(marker.expiresAt).getTime() -
        new Date(marker.createdAt).getTime(),
    ).toBe(60 * 60 * 1000);
  });

  it("atomically claims the web session name and prepares the uploader in one authenticated exchange", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const uploaderId = "0bef9f64-778a-47a1-82fe-fe09a23c8c20";
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    uploadMock.mockResolvedValue({ error: null });
    const handler = (await import("../../../api/phone-upload.js"))
      .default as any;
    const res = createResponse();
    await handler(
      {
        method: "POST",
        headers: {
          authorization: "Bearer test",
          "x-autolister-client": "mobile_web",
        },
        query: {
          v: "2",
          action: "open",
          mode: "single",
          sessionId,
          uploaderId,
          prepare: "1",
          expectedCount: "2",
        },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(201);
    expect(res.body.status).toBe("uploading");
    expect(getUserMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(uploadMock.mock.calls[0][1].toString())).toMatchObject({
      ownerId: "user-1",
      status: "uploading",
      expectedCount: 2,
    });
    expect(
      uploadMock.mock.calls.some(
        ([, body]) => JSON.parse(body.toString()).uploaderId === uploaderId,
      ),
    ).toBe(true);
    expect(uploadMock.mock.calls).toHaveLength(3);
  });

  it("includes ordered signed URLs after validating the exact mobile completion manifest", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    mockV2Session({
      client: "mobile_web",
      status: "uploading",
      expectedCount: 2,
    });
    const names = ["000001-upload.jpg", "000000-upload.jpg"];
    listMock.mockResolvedValue({
      data: names.map((name) => ({ name })),
      error: null,
    });
    uploadMock.mockResolvedValue({ error: null });
    createSignedUrlsMock.mockResolvedValue({
      data: names.map((name) => ({
        path: sessionId + "/" + name,
        signedUrl: "https://signed.test/" + name,
      })),
      error: null,
    });
    const handler = (await import("../../../api/phone-upload.js"))
      .default as any;
    const res = createResponse();
    await handler(
      {
        method: "POST",
        headers: {
          authorization: "Bearer test",
          "content-type": "application/json",
        },
        query: {
          v: "2",
          action: "complete",
          expectedCount: "2",
          includeUrls: "1",
          sessionId,
        },
        body: { orders: [0, 1] },
      } as any,
      res as any,
    );
    expect(res.statusCode).toBe(200);
    expect(res.body.files.map((x: any) => [x.order, x.url])).toEqual([
      [0, "https://signed.test/000000-upload.jpg"],
      [1, "https://signed.test/000001-upload.jpg"],
    ]);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(createSignedUrlsMock).toHaveBeenCalledTimes(1);
    expect(createSignedUrlsMock.mock.calls[0][1]).toBe(3600);
  });

  it("marks mobile web sessions so follow-up operations require the owner", async () => {
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    });
    uploadMock.mockResolvedValue({ error: null });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
          "x-autolister-client": "mobile_web",
        },
        query: {
          action: "open",
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
          mode: "single",
        },
      } as any,
      res as any,
    );

    const marker = JSON.parse(uploadMock.mock.calls[0][1].toString());
    expect(marker).toMatchObject({ ownerId: "user-1", client: "mobile_web" });
  });

  it.each([
    ["status", "GET"],
    ["prepare", "POST"],
    ["complete", "POST"],
    ["cleanup", "POST"],
  ] as const)(
    "rejects unauthenticated mobile web %s requests before touching session data",
    async (action, method) => {
      mockV2Session({ client: "mobile_web" });
      const module = await import("../../../api/phone-upload.js");
      const handler = (module as any).default;
      const res = createResponse();

      await handler(
        {
          method,
          headers: {
            "content-type": "application/json",
            "x-autolister-client": "mobile_web",
          },
          query: {
            action,
            v: "2",
            sessionId: "550e8400-e29b-41d4-a716-446655440000",
            expectedCount: "1",
          },
        } as any,
        res as any,
      );

      expect(res.statusCode).toBe(401);
      expect(uploadMock).not.toHaveBeenCalled();
      expect(removeMock).not.toHaveBeenCalled();
    },
  );

  it("rejects a cross-owner mobile web signed URL request", async () => {
    mockV2Session({ client: "mobile_web" });
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-2" } },
      error: null,
    });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "GET",
        headers: {
          authorization: "Bearer other-user-token",
          "x-autolister-client": "mobile_web",
        },
        query: {
          v: "2",
          includeUrls: "1",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(403);
    expect(createSignedUrlsMock).not.toHaveBeenCalled();
  });

  it.each([
    ["status", "GET"],
    ["prepare", "POST"],
    ["complete", "POST"],
    ["cleanup", "POST"],
  ] as const)(
    "rejects a cross-owner mobile web %s request before changing session data",
    async (action, method) => {
      mockV2Session({ client: "mobile_web" });
      getUserMock.mockResolvedValue({
        data: { user: { id: "user-2" } },
        error: null,
      });

      const module = await import("../../../api/phone-upload.js");
      const handler = (module as any).default;
      const res = createResponse();

      await handler(
        {
          method,
          headers: {
            "content-type": "application/json",
            authorization: "Bearer other-user-token",
            "x-autolister-client": "mobile_web",
          },
          query: {
            action,
            v: "2",
            sessionId: "550e8400-e29b-41d4-a716-446655440000",
            expectedCount: "1",
          },
        } as any,
        res as any,
      );

      expect(res.statusCode).toBe(403);
      expect(listMock).not.toHaveBeenCalled();
      expect(uploadMock).not.toHaveBeenCalled();
      expect(removeMock).not.toHaveBeenCalled();
    },
  );

  it("rejects a cross-owner mobile web multipart upload before consuming the body", async () => {
    mockV2Session({ client: "mobile_web" });
    getUserMock.mockResolvedValue({
      data: { user: { id: "user-2" } },
      error: null,
    });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const req = createMultipartUploadRequest({
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      uploadOrder: 0,
      filename: "photo.jpg",
    });
    req.query.v = "2";
    req.query.expectedCount = "1";
    req.headers.authorization = "Bearer other-user-token";
    req.headers["x-autolister-client"] = "mobile_web";

    await handler(req, res as any);

    expect(res.statusCode).toBe(403);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("rejects unauthenticated v2 session creation without affecting v1", async () => {
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "open",
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
          mode: "single",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(401);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("fixes the v2 expected count on first prepare", async () => {
    mockV2Session();
    uploadMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "prepare",
          v: "2",
          sessionId,
          expectedCount: "3",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      v: 2,
      status: "uploading",
      expectedCount: 3,
    });
    expect(downloadMock).toHaveBeenCalledWith(`${sessionId}/_session.json`);
    const markerWrite = uploadMock.mock.calls.find(
      ([path]) => path === `${sessionId}/_session.json`,
    );
    expect(markerWrite).toBeTruthy();
    expect(JSON.parse(markerWrite![1].toString())).toMatchObject({
      status: "uploading",
      expectedCount: 3,
    });
  });

  it("acquires one uploader lock when a v2 batch is prepared", async () => {
    mockV2Session();
    uploadMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const uploaderId = "11111111-1111-4111-8111-111111111111";

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "prepare",
          v: "2",
          sessionId,
          expectedCount: "3",
          uploaderId,
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(uploadMock).toHaveBeenCalledWith(
      `${sessionId}/_uploader.json`,
      expect.any(Buffer),
      expect.objectContaining({
        contentType: "application/json",
        upsert: false,
      }),
    );
    const lockWrite = uploadMock.mock.calls.find(
      ([path]) => path === `${sessionId}/_uploader.json`,
    );
    expect(JSON.parse(lockWrite![1].toString())).toMatchObject({ uploaderId });
  });

  it("allows the same uploader to retry prepare after acquiring the lock", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const uploaderId = "11111111-1111-4111-8111-111111111111";
    downloadMock.mockImplementation((path: string) =>
      Promise.resolve({
        data: new Blob([
          JSON.stringify(
            path.endsWith("/_uploader.json")
              ? { uploaderId }
              : {
                  v: 2,
                  ownerId: "user-1",
                  mode: "batch",
                  source: "phone",
                  status: "uploading",
                  expectedCount: 3,
                  createdAt: new Date().toISOString(),
                  lastActivityAt: new Date().toISOString(),
                  expiresAt: new Date(
                    Date.now() + 60 * 60 * 1000,
                  ).toISOString(),
                },
          ),
        ]),
        error: null,
      }),
    );
    uploadMock.mockResolvedValueOnce({
      error: Object.assign(new Error("already exists"), {
        status: 409,
        statusCode: "ResourceAlreadyExists",
      }),
    });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "prepare",
          v: "2",
          sessionId,
          expectedCount: "3",
          uploaderId,
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
  });

  it("lets the owning v2 uploader increase the expected count", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const uploaderId = "11111111-1111-4111-8111-111111111111";
    downloadMock.mockImplementation((path: string) =>
      Promise.resolve({
        data: new Blob([
          JSON.stringify(
            path.endsWith("/_uploader.json")
              ? { uploaderId }
              : {
                  v: 2,
                  ownerId: "user-1",
                  mode: "batch",
                  source: "phone",
                  status: "uploading",
                  expectedCount: 2,
                  createdAt: new Date().toISOString(),
                  lastActivityAt: new Date().toISOString(),
                  expiresAt: new Date(
                    Date.now() + 60 * 60 * 1000,
                  ).toISOString(),
                },
          ),
        ]),
        error: null,
      }),
    );
    uploadMock.mockImplementation((path: string) =>
      Promise.resolve({
        error: path.endsWith("/_uploader.json")
          ? Object.assign(new Error("already exists"), {
              status: 409,
              statusCode: "ResourceAlreadyExists",
            })
          : null,
      }),
    );
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "prepare",
          v: "2",
          sessionId,
          expectedCount: "5",
          uploaderId,
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      status: "uploading",
      expectedCount: 5,
    });
    const markerWrite = uploadMock.mock.calls.find(
      ([path]) => path === `${sessionId}/_session.json`,
    );
    expect(JSON.parse(markerWrite![1].toString())).toMatchObject({
      status: "uploading",
      expectedCount: 5,
    });
    expect(uploadMock).toHaveBeenCalledWith(
      `${sessionId}/_expected-count-5.json`,
      expect.any(Buffer),
      expect.objectContaining({
        contentType: "application/json",
        upsert: true,
      }),
    );
  });

  it("rejects a v2 expected-count decrease", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const uploaderId = "11111111-1111-4111-8111-111111111111";
    downloadMock.mockImplementation((path: string) =>
      Promise.resolve({
        data: new Blob([
          JSON.stringify(
            path.endsWith("/_uploader.json")
              ? { uploaderId }
              : {
                  v: 2,
                  ownerId: "user-1",
                  mode: "batch",
                  source: "phone",
                  status: "uploading",
                  expectedCount: 5,
                  createdAt: new Date().toISOString(),
                  lastActivityAt: new Date().toISOString(),
                  expiresAt: new Date(
                    Date.now() + 60 * 60 * 1000,
                  ).toISOString(),
                },
          ),
        ]),
        error: null,
      }),
    );
    uploadMock.mockImplementation((path: string) =>
      Promise.resolve({
        error: path.endsWith("/_uploader.json")
          ? Object.assign(new Error("already exists"), {
              status: 409,
              statusCode: "ResourceAlreadyExists",
            })
          : null,
      }),
    );
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "prepare",
          v: "2",
          sessionId,
          expectedCount: "4",
          uploaderId,
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({
      success: false,
      status: "uploading",
      expectedCount: 5,
    });
    expect(
      uploadMock.mock.calls.some(([path]) => path.endsWith("/_session.json")),
    ).toBe(false);
  });

  it("rejects a different uploader for an already claimed v2 session", async () => {
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    downloadMock.mockImplementation((path: string) =>
      Promise.resolve({
        data: new Blob([
          JSON.stringify(
            path.endsWith("/_uploader.json")
              ? { uploaderId: "11111111-1111-4111-8111-111111111111" }
              : {
                  v: 2,
                  ownerId: "user-1",
                  mode: "batch",
                  source: "phone",
                  status: "open",
                  expectedCount: null,
                  createdAt: new Date().toISOString(),
                  lastActivityAt: new Date().toISOString(),
                  expiresAt: new Date(
                    Date.now() + 60 * 60 * 1000,
                  ).toISOString(),
                },
          ),
        ]),
        error: null,
      }),
    );
    uploadMock.mockResolvedValueOnce({
      error: Object.assign(new Error("already exists"), {
        status: 409,
        statusCode: "ResourceAlreadyExists",
      }),
    });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "prepare",
          v: "2",
          sessionId,
          expectedCount: "3",
          uploaderId: "22222222-2222-4222-8222-222222222222",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({
      success: false,
      v: 2,
      error: "This upload is already open in another tab.",
    });
    expect(
      uploadMock.mock.calls.some(([path]) => path.endsWith("/_session.json")),
    ).toBe(false);
  });

  it("rejects v2 completion when stored photos exceed the fixed count", async () => {
    mockV2Session({ status: "uploading", expectedCount: 2 });
    listMock.mockResolvedValue({
      data: [
        { name: "_session.json" },
        { name: "000000-upload.jpg" },
        { name: "000001-upload.jpg" },
        { name: "000002-upload.jpg" },
      ],
      error: null,
    });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "complete",
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
          expectedCount: "2",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({
      success: false,
      complete: false,
      count: 3,
      expectedCount: 2,
    });
    expect(uploadMock).not.toHaveBeenCalledWith(
      expect.stringContaining("_batch-complete.json"),
      expect.anything(),
      expect.anything(),
    );
  });

  it("completes a v2 session only at its exact fixed count", async () => {
    mockV2Session({ status: "uploading", expectedCount: 2 });
    listMock.mockResolvedValue({
      data: [
        { name: "_session.json" },
        { name: "000000-first.jpg" },
        { name: "000001-second.jpg" },
      ],
      error: null,
    });
    uploadMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "complete",
          v: "2",
          sessionId,
          expectedCount: "2",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      complete: true,
      v: 2,
      status: "complete",
      count: 2,
      expectedCount: 2,
    });
    const sessionWrites = uploadMock.mock.calls.filter(
      ([path]) => path === `${sessionId}/_session.json`,
    );
    expect(sessionWrites).toHaveLength(1);
    expect(JSON.parse(sessionWrites[0][1].toString())).toMatchObject({
      status: "complete",
      expectedCount: 2,
    });
    const completedMarker = JSON.parse(sessionWrites[0][1].toString());
    expect(Date.parse(completedMarker.expiresAt)).toBeGreaterThanOrEqual(
      Date.now() + 6 * 60 * 60 * 1000 - 1000,
    );
  });

  it("rejects v2 uploads after the session is complete", async () => {
    mockV2Session({ status: "complete", expectedCount: 2 });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const req = createMultipartUploadRequest({
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      uploadOrder: 1,
      filename: "late.jpg",
    });
    req.query.v = "2";
    const res = createResponse();

    await handler(req, res as any);
    await res.finished;

    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ success: false, status: "complete" });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("accepts a v2 upload when storage still returns the pre-prepare open marker", async () => {
    mockV2Session({ status: "open", expectedCount: null });
    uploadMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const req = createMultipartUploadRequest({
      sessionId,
      uploadOrder: 38,
      filename: "late-visible-marker.jpg",
    });
    req.query.v = "2";
    const res = createResponse();

    await handler(req, res as any);
    await res.finished;

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      v: 2,
      status: "uploading",
    });
    expect(uploadMock).toHaveBeenCalledWith(
      `${sessionId}/000038-upload.jpg`,
      expect.any(Buffer),
      expect.objectContaining({ upsert: true }),
    );
    expect(
      uploadMock.mock.calls.filter(([path]) => path.endsWith("/_session.json")),
    ).toHaveLength(0);
  });

  it("accepts an appended v2 order when the prepared session read is stale", async () => {
    mockV2Session({ status: "uploading", expectedCount: 27 });
    uploadMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";
    const req = createMultipartUploadRequest({
      sessionId,
      uploadOrder: 28,
      filename: "appended.jpg",
    });
    req.query.v = "2";
    const res = createResponse();

    await handler(req, res as any);
    await res.finished;

    expect(res.statusCode).toBe(200);
    expect(uploadMock).toHaveBeenCalledWith(
      `${sessionId}/000028-upload.jpg`,
      expect.any(Buffer),
      expect.objectContaining({ upsert: true }),
    );
  });

  it("rejects a v2 order outside the request's prepared total", async () => {
    mockV2Session({ status: "uploading", expectedCount: 27 });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const req = createMultipartUploadRequest({
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      uploadOrder: 29,
      filename: "outside-total.jpg",
    });
    req.query = { ...req.query, v: "2", expectedCount: "29" };
    const res = createResponse();

    await handler(req, res as any);
    await res.finished;

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Invalid upload order" });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("completes a v2 upload when exact files exist but the marker read is stale", async () => {
    mockV2Session({ status: "open", expectedCount: null });
    listMock.mockResolvedValue({
      data: [
        { name: "_session.json" },
        { name: "000000-first.jpg" },
        { name: "000001-second.jpg" },
      ],
      error: null,
    });
    uploadMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "complete",
          v: "2",
          sessionId,
          expectedCount: "2",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    const markerWrite = uploadMock.mock.calls.find(
      ([path]) => path === `${sessionId}/_session.json`,
    );
    expect(JSON.parse(markerWrite![1].toString())).toMatchObject({
      status: "complete",
      expectedCount: 2,
    });
  });

  it("rejects unsupported v2 image types before storage", async () => {
    mockV2Session({ status: "uploading", expectedCount: 2 });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const req = createMultipartUploadRequest({
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      uploadOrder: 0,
      filename: "vector.svg",
      contentType: "image/svg+xml",
    });
    req.query.v = "2";
    const res = createResponse();

    await handler(req, res as any);
    await res.finished;

    expect(res.statusCode).toBe(415);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("rejects more than one file in a v2 upload request", async () => {
    mockV2Session({ status: "uploading", expectedCount: 2 });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const req = createMultipartMultiUploadRequest({
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      uploadOrder: 0,
      filenames: ["first.jpg", "second.jpg"],
    });
    req.query.v = "2";
    const res = createResponse();

    await handler(req, res as any);
    await res.finished;

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Upload one photo per request" });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("bulk-signs completed v2 photos once", async () => {
    mockV2Session({ status: "complete", expectedCount: 2 });
    listMock.mockResolvedValue({
      data: [
        { name: "_session.json" },
        { name: "000000-upload.jpg" },
        { name: "000001-upload.jpg" },
      ],
      error: null,
    });
    createSignedUrlsMock.mockResolvedValue({
      data: [
        {
          path: "550e8400-e29b-41d4-a716-446655440000/000000-upload.jpg",
          signedUrl: "https://signed.test/photo-0",
          error: null,
        },
        {
          path: "550e8400-e29b-41d4-a716-446655440000/000001-upload.jpg",
          signedUrl: "https://signed.test/photo-1",
          error: null,
        },
      ],
      error: null,
    });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "GET",
        headers: {},
        query: {
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      v: 2,
      status: "complete",
      count: 2,
      expectedCount: 2,
      complete: true,
    });
    expect(res.body.files.map((file: any) => file.url)).toEqual([
      "https://signed.test/photo-0",
      "https://signed.test/photo-1",
    ]);
    expect(createSignedUrlsMock).toHaveBeenCalledWith(
      [
        "550e8400-e29b-41d4-a716-446655440000/000000-upload.jpg",
        "550e8400-e29b-41d4-a716-446655440000/000001-upload.jpg",
      ],
      60 * 60,
    );
    expect(createSignedUrlMock).not.toHaveBeenCalled();
  });

  it("does not sign incomplete v2 photos", async () => {
    mockV2Session({ status: "uploading", expectedCount: 2 });
    listMock.mockResolvedValue({
      data: [{ name: "_session.json" }, { name: "000000-upload.jpg" }],
      error: null,
    });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "GET",
        headers: {},
        query: {
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      v: 2,
      status: "uploading",
      count: 1,
      expectedCount: 2,
      complete: false,
      files: [
        {
          name: "000000-upload.jpg",
          path: "550e8400-e29b-41d4-a716-446655440000/000000-upload.jpg",
          order: 0,
        },
      ],
    });
    expect(createSignedUrlsMock).not.toHaveBeenCalled();
    expect(createSignedUrlMock).not.toHaveBeenCalled();
  });

  it("uses the immutable completion marker when the v2 session read is stale", async () => {
    mockV2Session({ status: "uploading", expectedCount: 1 });
    listMock.mockResolvedValue({
      data: [
        { name: "_session.json" },
        { name: "_batch-complete.json" },
        { name: "000000-upload.jpg" },
      ],
      error: null,
    });
    createSignedUrlsMock.mockResolvedValue({
      data: [
        {
          path: "550e8400-e29b-41d4-a716-446655440000/000000-upload.jpg",
          signedUrl: "https://signed.test/photo",
          error: null,
        },
      ],
      error: null,
    });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "GET",
        headers: {},
        query: {
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      v: 2,
      status: "complete",
      complete: true,
      count: 1,
      expectedCount: 1,
    });
  });

  it("returns an active v2 session status before any photos arrive", async () => {
    mockV2Session({ status: "open", expectedCount: null });
    listMock.mockResolvedValue({
      data: [{ name: "_session.json" }],
      error: null,
    });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "GET",
        headers: {},
        query: {
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      v: 2,
      status: "open",
      files: [],
      count: 0,
      expectedCount: null,
      complete: false,
    });
  });

  it("expires a stale v2 session and removes the whole session immediately", async () => {
    mockV2Session({
      status: "uploading",
      expectedCount: 2,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    listMock.mockResolvedValue({
      data: [
        { name: "_session.json" },
        { name: "000000-upload.jpg" },
        { name: "000001-upload.jpg" },
      ],
      error: null,
    });
    removeMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";

    await handler(
      { method: "GET", headers: {}, query: { v: "2", sessionId } } as any,
      res as any,
    );

    expect(res.statusCode).toBe(410);
    expect(res.body).toMatchObject({
      v: 2,
      status: "expired",
      complete: false,
    });
    expect(removeMock).toHaveBeenCalledWith([
      `${sessionId}/_session.json`,
      `${sessionId}/000000-upload.jpg`,
      `${sessionId}/000001-upload.jpg`,
    ]);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("cancels a v2 session without retaining its photos", async () => {
    mockV2Session({ status: "uploading", expectedCount: 2 });
    listMock.mockResolvedValue({
      data: [{ name: "_session.json" }, { name: "000000-upload.jpg" }],
      error: null,
    });
    removeMock.mockResolvedValue({ error: null });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: { action: "cleanup", v: "2", reason: "cancelled", sessionId },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(removeMock).toHaveBeenCalledWith([
      `${sessionId}/_session.json`,
      `${sessionId}/000000-upload.jpg`,
    ]);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("reports cleanup failure instead of pretending it succeeded", async () => {
    listMock.mockResolvedValue({ data: [{ name: "photo.jpg" }], error: null });
    removeMock.mockResolvedValue({ error: new Error("storage unavailable") });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: { action: "cleanup", sessionId: "legacy-session" },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      success: false,
      error: "Could not clean up upload session",
    });
  });

  it("stores selected total before single uploads start", async () => {
    uploadMock.mockResolvedValue({ error: null });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "prepare",
          sessionId: "sess-test",
          expectedCount: "10",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, expectedCount: 10 });
    expect(uploadMock).toHaveBeenCalledWith(
      "sess-test/_expected-count-10.json",
      expect.any(Buffer),
      expect.objectContaining({
        contentType: "application/json",
        upsert: true,
      }),
    );
  });

  it("returns uploaded count and selected total separately", async () => {
    listMock.mockResolvedValue({
      data: [
        { name: "_expected-count-10.json" },
        { name: "_uploader.json" },
        { name: "000000-a.jpg" },
        { name: "000001-b.jpg" },
      ],
      error: null,
    });
    createSignedUrlsMock.mockImplementation((paths: string[]) =>
      Promise.resolve({
        data: paths.map((path) => ({
          path,
          signedUrl: `https://signed.test/${path}`,
          error: null,
        })),
        error: null,
      }),
    );

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "GET",
        headers: {},
        query: { sessionId: "sess-test" },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      count: 2,
      expectedCount: 10,
      complete: false,
    });
    expect(res.body.files).toHaveLength(2);
    expect(res.body.files.map((file: any) => file.name)).toEqual([
      "000000-a.jpg",
      "000001-b.jpg",
    ]);
  });

  it("uses the immutable wave total when the v2 session read is stale", async () => {
    mockV2Session({ status: "uploading", expectedCount: 2 });
    listMock.mockResolvedValue({
      data: [
        { name: "_session.json" },
        { name: "_expected-count-3.json" },
        { name: "000000-upload.jpg" },
        { name: "000001-upload.jpg" },
        { name: "000002-upload.jpg" },
      ],
      error: null,
    });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "GET",
        headers: {},
        query: {
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      count: 3,
      expectedCount: 3,
      complete: false,
    });
  });

  it("signs only the requested completed v2 wave", async () => {
    mockV2Session({ status: "uploading", expectedCount: 5 });
    listMock.mockResolvedValue({
      data: [
        { name: "_session.json" },
        { name: "000000-upload.jpg" },
        { name: "000001-upload.jpg" },
        { name: "000002-upload.jpg" },
        { name: "000003-upload.jpg" },
        { name: "000004-upload.jpg" },
      ],
      error: null,
    });
    createSignedUrlsMock.mockImplementation((paths: string[]) =>
      Promise.resolve({
        data: paths.map((path) => ({
          path,
          signedUrl: `https://signed.test/${path}`,
        })),
        error: null,
      }),
    );
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();
    const sessionId = "550e8400-e29b-41d4-a716-446655440000";

    await handler(
      {
        method: "GET",
        headers: {},
        query: {
          v: "2",
          sessionId,
          includeUrls: "1",
          fromOrder: "2",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      status: "uploading",
      count: 5,
      expectedCount: 5,
      complete: false,
    });
    expect(res.body.files.map((file: any) => file.order)).toEqual([2, 3, 4]);
    expect(res.body.files.map((file: any) => file.url)).toEqual([
      `https://signed.test/${sessionId}/000002-upload.jpg`,
      `https://signed.test/${sessionId}/000003-upload.jpg`,
      `https://signed.test/${sessionId}/000004-upload.jpg`,
    ]);
  });

  it("returns terminal v2 status without listing files", async () => {
    mockV2Session({ status: "complete", expectedCount: 5 });
    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "GET",
        headers: {},
        query: {
          action: "status",
          v: "2",
          sessionId: "550e8400-e29b-41d4-a716-446655440000",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      v: 2,
      status: "complete",
      complete: true,
      expectedCount: 5,
    });
    expect(listMock).not.toHaveBeenCalled();
  });

  it("returns 202 while expected batch files are still settling", async () => {
    listMock.mockResolvedValue({
      data: [{ name: "000000-a.jpg" }, { name: "000001-b.jpg" }],
      error: null,
    });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "complete",
          sessionId: "sess-test",
          expectedCount: "3",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(202);
    expect(res.body).toEqual({
      success: false,
      complete: false,
      settling: true,
      count: 2,
      expectedCount: 3,
    });
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("completes batches with more than one storage page of files", async () => {
    const files = Array.from({ length: 224 }, (_, index) => ({
      name: `${String(index).padStart(6, "0")}-upload.jpg`,
    }));
    listMock.mockImplementation(
      (_sessionId: string, options: { offset?: number; limit?: number }) => {
        const offset = options?.offset || 0;
        const limit = options?.limit || 100;
        return Promise.resolve({
          data: files.slice(offset, offset + limit),
          error: null,
        });
      },
    );
    uploadMock.mockResolvedValue({ error: null });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        query: {
          action: "complete",
          sessionId: "sess-test",
          expectedCount: "224",
        },
      } as any,
      res as any,
    );

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      complete: true,
      count: 224,
      expectedCount: 224,
    });
    expect(res.body.files).toHaveLength(224);
    expect(uploadMock).toHaveBeenCalledWith(
      "sess-test/_batch-complete.json",
      expect.any(Buffer),
      expect.objectContaining({
        contentType: "application/json",
        upsert: false,
      }),
    );
  });

  it("stores repeated uploads for the same session order at one idempotent path", async () => {
    uploadMock.mockResolvedValue({ error: null });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;

    for (const filename of ["first.jpg", "second.jpg"]) {
      const res = createResponse();
      await handler(
        createMultipartUploadRequest({
          sessionId: "sess-test",
          uploadOrder: 2,
          filename,
        }),
        res as any,
      );
      await res.finished;
      expect(res.statusCode).toBe(200);
    }

    expect(uploadMock).toHaveBeenCalledTimes(2);
    expect(uploadMock.mock.calls.map((call) => call[0])).toEqual([
      "sess-test/000002-upload.jpg",
      "sess-test/000002-upload.jpg",
    ]);
    expect(uploadMock.mock.calls.map((call) => call[2])).toEqual([
      expect.objectContaining({
        contentType: "image/jpeg",
        upsert: true,
      }),
      expect.objectContaining({
        contentType: "image/jpeg",
        upsert: true,
      }),
    ]);
  });

  it("keeps multiple files in one multipart request distinct from the base order", async () => {
    uploadMock.mockResolvedValue({ error: null });

    const module = await import("../../../api/phone-upload.js");
    const handler = (module as any).default;
    const res = createResponse();

    await handler(
      createMultipartMultiUploadRequest({
        sessionId: "sess-test",
        uploadOrder: 5,
        filenames: ["first.jpg", "second.jpg"],
      }),
      res as any,
    );
    await res.finished;

    expect(res.statusCode).toBe(200);
    expect(uploadMock.mock.calls.map((call) => call[0])).toEqual([
      "sess-test/000005-upload.jpg",
      "sess-test/000006-upload.jpg",
    ]);
    expect(res.body.files.map((file: any) => file.order)).toEqual([5, 6]);
  });
});
