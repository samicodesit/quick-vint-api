import assert from "node:assert/strict";

process.env.DRAFT_BROWSER_HARNESS_ONLY = "1";
process.env.DRAFT_BROWSER_SIGNED_OUT = "1";
const { reviewJourney: fixture } =
  await import("./test-local-browser-drafts.mjs");
const { browser, context, page, settled, stats } = fixture;
const base = process.env.DRAFT_BROWSER_URL || "http://127.0.0.1:4331";
const mobile = process.env.DRAFT_BROWSER_WEBKIT === "1";
const output = process.env.DRAFT_BROWSER_OUTPUT;
const checkoutEmail = "seller@example.test";
const id = "123e4567-e89b-42d3-a456-426614174023";
const requestId = "123e4567-e89b-42d3-a456-426614174024";
const pendingKey = "autolister:guest-pack:pending:v1";
const sessionId = "cs_test_checkout123";
const user = {
  id,
  aud: "authenticated",
  role: "authenticated",
  is_anonymous: true,
  app_metadata: {},
  user_metadata: {},
  created_at: new Date().toISOString(),
};
const encode = (data) =>
  Buffer.from(JSON.stringify(data)).toString("base64url");
const session = {
  user,
  expires_in: 3600,
  token_type: "bearer",
  refresh_token: "fixture-refresh",
  access_token:
    encode({ alg: "HS256", typ: "JWT" }) +
    "." +
    encode({
      sub: id,
      exp: Math.floor(Date.now() / 1000) + 3600,
      role: "authenticated",
    }) +
    ".fixture",
};
const q = (name) => page.locator('[data-mobile-web="' + name + '"]');
const press = (target) => (mobile ? target.tap() : target.click());
const claims = [];
let wrongAccount = false;
let awaitingWebhook = false;
const capture = async (label) => {
  await settled();
  if (output)
    await page.screenshot({
      path:
        output + "/" + label + "-" + (mobile ? "mobile" : "desktop") + ".png",
      animations: "disabled",
    });
};
try {
  await context.route("https://drafts-test.supabase.co/auth/v1/signup*", (r) =>
    r.fulfill({ json: session }),
  );
  await context.route("https://drafts-test.supabase.co/auth/v1/user", (r) =>
    r.fulfill({ json: user }),
  );
  await context.route("**/api/stripe/guest-checkout", (r) => {
    const body = r.request().postDataJSON();
    if (body.action === "status")
      return r.fulfill({
        json: { paid: !awaitingWebhook, expired: false, claimed: false },
      });
    claims.push(body);
    if (wrongAccount)
      return r.fulfill({ status: 403, json: { code: "email_mismatch" } });
    return r.fulfill({ json: { claimed: true, checkoutEmail } });
  });
  await context.route("**/api/user/usage*", (r) =>
    r.fulfill({
      json: {
        plan: { tier: "pro", status: "active", isPaid: true },
        canGenerate: true,
        limits: { daily: null, monthly: 250 },
        remaining: { daily: null, monthly: 250, packCredits: 0 },
      },
    }),
  );
  await context.addInitScript(
    ({ pendingKey, requestId, sessionId }) => {
      if (!location.search.includes("guest_pack=")) return;
      sessionStorage.setItem(
        pendingKey,
        JSON.stringify({
          id: "pro",
          mode: "monthly",
          requestId,
          sessionId,
          deviceKey: "a".repeat(64),
        }),
      );
    },
    { pendingKey, requestId, sessionId },
  );
  await page.goto(base + "/app?checkout=success&guest_pack=" + requestId);
  await q("profile-menu-trigger").waitFor();
  await press(q("profile-menu-trigger"));
  await q("manage-billing").waitFor();
  await capture("account");
  assert.equal(await q("auth-card").isVisible(), false);
  assert.equal(await q("account-plan").textContent(), "Pro");
  assert.equal(
    await q("account-email").textContent({ timeout: 1000 }),
    checkoutEmail,
  );
  assert.equal(
    await page.evaluate((k) => sessionStorage.getItem(k), pendingKey),
    null,
  );
  await press(q("close-account"));
  await q("profile-menu").waitFor({ state: "hidden" });
  await q("profile-menu-trigger").focus();
  await page.keyboard.press("Enter");
  await q("profile-menu").waitFor();
  await page.keyboard.press("Escape");
  await q("profile-menu").waitFor({ state: "hidden" });
  assert.equal(
    await q("profile-menu-trigger").evaluate(
      (el) => el === document.activeElement,
    ),
    true,
  );
  await page.waitForLoadState("networkidle");
  await page.reload();
  await press(q("profile-menu-trigger"));
  assert.equal(await q("account-email").textContent(), checkoutEmail);
  assert.deepEqual(claims, [
    { action: "claim", sessionId, deviceKey: "a".repeat(64) },
  ]);
  await press(q("manage-billing"));
  const email = page.locator("#mobile-email");
  await email.waitFor();
  assert.equal(await email.inputValue(), checkoutEmail);
  assert.equal(
    await email.evaluate((el) => el === document.activeElement),
    false,
  );
  assert.equal(page.url().includes(checkoutEmail), false);
  await capture("manage");
  await page.reload();
  await email.waitFor();
  assert.equal(await email.inputValue(), "");
  await capture("sign-in");
  const setAccount = (address) =>
    page.evaluate(
      ({ session, address }) => {
        localStorage.setItem(
          "sb-drafts-test-auth-token",
          JSON.stringify({
            ...session,
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: {
              ...session.user,
              id: "123e4567-e89b-42d3-a456-426614174099",
              is_anonymous: false,
              email: address,
              email_confirmed_at: new Date().toISOString(),
            },
          }),
        );
      },
      { session, address },
    );
  await setAccount("different@example.test");
  wrongAccount = true;
  awaitingWebhook = true;
  await page.goto(base + "/app?checkout=success&guest_pack=" + requestId);
  await page.waitForFunction(
    (k) => JSON.parse(sessionStorage.getItem(k))?.returnedRequest,
    pendingKey,
  );
  assert.equal(new URL(page.url()).search, "");
  awaitingWebhook = false;
  await page.reload();
  await email.waitFor();
  assert.equal(await email.inputValue(), "");
  assert.match(
    await q("auth-trust").textContent(),
    /Use the email you paid with/,
  );
  assert.equal(await q("app-view").isVisible(), false);
  assert.equal(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("sb-drafts-test-auth-token")).user
          .email,
    ),
    "different@example.test",
  );
  assert.deepEqual(claims.at(-1), { action: "claim", sessionId });
  await capture("wrong-account");
  // An unrelated first-draft sign-in can still be armed in this tab.
  // Neither checkout recovery method may bind it to a new address or ticket.
  const armedItem = (seed = false) =>
    page.evaluate(
      (seed) =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open("autolister:photo-first:v1", 1);
          request.onupgradeneeded = () =>
            request.result.createObjectStore("pending");
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction("pending", "readwrite");
            const store = tx.objectStore("pending");
            if (seed) {
              const id = crypto.randomUUID();
              localStorage.setItem("autolister:photo-first:pending:v1", id);
              sessionStorage.setItem("autolister:photo-first:signin:v1", id);
              store.put(
                { id, armed: true, expiresAt: Date.now() + 60000, photos: [] },
                "item",
              );
            }
            const item = store.get("item");
            tx.oncomplete = () => {
              db.close();
              resolve(item.result);
            };
            tx.onabort = () => {
              db.close();
              reject(tx.error);
            };
          };
        }),
      seed,
    );
  const untouched = await armedItem(true);
  assert.equal(untouched.armed, true);
  await context.route("**/api/auth/magic-link", (r) =>
    r.fulfill({ json: { success: true } }),
  );
  await email.fill(checkoutEmail);
  await press(q("email-form").locator("button"));
  await q("otp-form").waitFor();
  assert.deepEqual(await armedItem(), untouched);
  await press(q("change-email"));
  const authorize = "https://drafts-test.supabase.co/auth/v1/authorize?*";
  await context.route(authorize, (r) =>
    r.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Local OAuth fixture</title>",
    }),
  );
  await Promise.all([
    page.waitForRequest(authorize),
    press(q("google-sign-in")),
  ]);
  await page.waitForURL(authorize);
  await page.goto(base + "/app");
  assert.deepEqual(await armedItem(), untouched);
  assert.equal(
    await page.evaluate(() =>
      sessionStorage.getItem("autolister:photo-first:google:v1"),
    ),
    null,
  );
  wrongAccount = false;
  await setAccount(checkoutEmail);
  await page.reload();
  await q("profile-menu-trigger").waitFor();
  assert.equal(
    await page.evaluate((k) => sessionStorage.getItem(k), pendingKey),
    null,
  );
  assert.deepEqual(claims.at(-1), { action: "claim", sessionId });
  assert.equal(
    JSON.stringify(stats().telemetryEvents).includes(checkoutEmail),
    false,
  );
  assert.deepEqual(stats().errors, []);
} finally {
  await browser.close();
}
