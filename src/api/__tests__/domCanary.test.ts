import { beforeEach, describe, expect, it, vi } from "vitest";

const getUserMock = vi.fn();
const extractRequestMetadataMock = vi.fn();
const logRequestMock = vi.fn();
const sendMock = vi.fn();

vi.mock("cors", () => ({
  default: vi.fn(
    () => (_req: unknown, _res: unknown, callback: (err?: unknown) => void) =>
      callback(),
  ),
}));

vi.mock("resend", () => ({
  Resend: vi.fn(function () {
    return {
      emails: {
        send: sendMock,
      },
    };
  }),
}));

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: {
      getUser: getUserMock,
    },
  },
}));

vi.mock("../../../utils/apiLogger", () => ({
  ApiLogger: {
    extractRequestMetadata: extractRequestMetadataMock,
    logRequest: logRequestMock,
  },
}));

function createResponse() {
  const response = {
    statusCode: 200,
    body: null as unknown,
    setHeader: vi.fn(),
    status: vi.fn((code: number) => {
      response.statusCode = code;
      return response;
    }),
    json: vi.fn((body: unknown) => {
      response.body = body;
      return response;
    }),
    end: vi.fn(() => response),
  };
  return response;
}

function createRequest(token: string) {
  return {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      origin: "https://www.vinted.fr",
    },
    body: {
      check: "vinted_listing_field_injection",
      status: "passed",
      url: "https://www.vinted.fr/items/new",
      path: "/items/new",
      result: { injected: true },
      selectors: { button: "#quickvint-gen-btn" },
      extensionVersion: "1.3.58",
    },
  };
}

describe("DOM canary endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env.DOM_CANARY_SECRET = "machine-secret";
    process.env.RESEND_API_KEY = "resend-key";
    sendMock.mockResolvedValue({
      data: { id: "controlled-email" },
      error: null,
    });
    extractRequestMetadataMock.mockReturnValue({ userAgent: "vitest" });
    logRequestMock.mockResolvedValue(undefined);
    getUserMock.mockResolvedValue({
      data: { user: null },
      error: { message: "Invalid JWT" },
    });
  });

  it("accepts the machine canary secret without a Supabase user token", async () => {
    const handlerModule = await import("../../../api/dom-canary.js");
    const handler = handlerModule.default as any;
    const res = createResponse();

    await handler(createRequest("machine-secret") as any, res as any);

    expect(res.statusCode).toBe(202);
    expect(getUserMock).not.toHaveBeenCalled();
    expect(logRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: "/api/dom-canary",
        responseStatus: 202,
        userEmail: "dom-canary@autolister.app",
        suspiciousActivity: false,
        flaggedReason: "DOM canary passed",
      }),
    );
    expect(logRequestMock.mock.calls[0][0].userId).toBeUndefined();
  });

  it("logs failed canaries with the short failure reason", async () => {
    const handlerModule = await import("../../../api/dom-canary.js");
    const handler = handlerModule.default as any;
    const req = createRequest("machine-secret") as any;
    req.body.status = "failed";
    req.body.result = {
      reason: "auth_required",
      error: "Timeout waiting for Vinted selectors",
    };
    const res = createResponse();

    await handler(req, res as any);

    expect(res.statusCode).toBe(202);
    expect(sendMock.mock.calls[0][0].html).toContain(
      'src="https://autolister.app/home-listings/arch-128.png"',
    );
    expect(logRequestMock).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: "/api/dom-canary",
        responseStatus: 202,
        userEmail: "dom-canary@autolister.app",
        suspiciousActivity: true,
        flaggedReason: "DOM canary failed: auth_required",
      }),
    );
  });

  it.each([
    { data: null, error: { message: "Provider rejected alert" } },
    { data: {}, error: null },
  ])(
    "keeps a failed canary alert visible when the provider does not accept it",
    async (result) => {
      sendMock.mockResolvedValue(result);
      const { default: handler }: { default: any } =
        await import("../../../api/dom-canary.js");
      const req = createRequest("machine-secret");
      req.body.status = "failed";
      const res = createResponse();
      await handler(req as any, res as any);
      expect(res.statusCode).toBe(500);
      expect(logRequestMock).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects an invalid token when it is not a Supabase user token", async () => {
    const handlerModule = await import("../../../api/dom-canary.js");
    const handler = handlerModule.default as any;
    const res = createResponse();

    await handler(createRequest("wrong-token") as any, res as any);

    expect(res.statusCode).toBe(401);
    expect(logRequestMock).not.toHaveBeenCalled();
  });
});
