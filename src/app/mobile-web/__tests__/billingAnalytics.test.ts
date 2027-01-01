import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMobileJsonMock = vi.fn();
const loadUsageMock = vi.fn();
const telemetryTrack = vi.fn();
const attributionModule = {
  FIRST_TOUCH_STORAGE_KEY: "autolister.first_touch.v1",
  getStoredAttribution: vi.fn(),
  captureFirstTouch: vi.fn(),
};

vi.mock("../api.js", () => ({
  fetchMobileJson: fetchMobileJsonMock,
}));

vi.mock("../generationClient.js", () => ({
  loadUsage: loadUsageMock,
}));

vi.mock("../../../scripts/attribution.js", () => attributionModule);

describe("mobile result, billing, and analytics", () => {
  it.each(["subscription", "credits", "portal"])(
    "records %s start and handoff without waiting for analytics",
    async (kind) => {
      const billing = await import("../billing.js");
      telemetryTrack.mockImplementation(() => new Promise(() => {}));
      const context = {
        reason: "free_lifetime_limit",
        entryPoint: "generation_limit",
      };
      if (kind === "subscription")
        await billing.startMobileCheckout("starter", "current-user", context);
      else if (kind === "credits")
        await billing.startMobileCreditCheckout(
          "credits_50",
          "current-user",
          context,
        );
      else await billing.openMobilePortal("current-user");
      const prefix = kind === "portal" ? "billing_portal" : "checkout";
      expect(telemetryTrack.mock.calls.map(([name]) => name)).toEqual([
        `${prefix}_start`,
        `${prefix}_opened`,
      ]);
      const start = telemetryTrack.mock.calls[0][1].context;
      expect(start.operationId).toEqual(expect.any(String));
      expect(telemetryTrack.mock.calls[1][1].context.operationId).toBe(
        start.operationId,
      );
      if (kind !== "portal") expect(start).toMatchObject(context);
      if (kind === "credits") expect(start.packId).toBe("credits_50");
      expect(fetchMobileJsonMock).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(telemetryTrack.mock.calls)).not.toContain(
        "checkout.stripe.com",
      );
    },
  );

  it.each(["network", "invalid_response"])(
    "records checkout failure on %s without leaking the error payload",
    async (outcome) => {
      const { startMobileCheckout } = await import("../billing.js");
      if (outcome === "network")
        fetchMobileJsonMock.mockRejectedValueOnce(
          new Error("private payment URL and email"),
        );
      else
        fetchMobileJsonMock.mockResolvedValueOnce({
          url: "https://private.test/session",
        });
      await expect(
        startMobileCheckout("starter", "current-user"),
      ).rejects.toThrow();
      expect(telemetryTrack.mock.calls.map(([name]) => name)).toEqual([
        "checkout_start",
        "checkout_failed",
      ]);
      expect(telemetryTrack.mock.calls[1][1].context).toMatchObject({
        operationId: telemetryTrack.mock.calls[0][1].context.operationId,
        checkoutKind: "subscription",
        errorCode: "checkout_unavailable",
      });
      expect(JSON.stringify(telemetryTrack.mock.calls)).not.toContain(
        "private",
      );
    },
  );

  it("records an existing-subscriber portal redirect as a portal handoff", async () => {
    const { startMobileCheckout } = await import("../billing.js");
    fetchMobileJsonMock.mockResolvedValueOnce({
      url: "https://billing.stripe.com/session",
      mode: "portal",
    });
    await startMobileCheckout("pro");
    expect(telemetryTrack.mock.calls.map(([name]) => name)).toEqual([
      "checkout_start",
      "billing_portal_opened",
    ]);
  });

  it.each(["credits_20", "credits_50", "credits_100"] as const)(
    "checks out %s with the current account guard",
    async (packId) => {
      const { startMobileCreditCheckout } = await import("../billing.js");
      await startMobileCreditCheckout(packId, "current-user");
      expect(fetchMobileJsonMock).toHaveBeenCalledWith(
        "/api/stripe/create-credit-checkout",
        expect.objectContaining({
          body: JSON.stringify({ packId, source: "mobile_web", utm: {} }),
        }),
        { retryOn401: true, expectedUserId: "current-user" },
      );
    },
  );

  it("continues a paid batch on the first affordable balance", async () => {
    const { refreshAfterCheckout } = await import("../billing.js");
    const usage = { canGenerate: true, remaining: { generations: 1 } };
    loadUsageMock.mockResolvedValueOnce(usage);
    await expect(
      refreshAfterCheckout({
        expectedUserId: "owner",
        batch: { credits: 1, signal: new AbortController().signal },
        delaysMs: [0],
      }),
    ).resolves.toEqual(usage);
    expect(loadUsageMock).toHaveBeenCalledTimes(1);
    expect(loadUsageMock).toHaveBeenCalledWith(
      "owner",
      expect.any(AbortSignal),
    );
  });

  it("waits beyond four reads for both credits when Back is selected", async () => {
    const { refreshAfterCheckout } = await import("../billing.js");
    const stale = { canGenerate: true, remaining: { generations: 1 } };
    const paid = { canGenerate: true, remaining: { generations: 11 } };
    for (let i = 0; i < 4; i++) loadUsageMock.mockResolvedValueOnce(stale);
    loadUsageMock.mockResolvedValueOnce(paid);
    await expect(
      refreshAfterCheckout({
        batch: { credits: 2, signal: new AbortController().signal },
        delaysMs: [0],
      }),
    ).resolves.toEqual(paid);
    expect(loadUsageMock).toHaveBeenCalledTimes(5);
  });

  it("stops checking when the seller pauses or the account changes", async () => {
    const { refreshAfterCheckout } = await import("../billing.js");
    const stop = new AbortController();
    const stale = { canGenerate: false, remaining: { generations: 0 } };
    loadUsageMock.mockImplementationOnce(async () => {
      stop.abort();
      return stale;
    });
    await expect(
      refreshAfterCheckout({
        batch: { credits: 1, signal: stop.signal },
        delaysMs: [0],
      }),
    ).resolves.toEqual(stale);
    expect(loadUsageMock).toHaveBeenCalledTimes(1);
    const changed = { status: 401, code: "account_changed" };
    loadUsageMock.mockRejectedValueOnce(changed);
    await expect(
      refreshAfterCheckout({
        batch: { credits: 1, signal: new AbortController().signal },
        delaysMs: [0],
      }),
    ).rejects.toEqual(changed);
    expect(loadUsageMock).toHaveBeenCalledTimes(2);
  });

  it("refreshes successful but stale pack balances after payment", async () => {
    vi.useFakeTimers();
    loadUsageMock
      .mockResolvedValueOnce({
        canGenerate: true,
        remaining: { packCredits: 0 },
      })
      .mockResolvedValueOnce({
        canGenerate: true,
        remaining: { packCredits: 50 },
      });
    try {
      const { refreshAfterCheckout } = await import("../billing.js");
      const pending = refreshAfterCheckout({ attempts: 2, delaysMs: [10] });
      await vi.advanceTimersByTimeAsync(10);
      await expect(pending).resolves.toMatchObject({
        remaining: { packCredits: 50 },
      });
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps the paywall reason and exact entry point separate from acquisition source", async () => {
    const { trackMobileEvent } = await import("../analytics.js");
    await trackMobileEvent("web_paywall_view", {
      reason: "plans",
      entryPoint: "profile_menu",
      tier: "free",
      source: "wrong_source",
      note: "private seller note",
    });
    expect(telemetryTrack.mock.calls.at(-1)?.[1].context).toEqual({
      reason: "plans",
      entryPoint: "profile_menu",
      tier: "free",
      source: "app_direct",
    });
    await trackMobileEvent("checkout_start", {
      reason: "plans",
      entryPoint: "profile_menu",
      tier: "pro",
    });
    expect(telemetryTrack.mock.calls.at(-1)?.[1].context).toEqual({
      reason: "plans",
      entryPoint: "profile_menu",
      tier: "pro",
      source: "app_direct",
    });
  });

  it("records every final style switch but excludes the seller note itself", async () => {
    const { trackMobileEvent } = await import("../analytics.js");
    await trackMobileEvent("web_style_setup", {
      phase: "complete",
      method: "apply",
      descriptionLength: "short",
      titleLanguageCode: "fr",
      descriptionLanguageCode: "nl",
      useBulletPoints: true,
      useHashtags: false,
      useEmojis: false,
      includeSellerNote: true,
      descriptionFooterText: "private seller note",
    });
    expect(telemetryTrack.mock.calls.at(-1)?.[1].context).toEqual({
      phase: "complete",
      method: "apply",
      descriptionLength: "short",
      titleLanguageCode: "fr",
      descriptionLanguageCode: "nl",
      useBulletPoints: true,
      useHashtags: false,
      useEmojis: false,
      includeSellerNote: true,
      source: "app_direct",
    });
  });

  it("records batch size and paid-option reasons without draft text or photo URLs", async () => {
    const { trackMobileEvent } = await import("../analytics.js");
    await expect(
      trackMobileEvent("web_generation_run", {
        method: "batch",
        count: 7,
        listingText: "Private",
        photoUrl: "https://private.test/photo",
      }),
    ).resolves.toBe(true);
    await expect(
      trackMobileEvent("web_paywall_view", {
        reason: "free_lifetime_limit",
        tier: "free",
      }),
    ).resolves.toBe(true);
    expect(telemetryTrack).toHaveBeenCalledWith(
      "web_generation_run",
      expect.objectContaining({
        context: expect.objectContaining({ method: "batch", count: 7 }),
      }),
    );
    expect(JSON.stringify(telemetryTrack.mock.calls)).not.toContain("Private");
    expect(JSON.stringify(telemetryTrack.mock.calls)).not.toContain(
      "private.test",
    );
  });
  beforeEach(() => {
    vi.clearAllMocks();
    telemetryTrack.mockResolvedValue({ queued: true });
    vi.stubGlobal("AutoListerWebsiteTelemetry", { track: telemetryTrack });
    fetchMobileJsonMock.mockResolvedValue({
      url: "https://checkout.stripe.com/c/session",
    });
    loadUsageMock.mockResolvedValue({
      canGenerate: true,
      remaining: { freeLifetime: 4 },
    });
    attributionModule.getStoredAttribution.mockReturnValue(null);
    attributionModule.captureFirstTouch.mockReturnValue(null);
    vi.stubGlobal("location", {
      origin: "https://autolister.app",
      pathname: "/app",
      search: "",
      href: "https://autolister.app/app",
    });
  });

  it("records the extension install CTA in the existing transport without private context", async () => {
    const { trackMobileEvent } = await import("../analytics.js");
    await expect(
      trackMobileEvent("chrome_store_click", {
        target: "extension_suggestion",
        email: "private@example.test",
        listingText: "Private description",
      }),
    ).resolves.toBe(true);
    expect(telemetryTrack).toHaveBeenCalledWith(
      "chrome_store_click",
      expect.objectContaining({
        source: "mobile_web",
        page: "/app",
        context: expect.objectContaining({ target: "extension_suggestion" }),
      }),
    );
    expect(JSON.stringify(telemetryTrack.mock.calls)).not.toContain(
      "private@example.test",
    );
    expect(JSON.stringify(telemetryTrack.mock.calls)).not.toContain(
      "Private description",
    );
  });

  it("copies only the requested field and preserves description line breaks", async () => {
    const clipboardWriteText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", {
      clipboard: { writeText: clipboardWriteText },
    });

    const { copyListingField } = await import("../billing.js");
    await copyListingField("description", "First line\n\n• Second line");

    expect(clipboardWriteText).toHaveBeenCalledWith(
      "First line\n\n• Second line",
    );
    expect(fetchMobileJsonMock).not.toHaveBeenCalled();
  });

  it("uses an execCommand fallback when the Clipboard API is unavailable", async () => {
    const execCommand = vi.fn().mockReturnValue(true);
    const remove = vi.fn();
    const append = vi.fn();
    const textarea = {
      value: "",
      style: {},
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      remove,
    };
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("document", {
      createElement: vi.fn(() => textarea),
      body: { appendChild: append },
      execCommand,
    });

    const { copyListingField } = await import("../billing.js");
    await expect(copyListingField("title", "Blue dress")).resolves.toBe(true);

    expect(textarea.value).toBe("Blue dress");
    expect(append).toHaveBeenCalledWith(textarea);
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(remove).toHaveBeenCalled();
  });

  it("starts bearer-owned checkout without client identity or return URL", async () => {
    attributionModule.getStoredAttribution.mockReturnValue({
      source: "tiktok",
      medium: "organic_social",
      campaign: "creator-name",
      content: "bio",
      capturedAt: "2026-09-23T10:00:00.000Z",
      referrerHost: "tiktok.com",
    });

    const { startMobileCheckout } = await import("../billing.js");
    await expect(startMobileCheckout("starter")).resolves.toEqual({
      url: "https://checkout.stripe.com/c/session",
    });

    expect(fetchMobileJsonMock).toHaveBeenCalledWith(
      "/api/stripe/create-checkout",
      expect.objectContaining({
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Autolister-Client": "mobile_web",
        },
      }),
      { retryOn401: true },
    );
    const body = JSON.parse(fetchMobileJsonMock.mock.calls[0][1].body);
    expect(body).toEqual({
      catalog: "seller_v2",
      interval: "monthly",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      tier: "starter",
      source: "mobile_web",
      utm: {
        utm_source: "tiktok",
        utm_medium: "organic_social",
        utm_campaign: "creator-name",
        utm_content: "bio",
      },
    });
    expect(JSON.stringify(body)).not.toContain("email");
    expect(JSON.stringify(body)).not.toContain("returnUrl");
    expect(JSON.stringify(body)).not.toContain("customer");
    expect(JSON.stringify(body)).not.toContain("accessToken");
  });

  it("opens the bearer-owned billing portal without client identity", async () => {
    fetchMobileJsonMock.mockResolvedValueOnce({
      url: "https://billing.stripe.com/p/session",
    });
    const { openMobilePortal } = await import("../billing.js");
    await expect(openMobilePortal()).resolves.toEqual({
      url: "https://billing.stripe.com/p/session",
    });

    expect(fetchMobileJsonMock).toHaveBeenCalledWith(
      "/api/stripe/create-portal",
      expect.objectContaining({
        method: "POST",
        headers: { "X-Autolister-Client": "mobile_web" },
      }),
      { retryOn401: true },
    );
    expect(fetchMobileJsonMock.mock.calls[0][1]).not.toHaveProperty("body");
  });

  it("refreshes usage with bounded retry after checkout propagation", async () => {
    vi.useFakeTimers();
    loadUsageMock
      .mockRejectedValueOnce(new Error("webhook pending"))
      .mockResolvedValueOnce({ canGenerate: true, remaining: { monthly: 74 } });

    try {
      const { refreshAfterCheckout } = await import("../billing.js");
      const pending = refreshAfterCheckout({
        attempts: 2,
        delaysMs: [10],
      });
      await vi.advanceTimersByTimeAsync(10);
      await expect(pending).resolves.toEqual({
        canGenerate: true,
        remaining: { monthly: 74 },
      });
    } finally {
      vi.useRealTimers();
    }
    expect(loadUsageMock).toHaveBeenCalledTimes(2);
  });
  it("waits for webhook propagation when usage reads succeed but still show exhausted quota", async () => {
    vi.useFakeTimers();
    loadUsageMock
      .mockResolvedValueOnce({
        canGenerate: false,
        plan: { tier: "free" },
        remaining: { generations: 0 },
      })
      .mockResolvedValueOnce({
        canGenerate: true,
        plan: { tier: "starter" },
        remaining: { generations: 75 },
      });
    try {
      const { refreshAfterCheckout } = await import("../billing.js");
      const pending = refreshAfterCheckout({ attempts: 2, delaysMs: [10] });
      await vi.advanceTimersByTimeAsync(10);
      await expect(pending).resolves.toMatchObject({
        canGenerate: true,
        plan: { tier: "starter" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends only allowlisted mobile analytics context and never generated text", async () => {
    const { trackMobileEvent } = await import("../analytics.js");

    await trackMobileEvent("generation_success", {
      imageCount: 2,
      resultStatus: "ready",
      description: "private generated description",
      imageUrl: "https://signed.example/photo.jpg",
      filename: "private.jpg",
      email: "seller@example.com",
      token: "secret-token",
    });

    expect(fetchMobileJsonMock).not.toHaveBeenCalled();
    const body = telemetryTrack.mock.calls[0][1];
    expect(body).toEqual({
      source: "mobile_web",
      page: "/app",
      context: { imageCount: 2, resultStatus: "ready", source: "app_direct" },
      utm: {},
    });
    expect(JSON.stringify(body)).not.toContain("private");
    expect(JSON.stringify(body)).not.toContain("signed.example");
    expect(JSON.stringify(body)).not.toContain("seller@example.com");
    expect(JSON.stringify(body)).not.toContain("secret-token");
  });

  it("keeps only approved checkout return statuses in analytics context", async () => {
    const { trackMobileEvent } = await import("../analytics.js");
    const getLastBody = () => telemetryTrack.mock.calls.at(-1)?.[1];

    await trackMobileEvent("checkout_return", { status: "success" });

    const successBody = getLastBody();
    expect(successBody.context).toEqual({
      status: "success",
      source: "app_direct",
    });

    await trackMobileEvent("checkout_return", { status: "unexpected" });

    const unexpectedBody = getLastBody();
    expect(unexpectedBody.context).toEqual({ source: "app_direct" });
  });

  it.each([
    { campaign: "seller-search" },
    { campaign: null, landingPageId: 2 },
  ])(
    "claims sanitized first touch after authentication without sending a token in the body %j",
    async (fields) => {
      attributionModule.getStoredAttribution.mockReturnValue({
        source: "google",
        medium: "search",
        ...fields,
        content: null,
        capturedAt: "2026-09-23T10:00:00.000Z",
        referrerHost: "google.com",
      });
      const { claimFirstTouchAfterAuth } = await import("../analytics.js");
      await expect(
        claimFirstTouchAfterAuth({
          access_token: "secret-access-token",
        } as any),
      ).resolves.toBe(true);

      expect(fetchMobileJsonMock).toHaveBeenCalledWith(
        "/api/attribution/claim",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            attribution: {
              source: "google",
              medium: "search",
              ...fields,
              content: null,
              capturedAt: "2026-09-23T10:00:00.000Z",
              referrerHost: "google.com",
            },
          }),
        }),
        { retryOn401: true },
      );
      expect(fetchMobileJsonMock.mock.calls[0][1].body).not.toContain(
        "secret-access-token",
      );
    },
  );

  it("renders the result contract with separate editable fields and safe actions", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(
      "src/components/mobile-web/ListingResult.astro",
      "utf8",
    );
    expect(source).toContain('data-mobile-web="listing-result"');
    expect(source).toContain('data-mobile-web="result-title"');
    expect(source).toContain('data-mobile-web="result-description"');
    expect(source).toContain('data-mobile-web="copy-title"');
    expect(source).toContain('data-mobile-web="copy-description"');
    expect(source).toContain('data-mobile-web="vinted-action"');
    expect(source).not.toContain("innerHTML");
  });
});
