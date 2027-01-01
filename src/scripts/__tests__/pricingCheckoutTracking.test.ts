import vm from "node:vm";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { beforeAll, expect, it, vi } from "vitest";

let bundled: string;
beforeAll(async () => {
  const { outputFiles } = await build({
    stdin: {
      contents:
        readFileSync("src/scripts/pricing.js", "utf8") +
        `\nglobalThis.pricingTest = {
          subscription: () => handlePaidPlanSelection("pro"),
          credits: handleCreditPackClick,
          portal: openCustomerPortal,
          signIn() { currentUser = { email: "fixture@example.com" }; hasExtension = true; }
        };`,
      resolveDir: process.cwd() + "/src/scripts",
    },
    plugins: [
      {
        name: "capture-analytics",
        setup(builder) {
          builder.onResolve({ filter: /^\.\/analytics\.js$/ }, () => ({
            path: "analytics",
            namespace: "fixture",
          }));
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            contents:
              "export const trackEvent = (...args) => globalThis.recordEvent(...args);",
          }));
        },
      },
    ],
    bundle: true,
    format: "iife",
    write: false,
  });
  bundled = outputFiles[0].text;
});

function fixture(outcome = "success", signedOut = false) {
  const events: any[] = [];
  const handlers: Record<string, () => Promise<void>> = {};
  const selectPlan: Record<string, () => Promise<void>> = {};
  const selectPack: Record<string, () => Promise<void>> = {};
  const plans = new Map(
    ["free", "starter", "pro", "business"].map((plan) => {
      const label = { textContent: "Choose" };
      return [
        `btn-${plan}`,
        {
          dataset: {
            baseLabel: "Choose",
            installLabel: "Add to Chrome for free",
          },
          disabled: false,
          classList: { add() {}, remove() {} },
          addEventListener(_type: string, handler: () => Promise<void>) {
            selectPlan[plan] = handler;
          },
          querySelector(selector: string) {
            return selector === ".btn-text" ? label : { textContent: "" };
          },
        },
      ];
    }),
  );
  let poll: () => Promise<void>;
  let userData: { user: object | null; profile: object | null } = {
    user: null,
    profile: null,
  };
  const message = { textContent: "", setAttribute: vi.fn() };
  const pending = {
    closed: false,
    location: { href: "" },
    close: vi.fn(),
    document: {
      title: "",
      body: { style: {}, append: vi.fn() },
      createElement: () => message,
    },
  };
  const label = { textContent: "Buy credits" };
  const button = { disabled: false, querySelector: () => label };
  const packs = ["credits_20", "credits_50", "credits_100"].map((packId) => ({
    ...button,
    dataset: {
      creditPack: packId,
      baseLabel: "Buy credits",
      installLabel: "Add to Chrome for free",
    },
    addEventListener(_type: string, handler: () => Promise<void>) {
      selectPack[packId] = handler;
    },
  }));
  const fetch = vi.fn(async (_url: string, _options: { body: string }) => {
    if (outcome === "network") throw new TypeError("Failed to fetch");
    return {
      ok: outcome === "success",
      status: outcome === "success" ? 200 : 503,
      json: async () => {
        if (outcome === "invalid-json") throw new SyntaxError("Invalid JSON");
        return outcome === "success"
          ? { url: "https://checkout.stripe.com/fixture" }
          : { error: "Temporarily unavailable" };
      },
    };
  });
  const context: any = {
    console: { error() {}, warn() {} },
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    fetch,
    recordEvent(event: string, properties: any) {
      events.push({ event, properties });
      return new Promise(() => {});
    },
    document: {
      documentElement: { lang: "en", dataset: { homeEntryRoute: "extension" } },
      getElementById(id: string) {
        return id === "btn-credit-pack"
          ? button
          : plans.get(id) || { textContent: "", style: {} };
      },
      querySelectorAll: (selector: string) =>
        selector === "[data-credit-pack]" ? packs : [],
    },
    window: {
      location: new URL("https://autolister.app/pricing"),
      open: () => pending,
      addEventListener(type: string, handler: () => Promise<void>) {
        handlers[type] = handler;
      },
      setInterval(handler: () => Promise<void>) {
        poll = handler;
        return 1;
      },
      clearInterval() {},
    },
  };
  vm.createContext(context);
  vm.runInContext(bundled, context);
  if (signedOut) {
    context.chrome = context.window.chrome = {
      runtime: {
        sendMessage(
          _id: string,
          request: { type: string },
          reply: (payload: unknown) => void,
        ) {
          if (request.type === "PING") return reply({ installed: true });
          if (request.type === "OPEN_SIGNIN_POPUP") return reply({ ok: true });
          if (request.type === "GET_USER_PROFILE") return reply(userData);
          throw new Error(`Unexpected extension message ${request.type}`);
        },
      },
    };
  } else {
    context.pricingTest.signIn();
  }
  return {
    context,
    events,
    fetch,
    pending,
    message,
    button,
    label,
    handlers,
    selectPlan,
    selectPack,
    poll: () => poll(),
    finishSignIn(tier = "free") {
      userData = {
        user: { id: "fixture-user", email: "fixture@example.com" },
        profile: {
          subscription_tier: tier,
          subscription_status: tier === "free" ? "free" : "active",
        },
      };
    },
  };
}

it.each(["focus", "poll"] as const)(
  "opens the latest paid plan once when sign-in is detected by %s",
  async (source) => {
    const f = fixture("success", true);
    await f.handlers.DOMContentLoaded();
    await f.selectPlan.starter();
    await f.selectPlan.pro();
    await f.poll();
    expect(f.fetch).not.toHaveBeenCalled();

    f.finishSignIn();
    const other = source === "focus" ? "poll" : "focus";
    const refresh = { focus: f.handlers.focus, poll: f.poll };
    await Promise.all([refresh[source](), refresh[other]()]);
    await f.handlers.focus();

    expect(f.fetch).toHaveBeenCalledTimes(1);
    expect(f.fetch.mock.calls[0][0]).toBe(
      "https://autolister.app/api/stripe/create-checkout",
    );
    expect(JSON.parse(f.fetch.mock.calls[0][1].body)).toMatchObject({
      tier: "pro",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      email: "fixture@example.com",
    });
    expect(f.context.window.location.href).toBe(
      "https://checkout.stripe.com/fixture",
    );
    expect(
      f.events.filter(({ event }) => event === "pricing_plan_click"),
    ).toHaveLength(2);
  },
);

it("keeps an existing subscriber on pricing after sign-in", async () => {
  const f = fixture("success", true);
  await f.handlers.DOMContentLoaded();
  await f.selectPlan.pro();
  f.finishSignIn("starter");
  await f.handlers.focus();
  await f.poll();
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.context.window.location.pathname).toBe("/pricing");
});

it("opens the latest credit pack once after an existing subscriber signs in", async () => {
  const f = fixture("success", true);
  await f.handlers.DOMContentLoaded();
  await f.selectPlan.pro();
  await f.selectPack.credits_20();
  await f.selectPack.credits_100();
  await f.poll();
  expect(f.fetch).not.toHaveBeenCalled();

  f.finishSignIn("starter");
  await Promise.all([f.handlers.focus(), f.poll()]);
  await f.handlers.focus();

  expect(f.fetch).toHaveBeenCalledTimes(1);
  expect(f.fetch.mock.calls[0][0]).toBe(
    "https://autolister.app/api/stripe/create-credit-checkout",
  );
  expect(JSON.parse(f.fetch.mock.calls[0][1].body)).toMatchObject({
    packId: "credits_100",
    email: "fixture@example.com",
  });
  expect(f.context.window.location.href).toBe(
    "https://checkout.stripe.com/fixture",
  );
  expect(f.pending.location.href).toBe("");
  expect(
    f.events.filter(({ event }) => event === "credit_pack_click"),
  ).toHaveLength(2);
});

it("sends the chosen one-time pack to checkout", async () => {
  const f = fixture();
  await f.context.pricingTest.credits("credits_100");
  expect(JSON.parse(f.fetch.mock.calls[0][1].body)).toMatchObject({
    packId: "credits_100",
    email: "fixture@example.com",
  });
});

it("shows a status in the new billing tab while waiting for Stripe", async () => {
  const f = fixture();
  const opening = f.context.pricingTest.portal();
  expect(f.pending.document.body.append).toHaveBeenCalledWith(f.message);
  expect(f.message.textContent).toBe("Opening billing…");
  expect(f.message.setAttribute).toHaveBeenCalledWith("role", "status");
  await opening;
});

it.each([true, false])(
  "opens the verified billing link or falls back for an older extension (%s)",
  async (supportsPortal) => {
    const f = fixture();
    const sessionUrl = "https://billing.stripe.com/p/session/fixture";
    const sendMessage = vi.fn((_id, _message, reply) =>
      reply(supportsPortal ? { url: sessionUrl } : null),
    );
    f.context.chrome = f.context.window.chrome = { runtime: { sendMessage } };
    await f.context.pricingTest.portal();
    expect(sendMessage).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        type: "GET_BILLING_PORTAL",
        email: "fixture@example.com",
      }),
      expect.any(Function),
    );
    if (supportsPortal) {
      expect(f.fetch).not.toHaveBeenCalled();
      expect(f.pending.location.href).toBe(sessionUrl);
    } else {
      expect(f.fetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/stripe/create-portal"),
        { method: "POST" },
      );
    }
  },
);

it.each(["subscription", "credits", "portal"])(
  "correlates %s completion without waiting for telemetry or repeating checkout",
  async (kind) => {
    const f = fixture();
    await f.context.pricingTest[kind]();
    const boundaries = f.events.filter(({ event }) =>
      /checkout_(start|opened)|billing_portal_(start|opened)/.test(event),
    );
    expect(boundaries).toHaveLength(2);
    const id = boundaries[0].properties.context.operationId;
    expect(id).toEqual(expect.any(String));
    expect(id.length).toBeGreaterThan(10);
    expect(boundaries[1].properties.context.operationId).toBe(id);
    expect(f.fetch).toHaveBeenCalledTimes(1);
    expect(f.pending.location.href).toBe("https://checkout.stripe.com/fixture");
    expect(f.button.disabled).toBe(false);
    await f.context.pricingTest[kind]();
    const starts = f.events.filter(({ event }) =>
      /^(checkout_start|billing_portal_start)$/.test(event),
    );
    expect(starts[1].properties.context.operationId).not.toBe(id);
  },
);

it.each(
  ["subscription", "credits", "portal"].flatMap((kind) =>
    ["network", "server", "invalid-json"].map((outcome) => [kind, outcome]),
  ),
)(
  "closes the %s tracking operation on %s failure and keeps retry controls available",
  async (kind, outcome) => {
    const f = fixture(outcome);
    await f.context.pricingTest[kind]();
    const start = f.events.find(({ event }) =>
      /^(checkout_start|billing_portal_start)$/.test(event),
    );
    const failure = f.events.find(({ event }) => event === "checkout_failed");
    expect(failure?.properties.context).toMatchObject({
      operationId: start?.properties.context.operationId,
      stage: "checkout_requested",
      checkoutKind: kind,
    });
    expect(failure?.properties.context.errorCode).toEqual(expect.any(String));
    expect(
      f.events.some(({ event }) =>
        /^(checkout_opened|billing_portal_opened)$/.test(event),
      ),
    ).toBe(false);
    expect(f.fetch).toHaveBeenCalledTimes(1);
    expect(f.pending.close).toHaveBeenCalledTimes(1);
    expect(f.button.disabled).toBe(false);
    expect(f.label.textContent).toBe("Buy credits");
  },
);
