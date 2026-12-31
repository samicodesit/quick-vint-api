import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, it } from "vitest";
import { SITE_EXTRA_COPY, SUPPORTED_SITE_LOCALES } from "../../i18n/site";
import { getBillingCopy } from "../../utils/billingDisplay";
import { extensionStoreUrl } from "../../utils/siteExtension";

// Run against a local build with mobile web, drafts, first draft and user models enabled,
// PUBLIC_SUPABASE_URL=https://drafts-test.supabase.co and a fixture anon key.
// All auth and API responses are fixtures. Never calls a production API.
const enabled = process.env.RUN_FIRST_USE_BROWSER_TESTS === "1";
const base = process.env.FIRST_USE_BASE_URL || "http://127.0.0.1:4332";
const output = process.env.FIRST_USE_BROWSER_OUTPUT;
let browser: any, expect: any, mobileDevice: any;
beforeAll(async () => {
  if (!enabled) return;
  if (new URL(base).hostname !== "127.0.0.1") throw new Error("Local QA only");
  const pw = createRequire(
    join(
      process.env.AUTOLISTER_EXTENSION_PATH ||
        "/home/mests/projects/quick-vint",
      "package.json",
    ),
  )("@playwright/test");
  expect = pw.expect;
  mobileDevice = pw.devices["Pixel 7"];
  browser = await pw.chromium.launch({ headless: true });
  if (output) await mkdir(output, { recursive: true });
});
afterAll(async () => browser?.close());

async function fixture(
  width = 390,
  invitationState = "dismissed",
  authenticated = true,
  modelReady = false,
  mobile = width < 768,
) {
  const context = await browser.newContext({
    ...(mobile ? mobileDevice : {}),
    viewport: { width, height: width < 768 ? 844 : 900 },
    locale: "en-GB",
    reducedMotion: "reduce",
  });
  const user = {
    id: "123e4567-e89b-42d3-a456-426614174000",
    email: "fixture@example.test",
    aud: "authenticated",
    role: "authenticated",
    app_metadata: { provider: "email" },
    user_metadata: {},
    created_at: "2026-10-19T10:00:00Z",
  };
  const encode = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const session = {
    access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 36000, role: "authenticated" })}.fixture`,
    refresh_token: "fixture-refresh",
    expires_in: 36000,
    expires_at: Math.floor(Date.now() / 1000) + 36000,
    token_type: "bearer",
    user,
  };
  if (authenticated)
    await context.addInitScript((s: any) => {
      localStorage.setItem("sb-drafts-test-auth-token", JSON.stringify(s));
    }, session);
  const creates: unknown[] = [];
  let modelEnabled = modelReady;
  let creating = false;
  let credits = 1;
  await context.route("**/*", async (route: any) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.hostname === "drafts-test.supabase.co")
      return route.fulfill({
        json:
          url.pathname === "/auth/v1/user"
            ? user
            : url.pathname === "/auth/v1/verify"
              ? session
              : {},
      });
    if (url.origin !== base) return route.abort();
    if (url.pathname === "/api/auth/magic-link")
      return route.fulfill({ json: { success: true } });
    if (
      url.pathname === "/api/user/model" ||
      url.pathname === "/api/guest-model"
    ) {
      const body = req.method() === "GET" ? null : req.postDataJSON();
      if (body?.action === "create") {
        creates.push(body);
        creating = true;
      }
      if (req.method() === "PATCH" || body?.action === "enable")
        modelEnabled = body.enabled;
      const claimed = body?.action === "invite" && invitationState === "unseen";
      if (claimed) invitationState = "seen";
      if (body?.action === "dismiss") invitationState = "dismissed";
      return route.fulfill({
        json: {
          model: creating
            ? { state: "running" }
            : modelReady
              ? { state: "ready", imageUrl: "/images/user-model-male.webp" }
              : null,
          enabled: modelEnabled,
          invitationState,
          claimed,
        },
      });
    }
    if (url.pathname === "/api/user/usage")
      return route.fulfill({
        json: {
          plan: { tier: "free", status: "active", isPaid: false },
          canGenerate: true,
          remaining: { freeGenerations: 1, generations: credits, minute: 10 },
        },
      });
    if (url.pathname === "/api/drafts")
      return route.fulfill({
        json: { drafts: [], imports: [], nextCursor: null },
      });
    if (url.pathname.startsWith("/api/"))
      return route.fulfill({ json: { ok: true } });
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  return {
    context,
    page,
    creates,
    errors,
    finishModel: () => {
      modelEnabled = modelReady = true;
      creating = false;
    },
    setCredits: (value: number) => {
      credits = value;
    },
  };
}

it.skipIf(!enabled).each([390, 1365])(
  "shows the model photo hint through the web workspace at %i px",
  async (width) => {
    const { context, page, errors } = await fixture(
      width,
      "created",
      true,
      true,
    );
    try {
      await page.goto(base + "/app");
      await page.locator("[data-model-compact]").click();
      const hint = page.locator(".um-preview-hint");
      await expect(hint).toHaveText(
        "Your model will wear your items in future listing photos.",
      );
      await expect(hint.locator("svg")).toBeVisible();
      await expect(page.locator(".um-preview")).toBeVisible();
      if (output) {
        const size = width < 768 ? "mobile" : "desktop";
        await hint.evaluate(
          (el: HTMLElement) => (el.style.visibility = "hidden"),
        );
        await page.screenshot({ path: `${output}/web-before-${size}.png` });
        await hint.evaluate((el: HTMLElement) => (el.style.visibility = ""));
        await expect(hint).toBeVisible();
        await page.waitForTimeout(250);
        await page.screenshot({ path: `${output}/web-after-${size}.png` });
      }
      if (width === 390) {
        for (const locale of [
          "en",
          "fr",
          "de",
          "nl",
          "es",
          "it",
          "pl",
          "pt",
          "cz",
          "da",
          "el",
          "hr",
          "fi",
          "hu",
          "lt",
          "ro",
          "sk",
          "sv",
        ]) {
          const value = await page.evaluate((code: string) => {
            const copy = (window as any).AutoListerModelCopy;
            copy.setLocale(code);
            return copy.text(
              "Your model will wear your items in future listing photos.",
            );
          }, locale);
          expect(value).toBeTruthy();
          if (locale !== "en")
            expect(value).not.toBe(
              "Your model will wear your items in future listing photos.",
            );
          await hint
            .locator("span")
            .evaluate(
              (el: HTMLElement, text: string) => (el.textContent = text),
              value,
            );
          const fits = await hint.evaluate(
            (el: HTMLElement) => el.scrollWidth <= el.clientWidth,
          );
          expect(fits, locale).toBe(true);
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  },
  30000,
);

it.skipIf(!enabled)(
  "opens the web app from every mobile pricing menu",
  async () => {
    const { context, page } = await fixture();
    try {
      for (const locale of SUPPORTED_SITE_LOCALES) {
        await page.goto(
          base + (locale === "en" ? "" : "/" + locale) + "/pricing",
        );
        const pricing = SITE_EXTRA_COPY[locale].pricing;
        const billing = getBillingCopy(locale);
        const section = page.locator(".seller-pricing");
        await expect(section).not.toContainText(
          "5 " + pricing.lifetimeListings,
        );
        const free = section.getByRole("link", {
          name: pricing.freePlanCta,
          exact: true,
        });
        await expect(free).toHaveAttribute(
          "href",
          "/app?ref=pricing_free_web&lang=" + locale,
        );
        await expect(free).toHaveAttribute("data-track-event", "web_app_click");
        await expect(free).toHaveAttribute(
          "data-track-context",
          "pricing_free_web",
        );
        for (const [tier, credits] of [
          ["starter", "25"],
          ["pro", "250"],
        ]) {
          await expect(
            section.locator(`[value="${tier}"] .al-label .al-detail`),
          ).toHaveText(
            billing.creditCount.replace("{credits}", credits) +
              billing.perMonth,
          );
        }
        await page.addStyleTag({
          content: "astro-dev-toolbar{display:none!important}",
        });
        await page.locator("#mobile-menu-toggle").tap();
        const primary = page.locator('[data-track-context="nav_mobile"]');
        await expect(primary).toHaveAttribute(
          "href",
          new RegExp("^/app\\?ref=nav_mobile_" + locale),
        );
        await expect(primary).toHaveAttribute(
          "data-track-event",
          "web_app_click",
        );
        await expect(primary).not.toHaveAttribute("target", "_blank");
        await expect(
          page.locator('[data-track-context="nav_mobile_extension"]'),
        ).toHaveCount(0);
        if (locale === "de" && output)
          await page.screenshot({ path: `${output}/pricing-after-mobile.png` });
        await expect(
          page.locator("#mobile-menu .home-route-extension:visible"),
        ).toHaveCount(0);
        await primary.tap();
        await page.waitForURL(/\/app\/?\?ref=nav_mobile_/);
      }
    } finally {
      await context.close();
    }
  },
  90000,
);

it.skipIf(!enabled)(
  "routes the free pricing link to the tracked Chrome listing in every desktop locale",
  async () => {
    const { context, page } = await fixture(1366, "dismissed", false);
    try {
      for (const locale of SUPPORTED_SITE_LOCALES) {
        const path = (locale === "en" ? "" : "/" + locale) + "/pricing";
        await page.goto(base + path + "?utm_source=google&utm_campaign=seller");
        const free = page.locator(".seller-pricing").getByRole("link", {
          name: SITE_EXTRA_COPY[locale].pricing.freePlanCta,
          exact: true,
        });
        await expect(free).toHaveAttribute("data-track-bound", "true");
        await expect(free).toHaveAttribute("target", "_blank");
        await expect(free).toHaveAttribute(
          "data-track-event",
          "chrome_store_click",
        );
        await expect(free).toHaveAttribute(
          "data-track-context",
          "pricing_free_extension",
        );
        const url = new URL(await free.getAttribute("href"));
        expect(url.origin + url.pathname).toBe(extensionStoreUrl);
        expect(url.searchParams.get("utm_source")).toBe("google");
        expect(url.searchParams.get("utm_campaign")).toBe("seller");
        expect(url.searchParams.get("utm_content")).toBe(
          "pricing_free_extension",
        );
      }
    } finally {
      await context.close();
    }
  },
  90000,
);

it.skipIf(!enabled)(
  "opens item photos directly without an automatic model invitation",
  async () => {
    const { context, page, creates } = await fixture(390, "unseen");
    try {
      await page.goto(base + "/app");
      await page.addStyleTag({
        content: "astro-dev-toolbar{display:none!important}",
      });
      await expect(page.locator("dialog.um-modal")).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Add item", exact: true }),
      ).toBeVisible();
      await expect(
        page
          .getByText("Choose photos", { exact: true })
          .filter({ visible: true }),
      ).toBeVisible();
      expect(creates).toEqual([]);
    } finally {
      await context.close();
    }
  },
  30000,
);

it.skipIf(!enabled).each([false, true])(
  "opens sign-in directly and ignores automatic pending model setup (%s)",
  async (pending) => {
    const { context, page, creates } = await fixture(390, "unseen", false);
    try {
      await page.goto(base + "/app?signin=1");
      await page.addStyleTag({
        content: "astro-dev-toolbar{display:none!important}",
      });
      await expect(page.locator('[data-mobile-web="auth-card"]')).toBeVisible();
      await expect(page.locator("[data-style-setup],.um-preauth")).toHaveCount(
        0,
      );
      if (pending)
        await page.evaluate(() =>
          localStorage.setItem(
            "autolister:pending-model:v1",
            JSON.stringify({
              preferences: {
                gender: "male",
                hair: "brown",
                build: "slim",
                skinTone: "tone_2",
                heightCm: 183,
              },
            }),
          ),
        );
      await page.fill("#mobile-email", "fixture@example.test");
      await page.locator('[data-mobile-web="email-form"] button').click();
      await page.fill("#mobile-otp", "123456");
      await page.locator('[data-mobile-web="verify-code"]').click();
      const entry = page.locator("[data-model-compact]");
      await expect(entry).toBeVisible();
      await expect(page.locator("dialog.um-modal")).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Add item", exact: true }),
      ).toBeVisible();
      expect(creates).toEqual([]);
    } finally {
      await context.close();
    }
  },
  30000,
);

it.skipIf(!enabled).each([390, 1365])(
  "retains unfinished choices across modal and settings at %i px, without creating a model",
  async (width) => {
    const { context, page, creates, errors } = await fixture(width);
    const size = width < 768 ? "mobile" : "desktop";
    try {
      await page.goto(base + "/app");
      await page.addStyleTag({
        content: "astro-dev-toolbar{display:none!important}",
      });
      const entry = page.locator("[data-model-compact]");
      await expect(entry).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Add item", exact: true }),
      ).toBeVisible();
      if (output)
        await page.screenshot({ path: `${output}/first-item-${size}.png` });
      await entry.click();
      const choice = (group: string, value: string) =>
        page.locator(`.um-view input[name="model-${group}"][value="${value}"]`);
      await choice("gender", "female").check();
      await choice("hair", "red").check();
      await page.locator('.um-view input[type="number"]').fill("178");
      await choice("build", "average").check();
      await choice("skinTone", "tone_3").check();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await entry.click();
      await expect(choice("gender", "female")).toBeChecked();
      await expect(choice("hair", "red")).toBeChecked();
      await expect(choice("build", "average")).toBeChecked();
      await expect(choice("skinTone", "tone_3")).toBeChecked();
      await expect(page.locator('.um-view input[type="number"]')).toHaveValue(
        "178",
      );
      await expect(
        page.getByRole("button", {
          name: "Create and enable",
          exact: true,
        }),
      ).toBeVisible();
      if (output)
        await page.screenshot({ path: `${output}/model-after-${size}.png` });
      await page.keyboard.press("Escape");
      await page.locator("[data-draft-global-trigger]").click();
      await page.locator("#draft-global-dialog [data-user-model-open]").click();
      await expect(choice("hair", "red")).toBeChecked();
      await choice("hair", "black").check();
      await page
        .getByRole("button", { name: "Back to settings", exact: true })
        .click();
      await expect(page.locator("#draft-global-dialog h3")).toHaveText(
        "Listing settings",
      );
      await expect(page.locator("#draft-global-dialog h3")).toBeVisible();
      if (output)
        await page.screenshot({
          path: `${output}/settings-return-${size}.png`,
        });
      await page
        .locator('#draft-global-dialog [aria-label="Close settings"]')
        .click();
      await entry.click();
      await expect(choice("hair", "black")).toBeChecked();
      if (width === 390) {
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Account menu" }).click();
        await page.locator('[data-mobile-web="sign-out"]').click();
        await page.fill("#mobile-email", "fixture@example.test");
        await page.locator('[data-mobile-web="email-form"] button').click();
        await page.fill("#mobile-otp", "123456");
        await page.locator('[data-mobile-web="verify-code"]').click();
        await expect(entry).toBeVisible();
        await entry.click();
        await expect(
          page.locator('.um-view input[name^="model-"]:checked'),
        ).toHaveCount(0);
        await expect(page.locator('.um-view input[type="number"]')).toHaveValue(
          "170",
        );
      }
      expect(creates).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  },
  60000,
);

it.skipIf(!enabled)(
  "lets a guest skip setup, create a personal model and still choose text only",
  async () => {
    const { context, page, creates, finishModel, errors } = await fixture(
      390,
      "unseen",
      false,
    );
    try {
      await page.goto(base + "/app");
      await page
        .locator(".photo-first-library input")
        .setInputFiles("public/images/user-model-female.webp");
      const model = page.getByRole("switch", {
        name: "AI model photo (optional)",
      });
      await expect(model).toHaveAttribute("aria-checked", "false");
      await model.tap();
      const dialog = page.locator("dialog.um-modal");
      await expect(dialog.locator(".um-form")).toBeVisible();
      await dialog.getByRole("button", { name: "Skip for now" }).tap();
      await expect(model).toBeFocused();
      await expect(model).toHaveAttribute("aria-checked", "false");
      await expect(
        page.getByRole("button", { name: "Generate draft" }),
      ).toBeEnabled();
      await expect(page.locator("#mobile-email")).toBeHidden();
      expect(creates).toEqual([]);
      await model.press("Space");
      for (const [group, value] of Object.entries({
        gender: "male",
        hair: "brown",
        build: "average",
        skinTone: "tone_3",
      })) {
        await dialog
          .locator(`input[name="model-${group}"][value="${value}"]`)
          .check();
      }
      await dialog.getByRole("button", { name: "Create and enable" }).tap();
      await expect(dialog.locator(".um-pending")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator("[data-photo-first-generate]")).toBeEnabled();
      await expect(
        page.locator(".photo-first-model [role=switch]"),
      ).toHaveAttribute("aria-checked", "false");
      finishModel();
      await expect(model).toHaveAttribute("aria-checked", "true", {
        timeout: 10000,
      });
      await page.locator("[data-guest-preview]").click();
      await expect(dialog.locator(".um-preview")).toBeVisible();
      await page.keyboard.press("Escape");
      await model.press("Space");
      await expect(model).toHaveAttribute("aria-checked", "false");
      expect(creates).toHaveLength(1);
      expect(creates[0]).toMatchObject({ preferences: { gender: "male" } });
      await expect(page.locator("#mobile-email")).toBeHidden();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  },
  30000,
);

it.skipIf(!enabled)(
  "allows a signed-in seller to create a personal model before generation",
  async () => {
    const { context, page, creates, errors, finishModel } = await fixture(
      390,
      "unseen",
      true,
    );
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/user/model", async (route: any) => {
      if (
        route.request().method() === "POST" &&
        route.request().postDataJSON().action === "create"
      )
        await pending;
      await route.fallback();
    });
    const charges: string[] = [];
    page.on("request", (req: any) => {
      if (/\/api\/(generate|first-draft)(\?|$)/.test(req.url()))
        charges.push(req.url());
    });
    try {
      await page.goto(base + "/app");
      await page
        .locator('[data-draft-input="item"]')
        .first()
        .setInputFiles("public/images/user-model-female.webp");
      await page.locator("[data-model-details]").click();
      const dialog = page.locator("dialog.um-modal");
      await expect(dialog.locator(".um-form")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator("[data-model-details]")).toContainText(
        "Create for free",
      );
      await expect(page.locator("[data-back-option]")).toBeHidden();
      await expect(
        page.locator('[data-draft-action="generate"]'),
      ).toBeEnabled();
      expect(creates).toEqual([]);
      const toggle = page.locator("[data-model-switch]");
      await toggle.tap();
      for (const [group, value] of Object.entries({
        gender: "female",
        hair: "brown",
        build: "average",
        skinTone: "tone_3",
      })) {
        await dialog
          .locator(`input[name="model-${group}"][value="${value}"]`)
          .check();
      }
      await dialog.getByRole("button", { name: "Create and enable" }).tap();
      await page.keyboard.press("Escape");
      const generate = page.locator('[data-draft-action="generate"]');
      await expect(generate).toBeDisabled();
      await expect(page.locator("[data-model-details]")).toContainText(
        "Creating your model",
      );
      release();
      await expect.poll(() => creates.length).toBe(1);
      await expect(page.locator("[data-draft-model]")).toHaveAttribute(
        "aria-busy",
        "false",
      );
      await expect(generate).toBeDisabled();
      finishModel();
      await expect(generate).toBeEnabled({ timeout: 10000 });
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("[data-back-photo]")).toBeDisabled();
      expect(creates).toHaveLength(1);
      expect(charges).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  },
  30000,
);

it.skipIf(!enabled).each([1, 2])(
  "groups model and back controls and clears paid consent on disable with %i credit(s)",
  async (credits) => {
    const { context, page, errors, setCredits } = await fixture(
      credits === 1 ? 390 : 1280,
      "created",
      true,
      true,
    );
    setCredits(credits);
    try {
      await page.goto(base + "/app");
      await page
        .getByRole("heading", { name: "Add item", exact: true })
        .waitFor();
      await page
        .locator('[data-draft-input="item"]')
        .first()
        .setInputFiles("public/images/user-model-female.webp");
      const button = page.locator('[data-draft-action="generate"]');
      const back = page.locator("[data-back-photo]");
      const toggle = page.locator("[data-model-switch]");
      await expect(button).toContainText("1 credit");
      await expect(back).toBeVisible();
      await expect(back).not.toBeChecked();
      const switchBox = await toggle.boundingBox();
      const checkBox = await back.boundingBox();
      const generateBox = await button.boundingBox();
      expect(switchBox.y).toBeGreaterThanOrEqual(
        generateBox.y + generateBox.height,
      );
      expect(checkBox.x).toBeGreaterThan(switchBox.x + switchBox.width);
      expect(
        Math.abs(
          checkBox.y + checkBox.height / 2 - switchBox.y - switchBox.height / 2,
        ),
      ).toBeLessThan(3);
      if (credits === 1) {
        await expect(back).toBeDisabled();
        await expect(page.locator("#draft-back-hint")).toContainText(
          "2 credits",
        );
      } else {
        await back.check();
        await expect(button).toContainText("2 credits");
      }
      await toggle.press("Space");
      await expect(back).toBeHidden();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(button).toContainText("1 credit");
      await toggle.click();
      await expect(back).toBeVisible();
      await expect(back).not.toBeChecked();
      await expect(button).toContainText("1 credit");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  },
  30000,
);
