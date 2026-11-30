import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  list: vi.fn(),
  sign: vi.fn(),
  download: vi.fn(),
  capture: vi.fn(),
}));
vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    storage: {
      from: () => ({
        list: mock.list,
        createSignedUrls: mock.sign,
        download: mock.download,
      }),
    },
    rpc: () => ({ abortSignal: async () => ({ data: false, error: null }) }),
  },
}));
vi.mock("../../../utils/directUser", () => ({
  getDirectUser: async () => ({
    data: { user: { id: "owner-1" } },
    error: null,
  }),
}));
vi.mock("../../../utils/incidents/service", () => ({
  continueIncidentWork: () => {},
}));
vi.mock("../../../utils/criticalEndpointAlert", () => ({
  reportCriticalEndpointFailure: mock.capture,
}));

const sessionId = "550e8400-e29b-41d4-a716-446655440000";
const photo = {
  id: "62f8a972-e932-4c3d-9957-34b6f271b5d6",
  name: "000001-upload.jpg",
  metadata: { size: 175363 },
};
const retired = { ...photo, name: `${Date.now() + 86400000}-${photo.name}` };

async function list(version?: "2", id = sessionId) {
  const handler = (await import("../../../api/phone-upload.js")).default as any;
  const response: any = {
    statusCode: 200,
    headers: {},
    setHeader(name: string, value: unknown) {
      this.headers[name] = value;
      return this;
    },
    getHeader(name: string) {
      return this.headers[name];
    },
    end() {
      return this;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  await handler(
    {
      method: "GET",
      headers: { authorization: "Bearer local-fixture" },
      query: { sessionId: id, ...(version ? { v: version } : {}) },
    } as any,
    response,
  );
  return response;
}

describe("phone list snapshot retired during signing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.list.mockReset();
    mock.sign.mockReset();
    mock.download.mockReset();
    mock.download.mockResolvedValue({
      data: new Blob([
        JSON.stringify({
          v: 2,
          ownerId: "owner-1",
          mode: "batch",
          source: "phone",
          status: "complete",
          expectedCount: 1,
          createdAt: new Date().toISOString(),
          lastActivityAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        }),
      ]),
      error: null,
    });
  });

  for (const version of [undefined, "2"] as const) {
    it(`returns expired for a positively retired ${version || "legacy"} snapshot`, async () => {
      let moved = false;
      mock.list.mockImplementation(async (prefix: string) => ({
        data:
          prefix === sessionId
            ? [photo]
            : moved && prefix === `_review-${sessionId}`
              ? [retired]
              : [],
        error: null,
      }));
      mock.sign.mockImplementation(async () => {
        // The original listing already holds this ID when cleanup moves it.
        moved = true;
        return {
          data: [
            {
              path: `${sessionId}/${photo.name}`,
              error:
                "Either the object does not exist or you do not have access to it",
            },
          ],
          error: null,
        };
      });
      const response = await list(version);
      expect(response.statusCode).toBe(410);
      expect(response.body).toMatchObject({
        success: false,
        status: "expired",
      });
      expect(JSON.stringify(response.body)).not.toContain("_review-");
      expect(mock.capture).not.toHaveBeenCalled();
    });
  }

  for (const kind of [
    "absent",
    "different-id",
    "different-name",
    "lookup-error",
    "no-source-id",
  ] as const) {
    it(`keeps the storage failure visible when retirement proof is ${kind}`, async () => {
      mock.list.mockImplementation(async (prefix: string) => {
        if (prefix === sessionId)
          return {
            data: [kind === "no-source-id" ? { name: photo.name } : photo],
            error: null,
          };
        if (kind === "lookup-error")
          return { data: null, error: new Error("Review lookup unavailable") };
        return {
          data:
            kind === "absent"
              ? []
              : [
                  {
                    ...retired,
                    ...(kind === "different-id"
                      ? { id: "95e270b8-b3d4-40e1-8a8f-761d412c78a2" }
                      : {}),
                    ...(kind === "different-name"
                      ? { name: `${Date.now() + 86400000}-000002-upload.jpg` }
                      : {}),
                  },
                ],
          error: null,
        };
      });
      mock.sign.mockResolvedValue({
        data: [{ path: `${sessionId}/${photo.name}`, error: "Object missing" }],
        error: null,
      });
      const response = await list();
      expect(response.statusCode).toBe(500);
      expect(response.body.code).toBe("PHONE_STORAGE_ERROR");
      expect(mock.capture).toHaveBeenCalledTimes(1);
      if (kind === "no-source-id") expect(mock.list).toHaveBeenCalledTimes(1);
    });
  }

  it("does not add a storage read when signing succeeds", async () => {
    mock.list.mockResolvedValue({ data: [photo], error: null });
    mock.sign.mockResolvedValue({
      data: [
        {
          path: `${sessionId}/${photo.name}`,
          signedUrl: "https://fixture.invalid/photo",
        },
      ],
      error: null,
    });
    const response = await list();
    expect(response.statusCode).toBe(200);
    expect(response.body.files).toHaveLength(1);
    expect(mock.list).toHaveBeenCalledTimes(1);
    expect(mock.capture).not.toHaveBeenCalled();
  });

  it("does not reinterpret a global signing outage as retirement", async () => {
    mock.list.mockResolvedValue({ data: [photo], error: null });
    mock.sign.mockResolvedValue({
      data: null,
      error: new Error("Signing service unavailable"),
    });
    expect((await list()).statusCode).toBe(500);
    expect(mock.list).toHaveBeenCalledTimes(1);
    expect(mock.capture).toHaveBeenCalledTimes(1);
  });
});
