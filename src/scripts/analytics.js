import "../../public/telemetry-registry.js";
import "../../public/telemetry-core.js";
import "../../public/telemetry-client.js";
import "../../public/telemetry-website.js";
import { visitSource } from "./visitSource";
import { captureFirstTouch } from "./attribution.js";
import { getWebAnalyticsContext } from "./webAnalyticsContext";
const KNOWN_UTM_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
];

const firstTouch = captureFirstTouch();
// Wake the isolated extension bridge if site capture finished after its first
// read. The event carries no data; the bridge reads only the first-touch key.
if (typeof document.dispatchEvent === "function") {
  document.dispatchEvent(new Event("autolister:attribution-ready"));
}

// Chrome does not inject the attribution bridge into a tab that was already
// open at install. Include the validated numeric page ID, never the URL.
async function handOffFirstTouch() {
  if (!window.chrome?.runtime?.sendMessage) return;
  const { source, medium, campaign, content, capturedAt, referrerHost } =
    firstTouch;
  try {
    const result = await window.chrome.runtime.sendMessage(
      "mommklhpammnlojjobejddmidmdcalcl",
      {
        type: "CAPTURE_ATTRIBUTION",
        attribution: {
          source,
          medium,
          campaign,
          content,
          capturedAt,
          referrerHost,
          ...(firstTouch.landingPageId !== undefined
            ? { landingPageId: firstTouch.landingPageId }
            : {}),
        },
      },
    );
    if (result?.ok) window.removeEventListener("focus", handOffFirstTouch);
  } catch {
    // Installation may still be in progress. Retry on the next return.
  }
}

function getUtmParams() {
  const params = new URLSearchParams(window.location.search);
  return KNOWN_UTM_KEYS.reduce((utm, key) => {
    const value = params.get(key);
    if (value) utm[key] = value;
    return utm;
  }, {});
}

function trackEventUnsafe(event, properties) {
  if (!event) return;

  const payload = {
    event,
    source: "website",
    page: window.location.pathname,
    utm: getUtmParams(),
    ...properties,
  };

  if (
    ["web_app_click", "chrome_store_click", "home_hero_exposure"].includes(
      event,
    )
  ) {
    payload.context = {
      ...(typeof payload.context === "object"
        ? payload.context
        : { source: payload.context }),
      ...getWebAnalyticsContext(),
    };
  }
  if (typeof window.gtag === "function") {
    const name =
      event === "home_hero_exposure" && payload.context?.source === "blog_entry"
        ? "blog_redesign_exposure"
        : event;
    window.gtag("event", name, payload);
  }

  return globalThis.AutoListerWebsiteTelemetry.track(event, payload);
}

export function trackEvent(event, properties = {}) {
  try {
    if (firstTouch && event === "chrome_store_click")
      window.addEventListener("focus", handOffFirstTouch);
    return trackEventUnsafe(event, properties);
  } catch {
    // Analytics must not block store or app navigation.
  }
}

function appendUtmToChromeLink(link) {
  const url = new URL(link.href);
  if (url.hostname !== "chromewebstore.google.com") return;

  const incoming = getUtmParams();
  const existingSource = url.searchParams.get("utm_source");
  if (
    incoming.utm_source &&
    (!existingSource || existingSource === "autolister_site")
  ) {
    // Preserve the acquisition campaign at the store boundary. Keep content
    // as the CTA label so store reports can still distinguish placements.
    for (const key of KNOWN_UTM_KEYS.filter((key) => key !== "utm_content")) {
      url.searchParams.delete(key);
      if (incoming[key]) url.searchParams.set(key, incoming[key]);
    }
    if (!url.searchParams.has("utm_content")) {
      url.searchParams.set(
        "utm_content",
        link.dataset.trackContext || "site_cta",
      );
    }
  }
  if (!url.searchParams.has("utm_source")) {
    url.searchParams.set("utm_source", "autolister_site");
    url.searchParams.set("utm_medium", "website");
    url.searchParams.set("utm_campaign", "website_cta");
    url.searchParams.set(
      "utm_content",
      link.dataset.trackContext || "site_cta",
    );
  }
  link.href = url.toString();
}

function bindTrackedClicks() {
  document.querySelectorAll("a[href]").forEach(appendUtmToChromeLink);
  document.querySelectorAll("[data-track-event]").forEach((element) => {
    if (element.dataset.trackBound === "true") return;
    element.dataset.trackBound = "true";
    element.addEventListener("click", (click) => {
      const context = element.dataset.trackCopyVersion
        ? {
            source: element.dataset.trackContext || null,
            heroCopyVersion: element.dataset.trackCopyVersion,
          }
        : element.dataset.trackContext || null;

      const queued = trackEvent(element.dataset.trackEvent, {
        context,
        plan: element.dataset.trackPlan || null,
      });
      if (
        element.dataset.trackEvent === "web_app_click" &&
        element instanceof HTMLAnchorElement &&
        click.button === 0 &&
        !click.ctrlKey &&
        !click.metaKey &&
        !click.shiftKey &&
        !click.altKey &&
        element.target !== "_blank"
      ) {
        click.preventDefault();
        // Give the existing local queue at most one frame to commit. Never
        // wait for delivery or leave entry blocked by unavailable storage.
        void Promise.race([
          Promise.resolve(queued),
          new Promise((resolve) => setTimeout(resolve, 16)),
        ]).finally(() => window.location.assign(element.href));
      }
    });
  });
}

// One event per visible public document. The app already emits web_app_view.
function recordPublicView() {
  try {
    const path = window.location.pathname;
    if (
      !/^\/[a-z0-9_\/-]*$/i.test(path) ||
      path.length > 180 ||
      /\/(admin|app|auth|withdraw|customer-usage|billing-terms|uninstall|success|cancel|checkout|phone-upload)(\/|$)/i.test(
        path,
      )
    )
      return;
    if (document.visibilityState === "hidden") {
      document.addEventListener("visibilitychange", recordPublicView, {
        once: true,
      });
      return;
    }
    void globalThis.AutoListerWebsiteTelemetry.track("site_page_view", {
      source: "website",
      page: path,
      context: { ...getWebAnalyticsContext(), visitSource: visitSource() },
    });
  } catch {
    // Navigation and controls must work without storage.
  }
}
bindTrackedClicks();
recordPublicView();
document.addEventListener("astro:page-load", bindTrackedClicks);
