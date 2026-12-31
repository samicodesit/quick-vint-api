import vm from "node:vm";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";

async function storeDestination(
  page: string,
  href: string,
  onReady?: (event: Event) => void,
) {
  const { outputFiles } = await build({
    entryPoints: ["src/scripts/analytics.js"],
    bundle: true,
    format: "iife",
    write: false,
  });
  const link = { href, dataset: { trackContext: "home_hero_primary" } };
  vm.runInNewContext(outputFiles[0].text, {
    URL,
    URLSearchParams,
    Event,
    addEventListener() {},
    setInterval() {},
    window: { location: new URL(page), addEventListener() {} },
    document: {
      querySelectorAll: (selector: string) =>
        selector === "a[href]" ? [link] : [],
      addEventListener() {},
      dispatchEvent(event: Event) {
        onReady?.(event);
      },
    },
  });
  return new URL(link.href);
}

it("notifies the installed extension bridge after first-touch capture without a customer action", async () => {
  const ready: Event[] = [];
  await storeDestination(
    "https://autolister.app/?utm_source=tiktok",
    "https://example.com/",
    (event) => ready.push(event),
  );
  expect(ready.map((event) => event.type)).toContain(
    "autolister:attribution-ready",
  );
});

async function returnFromStore(page: string, referrer = "") {
  const { outputFiles } = await build({
    entryPoints: ["src/scripts/analytics.js"],
    bundle: true,
    format: "iife",
    write: false,
  });
  const location = new URL(page);
  const handlers: Record<string, () => Promise<void>> = {};
  const link = {
    dataset: { trackEvent: "chrome_store_click" },
    addEventListener(name: string, fn: () => Promise<void>) {
      handlers[name] = fn;
    },
  };
  const browser: Record<string, any> = {
    location,
    addEventListener: link.addEventListener,
    removeEventListener(name: string) {
      delete handlers[name];
    },
  };
  vm.runInNewContext(outputFiles[0].text, {
    location,
    URL,
    URLSearchParams,
    Event,
    window: browser,
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {},
    },
    document: {
      referrer,
      querySelectorAll: (selector: string) =>
        selector === "[data-track-event]" ? [link] : [],
      addEventListener() {},
    },
  });
  await handlers.click();
  await handlers.focus();
  const sendMessage = vi.fn(async () => ({ ok: true }));
  browser.chrome = { runtime: { sendMessage } };
  await handlers.focus();
  expect(handlers.focus).toBeUndefined();
  return sendMessage;
}

it("hands source fields to a newly installed extension on return from the store", async () => {
  const sendMessage = await returnFromStore(
    "https://autolister.app/?utm_source=google&utm_campaign=seller&gclid=private",
  );
  expect(sendMessage).toHaveBeenCalledWith("mommklhpammnlojjobejddmidmdcalcl", {
    type: "CAPTURE_ATTRIBUTION",
    attribution: {
      source: "google",
      medium: "search",
      campaign: "seller",
      content: null,
      referrerHost: null,
      capturedAt: expect.any(String),
    },
  });
});

it.each([
  ["/", 1],
  ["/pl/pricing", 89],
] as const)(
  "hands off only the Google page ID for %s on store return",
  async (path, landingPageId) => {
    const sendMessage = await returnFromStore(
      `https://autolister.app${path}?q=private#token`,
      "https://www.google.com/search?q=private",
    );
    expect(sendMessage).toHaveBeenCalledWith(
      "mommklhpammnlojjobejddmidmdcalcl",
      {
        type: "CAPTURE_ATTRIBUTION",
        attribution: {
          source: "google",
          medium: "search",
          campaign: null,
          content: null,
          capturedAt: expect.any(String),
          referrerHost: "www.google.com",
          landingPageId,
        },
      },
    );
  },
);

it("preserves paid acquisition tags when opening the store from a campaign landing page", async () => {
  const result = await storeDestination(
    "https://autolister.app/?utm_source=google&utm_medium=cpc&utm_campaign=seller_search_uk_sep2026&utm_term=listing&gclid=private-click-id",
    "https://chromewebstore.google.com/detail/autolister/id?utm_source=autolister_site&utm_medium=website&utm_campaign=website_cta&utm_content=home_hero_primary",
  );
  expect(result.searchParams.get("utm_source")).toBe("google");
  expect(result.searchParams.get("utm_medium")).toBe("cpc");
  expect(result.searchParams.get("utm_campaign")).toBe(
    "seller_search_uk_sep2026",
  );
  expect(result.searchParams.get("utm_term")).toBe("listing");
  expect(result.searchParams.get("utm_content")).toBe("home_hero_primary");
  expect(result.searchParams.has("gclid")).toBe(false);
});

it("keeps the website fallback for untagged visits", async () => {
  const result = await storeDestination(
    "https://autolister.app/",
    "https://chromewebstore.google.com/detail/autolister/id",
  );
  expect(result.searchParams.get("utm_source")).toBe("autolister_site");
  expect(result.searchParams.get("utm_content")).toBe("home_hero_primary");
});
it("enters the app within one local queue frame when telemetry is stalled", async () => {
  const { outputFiles } = await build({
    entryPoints: ["src/scripts/analytics.js"],
    bundle: true,
    format: "iife",
    write: false,
  });
  class Anchor {
    href = "https://autolister.app/app";
    target = "";
    dataset = { trackEvent: "web_app_click" };
    clickHandler: any;
    addEventListener(_event: string, handler: any) {
      this.clickHandler = handler;
    }
  }
  const anchor = new Anchor();
  const destination = new URL("https://autolister.app/") as URL & {
    assign: ReturnType<typeof vi.fn>;
  };
  destination.assign = vi.fn();
  const scope: any = {
    URL,
    URLSearchParams,
    Event,
    Promise,
    setTimeout,
    clearTimeout,
    HTMLAnchorElement: Anchor,
    addEventListener() {},
    setInterval() {},
    window: {
      location: destination,
      addEventListener() {},
    },
    document: {
      querySelectorAll: (selector: string) =>
        selector === "[data-track-event]" ? [anchor] : [],
      addEventListener() {},
    },
  };
  vm.runInNewContext(outputFiles[0].text, scope);
  scope.AutoListerWebsiteTelemetry.track = () => new Promise(() => {});
  const preventDefault = vi.fn();
  anchor.clickHandler({ button: 0, preventDefault });
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(destination.assign).toHaveBeenCalledWith(anchor.href);
});

it("does not retag unrelated destinations or explicit non-website campaigns", async () => {
  for (const href of [
    "https://example.com/?target=chromewebstore.google.com",
    "https://chromewebstore.google.com/detail/autolister/id?utm_source=uninstall_page&utm_campaign=winback",
  ]) {
    const result = await storeDestination(
      "https://autolister.app/?utm_source=google&utm_medium=cpc",
      href,
    );
    expect(result.href).toBe(href);
  }
});
