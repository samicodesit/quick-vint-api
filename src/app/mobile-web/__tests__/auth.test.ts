import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const session = {
    access_token: "access-token",
    refresh_token: "refresh-token",
    expires_at: 1_800_000_000,
    token_type: "bearer",
    user: { id: "user-1", email: "seller@example.com" },
  };

  const auth = {
    signInWithOAuth: vi.fn().mockResolvedValue({ data: {}, error: null }),
    setSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
    exchangeCodeForSession: vi
      .fn()
      .mockResolvedValue({ data: { session }, error: null }),
    verifyOtp: vi.fn().mockResolvedValue({ data: { session }, error: null }),
    getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
    refreshSession: vi
      .fn()
      .mockResolvedValue({ data: { session }, error: null }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
  };

  const client = { auth };
  return {
    session,
    auth,
    client,
    createClient: vi.fn(() => client),
    getMobileWebBuildConfig: vi.fn(() => ({
      enabled: true,
      supabaseUrl: "https://project.supabase.co",
      supabaseAnonKey: "anon-key",
    })),
  };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: mocks.createClient,
}));

vi.mock("../config", () => ({
  getMobileWebBuildConfig: mocks.getMobileWebBuildConfig,
}));

function setBrowser(href = "https://autolister.app/app") {
  const history = { replaceState: vi.fn() };
  vi.stubGlobal("window", {
    location: new URL(href),
    history,
  });
  vi.stubGlobal("location", new URL(href));
  vi.stubGlobal("history", history);
  vi.stubGlobal("document", { body: { textContent: "" } });
  return history;
}

describe("mobile web browser authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setBrowser();
  });

  it("creates a persisted browser Supabase session client", async () => {
    const { createBrowserSupabaseClient } = await import("../auth.js");

    expect(createBrowserSupabaseClient()).toBe(mocks.client);
    expect(mocks.createClient).toHaveBeenCalledWith(
      "https://project.supabase.co",
      "anon-key",
      {
        global: { fetch: expect.any(Function) },
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      },
    );
  });

  it("starts Google OAuth at the web callback", async () => {
    const { signInWithGoogle } = await import("../auth.js");

    await signInWithGoogle();

    expect(mocks.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: { redirectTo: "https://autolister.app/app/auth/callback" },
    });
  });

  it("requests one backend email containing the action link and OTP", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Magic link sent" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { requestMagicLink } = await import("../auth.js");

    await requestMagicLink(" seller@example.com ");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/magic-link",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "seller@example.com",
          client: "mobile_web",
        }),
      }),
    );
  });

  it("verifies the six-digit email OTP without a second verify button", async () => {
    const { verifyEmailOtp } = await import("../auth.js");

    await verifyEmailOtp("seller@example.com", "123456");

    expect(mocks.auth.verifyOtp).toHaveBeenCalledWith({
      email: "seller@example.com",
      token: "123456",
      type: "email",
    });
  });

  it("cleans the callback URL and uses the web session without refreshing it again", async () => {
    const history = setBrowser(
      "https://autolister.app/app/auth/callback#access_token=secret&refresh_token=refresh-token&expires_in=3600&token_type=bearer",
    );
    const { completeWebCallback } = await import("../auth.js");

    const session = await completeWebCallback(new URL(window.location.href));

    expect(mocks.auth.setSession).toHaveBeenCalledWith({
      access_token: "secret",
      refresh_token: "refresh-token",
    });
    expect(history.replaceState).toHaveBeenCalledWith({}, "", "/app");
    expect(mocks.auth.refreshSession).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("secret");
    expect(session).toEqual(mocks.session);
  });

  it("exchanges a PKCE code and cleans the callback URL", async () => {
    const history = setBrowser(
      "https://autolister.app/app/auth/callback?code=pkce-code",
    );
    const { completeWebCallback } = await import("../auth.js");

    await completeWebCallback(new URL(window.location.href));

    expect(mocks.auth.exchangeCodeForSession).toHaveBeenCalledWith("pkce-code");
    expect(mocks.auth.setSession).not.toHaveBeenCalled();
    expect(history.replaceState).toHaveBeenCalledWith({}, "", "/app");
    expect(mocks.createClient).toHaveBeenCalledWith(
      "https://project.supabase.co",
      "anon-key",
      {
        global: { fetch: expect.any(Function) },
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      },
    );
  });

  it("preserves the server message and stable code for magic-link failures", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "Too many sign-in email requests. Please wait a few minutes.",
        }),
        { status: 429 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { requestMagicLink } = await import("../auth.js");

    await expect(requestMagicLink("seller@example.com")).rejects.toMatchObject({
      code: "magic_link_http_429",
      status: 429,
      message: "Too many sign-in email requests. Please wait a few minutes.",
    });
  });

  it("keeps invalid-email guidance distinct from a temporary delivery failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: "A valid email address is required",
            code: "invalid_email",
          }),
          { status: 400 },
        ),
      ),
    );
    const { requestMagicLink, magicLinkErrorMessage } =
      await import("../auth.js");
    const failure = await requestMagicLink("seller@example").catch(
      (error) => error,
    );
    expect(failure).toMatchObject({ code: "invalid_email", status: 400 });
    expect(magicLinkErrorMessage(failure)).toBe("Enter a valid email address.");
    expect(magicLinkErrorMessage(new Error("network"))).toBe(
      "Could not send a code. Try again.",
    );
    expect(
      magicLinkErrorMessage({
        code: "magic_link_http_502",
        message: "provider details",
      }),
    ).toBe("Could not send a code. Try again.");
  });

  it("exposes the browser session, refresh, and sign-out operations", async () => {
    const { getBrowserSession, refreshBrowserSession, signOutBrowser } =
      await import("../auth.js");

    await expect(getBrowserSession()).resolves.toEqual(mocks.session);
    await expect(refreshBrowserSession()).resolves.toEqual(mocks.session);
    await expect(signOutBrowser()).resolves.toBeUndefined();
    expect(mocks.auth.signOut).toHaveBeenCalledExactlyOnceWith({
      scope: "local",
    });
  });
});

describe("mobile web API transport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setBrowser();
  });

  it("refuses a changed account before sending private generation inputs", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { fetchMobileJson } = await import("../api.js");
    await expect(
      fetchMobileJson(
        "/api/generate",
        { method: "POST" },
        { expectedUserId: "another-user" },
      ),
    ).rejects.toMatchObject({ code: "account_changed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not replay a private request under a different refreshed account", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    mocks.auth.refreshSession.mockResolvedValueOnce({
      data: {
        session: {
          ...mocks.session,
          user: { ...mocks.session.user, id: "another-user" },
        },
      },
      error: null,
    });
    const { fetchMobileJson } = await import("../api.js");
    await expect(
      fetchMobileJson(
        "/api/generate",
        { method: "POST" },
        { expectedUserId: "user-1" },
      ),
    ).rejects.toMatchObject({ code: "account_changed" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends bearer authentication and parses a JSON response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ remaining: 5 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { fetchMobileJson } = await import("../api.js");

    await expect(fetchMobileJson("/api/user/usage")).resolves.toEqual({
      remaining: 5,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/user/usage",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer access-token",
        }),
      }),
    );
  });

  it("refreshes once after a 401 and repeats the original request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "expired" }), { status: 401 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ remaining: 4 }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const { fetchMobileJson } = await import("../api.js");

    await expect(fetchMobileJson("/api/user/usage")).resolves.toEqual({
      remaining: 4,
    });
    expect(mocks.auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the browser session if the API still refuses a renewed token", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const { fetchMobileJson } = await import("../api.js");

    await expect(fetchMobileJson("/api/user/usage")).rejects.toMatchObject({
      status: 401,
      code: "api_unauthorized_after_refresh",
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.auth.signOut).not.toHaveBeenCalled();
  });

  it("preserves the session and the request when the refresh service is temporarily down", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    mocks.auth.refreshSession.mockResolvedValueOnce({
      data: { session: null },
      error: { name: "AuthRetryableFetchError", status: 503 },
    });
    const { fetchMobileJson } = await import("../api.js");

    await expect(fetchMobileJson("/api/user/usage")).rejects.toMatchObject({
      code: "network_error",
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.auth.signOut).not.toHaveBeenCalled();
  });

  it("requires local sign-in when Supabase confirms the session is gone", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    mocks.auth.refreshSession.mockResolvedValueOnce({
      data: { session: null },
      error: { code: "refresh_token_not_found", status: 400 },
    });
    const { fetchMobileJson } = await import("../api.js");

    await expect(fetchMobileJson("/api/user/usage")).rejects.toMatchObject({
      code: "session_required",
      status: 401,
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.auth.signOut).not.toHaveBeenCalled();
  });

  it("returns a typed error and does not repeat writes when retry is disabled", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ error: "Generation timed out", code: "timeout" }),
        {
          status: 504,
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { fetchMobileJson } = await import("../api.js");

    await expect(
      fetchMobileJson(
        "/api/generate",
        { method: "POST" },
        { retryOn401: false },
      ),
    ).rejects.toMatchObject({
      status: 504,
      code: "timeout",
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("preserves an explicit abort as a cancellation instead of a network failure", async () => {
    const controller = new AbortController();
    const abortError = new DOMException(
      "The operation was aborted.",
      "AbortError",
    );
    const fetchMock = vi.fn().mockRejectedValue(abortError);
    vi.stubGlobal("fetch", fetchMock);
    const { fetchMobileJson } = await import("../api.js");

    await expect(
      fetchMobileJson("/api/generate", {
        method: "POST",
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ status: 0, code: "aborted" });
  });
});
