import { afterEach, expect, it, vi } from "vitest";
import { uploadModelImage } from "../../../utils/userModelGeneration";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each([
  {
    serverSecret: "sb_secret_test",
    apiKey: "sb_secret_test",
    authorization: null,
  },
  {
    serverSecret: undefined,
    apiKey: "legacy-key",
    authorization: "Bearer legacy-key",
  },
])(
  "authenticates the model upload with the configured server key",
  async ({ serverSecret, apiKey, authorization }) => {
    vi.stubEnv("VERCEL_APP_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVER_SECRET_KEY", serverSecret);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "legacy-key");
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(null, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await uploadModelImage("model.jpeg", Buffer.from("synthetic image"));

    const [url, options] = fetchMock.mock.calls[0];
    const headers = new Headers(options.headers);
    expect(url).toBe(
      "https://example.supabase.co/storage/v1/object/user-models/model.jpeg",
    );
    expect(headers.get("apikey")).toBe(apiKey);
    expect(headers.get("authorization")).toBe(authorization);
  },
);
