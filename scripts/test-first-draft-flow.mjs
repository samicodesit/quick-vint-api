import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const trialFront =
  process.env.TEST_FRONT === "1"
    ? (
        await (await import("sharp"))
          .default("public/images/user-model-female.webp")
          .jpeg()
          .toBuffer()
      ).toString("base64")
    : undefined;
const fallback = process.env.TEST_FALLBACK === "1";
const subscriber = process.env.TEST_SUBSCRIBER === "1";
const paywall = process.env.TEST_WALL === "1";
process.env.DRAFT_BROWSER_HARNESS_ONLY = "1";
process.env.DRAFT_BROWSER_SIGNED_OUT = paywall ? "0" : "1";
process.env.DRAFT_BROWSER_NEW_USER = "1";
const { reviewJourney: fixture } =
  await import("./test-local-browser-drafts.mjs");
const { browser, page, context, snapshot, stats } = fixture;
const base = process.env.DRAFT_BROWSER_URL || "http://127.0.0.1:4331";
const output =
  process.env.DRAFT_BROWSER_OUTPUT || "/tmp/autolister-local-drafts";
const device = process.env.DRAFT_BROWSER_WEBKIT === "1" ? "mobile" : "desktop";
const shot = async (label) => {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images]
        .filter((el) => el.offsetWidth)
        .map((img) => img.decode().catch(() => {})),
    );
  });
  await page.screenshot({
    path: output + "/" + label + "-" + device + ".png",
    animations: "disabled",
    fullPage: true,
  });
};
const q = (s) => page.locator(s);
const activate = async (el) => (device === "mobile" ? el.tap() : el.click());
const title = "Black short-sleeve dress";
const description =
  "Black dress with a gathered waist and a V-neck. The short sleeves have a slight puff at the shoulder.\n\n#BlackDress #VNeck";
let drafts = 0,
  claimed = 0,
  trialId;
const receipt = "123e4567-e89b-42d3-a456-426614174032";
await context.route("**/api/first-draft", (route) => {
  const data = route.request().postDataJSON();
  if (data.receipt) {
    assert.equal(data.receipt, receipt);
    assert.match(route.request().headers().authorization, /^Bearer /);
    claimed++;
    return route.fulfill({ json: { claimed: true } });
  }
  assert.ok(data.photos[0].startsWith("/9j/"));
  assert.equal(data.language, "en");
  trialId = route.request().headers()["x-autolister-trial"];
  drafts++;
  if (fallback) return route.fulfill({ status: 429, json: { signIn: true } });
  return route.fulfill({
    json: { title, description, receipt, front: trialFront },
  });
});
const id = "123e4567-e89b-42d3-a456-426614174000";
const user = {
  id,
  email: "fixture@example.test",
  aud: "authenticated",
  role: "authenticated",
  app_metadata: { provider: "email" },
  user_metadata: {},
  created_at: new Date().toISOString(),
};
const enc = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
await context.route("**/api/auth/magic-link", (r) =>
  r.fulfill({ json: { success: true } }),
);
await context.route("https://drafts-test.supabase.co/auth/v1/user", (r) =>
  r.fulfill({ json: user }),
);
await context.route("https://drafts-test.supabase.co/auth/v1/verify", (r) =>
  r.fulfill({
    json: {
      user,
      expires_in: 3600,
      token_type: "bearer",
      refresh_token: "fixture-refresh",
      access_token:
        enc({ alg: "HS256", typ: "JWT" }) +
        "." +
        enc({
          sub: id,
          exp: Math.floor(Date.now() / 1000) + 3600,
          role: "authenticated",
        }) +
        ".fixture",
    },
  }),
);
if (paywall)
  await context.route("**/api/user/usage*", (r) =>
    r.fulfill({
      json: {
        plan: subscriber
          ? { tier: "starter", status: "active", isPaid: true }
          : { tier: "free", status: "free", isPaid: false },
        canGenerate: false,
        blockedReason: subscriber ? "monthly_limit" : "free_lifetime_limit",
        nextTier: "starter",
        limits: subscriber ? { daily: 10, monthly: 75 } : { freeLifetime: 1 },
        remaining: subscriber
          ? { daily: 5, monthly: 0, packCredits: 0 }
          : { freeLifetime: 0 },
        pricing: {
          tiers: {
            starter: { monthly: 3.99, dailyLimit: null, monthlyLimit: 25 },
            pro: { monthly: 11.99, dailyLimit: null, monthlyLimit: 250 },
            business: { monthly: 19.99, dailyLimit: 60, monthlyLimit: 600 },
          },
        },
      },
    }),
  );
const walletTest = !!process.env.TEST_WALLET;
if (walletTest) {
  await context.route("https://js.stripe.com/**", (r) =>
    r.fulfill({
      contentType: "application/javascript",
      body: `
  window.Stripe=()=>({initCheckoutElementsSdk:({clientSecret})=>({
    loadActions:async()=>({type:"success",actions:{confirm:async()=>{window.testConfirmation=clientSecret;await new Promise(r=>window.finishPayment=r);return {type:"error"}}}}),
    createExpressCheckoutElement:()=>{const events={};return {on:(key,handler)=>{events[key]=handler},destroy:()=>{},mount:target=>{
      const button=document.createElement("button");button.textContent="Test wallet";button.className="test-wallet";
      button.style.cssText="background:#141414;color:white;width:100%;height:46px;border-radius:10px";
      button.onclick=()=>events.confirm({paymentFailed:()=>{}});
      target.append(button);
      const pay = target.closest(".al-offer").querySelector(".al-buy");
      window.pendingWallet = pay.disabled && !pay.textContent && pay.getAttribute("aria-busy")==="true";
      setTimeout(()=>events.ready({availablePaymentMethods:window.missingWallet?null:{applePay:true}}),180);
    }}}
  })});
  `,
    }),
  );
  await context.route("**/api/stripe/create*checkout", (r) => {
    const body = r.request().postDataJSON();
    assert.equal(body.express, true);
    return r.fulfill({
      json: {
        clientSecret:
          (body.tier || body.packId) + "-" + (body.interval || "once"),
      },
    });
  });
  await page.addInitScript(() => {
    let config;
    Object.defineProperty(window, "__AUTOLISTER_MOBILE_WEB_CONFIG__", {
      configurable: true,
      get: () => config,
      set: (v) => {
        config = { ...v, stripePublishableKey: "pk_test_fixture" };
      },
    });
  });
}
page.setDefaultTimeout(16000);
try {
  await page.goto(base + "/app?lang=en" + (paywall ? "&plans=1" : ""));
  if (subscriber) {
    const wall = q("dialog.mobile-paywall[open]");
    await wall.locator('[value="credits_10"]').waitFor();
    assert.equal(
      await wall
        .locator('.al-interval,[value="starter"],[value="pro"]')
        .count(),
      0,
    );
    assert.equal(await wall.locator(".al-row").count(), 2);
    await activate(wall.locator('[value="credits_30"]'));
    await shot("subscriber-packs");
    await page.keyboard.press("Escape");
    await wall.waitFor({ state: "hidden" });
  } else if (walletTest) {
    const wall = q("dialog.mobile-paywall[open]");
    await wall.locator(".test-wallet").waitFor();
    assert.equal(await page.evaluate(() => window.pendingWallet), true);
    assert.equal(
      await wall
        .locator("h2")
        .evaluate((el) => getComputedStyle(el).outlineStyle),
      "none",
    );
    await activate(wall.locator('[value="pro"]'));
    await activate(wall.locator('[value="annual"]'));
    await wall.locator(".test-wallet").waitFor();
    await activate(wall.locator(".al-wallet input"));
    await shot("wallet-fixture");
    await activate(wall.locator(".test-wallet"));
    await page.waitForFunction(() => window.testConfirmation === "pro-annual");
    await page.keyboard.press("Escape");
    assert.equal(await wall.isVisible(), true);
    await page.evaluate(() => window.finishPayment());
    await wall.locator('[value="once"]:enabled').waitFor();
    await activate(wall.locator('[value="once"]'));
    await wall.locator(".test-wallet").waitFor();
    await activate(wall.locator(".test-wallet"));
    await page.waitForFunction(
      () => window.testConfirmation === "credits_10-once",
    );
    await page.evaluate(() => window.finishPayment());
    await wall.locator('[value="once"]:enabled').waitFor();
    await page.evaluate(() => (window.missingWallet = true));
    await activate(wall.locator('[value="credits_30"]'));
    await wall.locator(".al-buy:enabled").waitFor();
    assert.match(await wall.locator(".al-buy").innerText(), /6[.,]99/);
    assert.equal(await wall.locator(".al-wallet").isVisible(), false);
    await page.keyboard.press("Escape");
    await wall.waitFor({ state: "hidden" });
  } else if (paywall) {
    const orders = [];
    await context.route("**/api/stripe/create-checkout", async (route) => {
      const req = route.request();
      assert.match(req.headers().authorization, /^Bearer /);
      orders.push(req.postDataJSON());
      await route.fulfill({ status: 503, json: { error: "Fixture" } });
    });
    const wall = q("dialog.mobile-paywall[open]");
    await wall.locator('[value="pro"]:enabled').waitFor();
    await shot(process.env.BEFORE ? "before-plans" : "plans");
    if (!process.env.BEFORE) {
      assert.equal(await wall.locator(".al-row").count(), 2);
      await activate(wall.locator('[value="pro"]'));
      await activate(wall.locator('[value="annual"]'));
      assert.match(await wall.innerText(), /275/);
      await shot("annual");
      await activate(wall.locator('[value="once"]'));
      assert.equal(await wall.locator(".al-row").count(), 2);
      await shot("packs");
      await page.keyboard.press("Escape");
      await wall.waitFor({ state: "hidden" });
      await q('[data-mobile-web="profile-menu-trigger"]').click();
      await q('[data-mobile-web="upgrade"]').press("Enter");
      await wall.waitFor();
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "mobile-paywall-title",
      );
      assert.equal(orders.length, 0);
      await activate(wall.locator("[data-plan-submit]"));
      await wall.locator("[data-paywall-status]:visible").waitFor();
      assert.deepEqual(
        orders.map((o) => o.tier),
        ["starter"],
      );
      assert.equal(orders[0].offerToken, undefined);
      await activate(wall.locator(".mobile-paywall-heading button"));
    }
  } else {
    const file = await readFile(
      new URL("../docs/qa/browser-drafts/sample-front.png", import.meta.url),
    );
    await q(".photo-first-library input").setInputFiles({
      name: "dress.png",
      mimeType: "image/png",
      buffer: file,
    });
    const generate = q("[data-photo-first-generate]");
    await generate.waitFor();
    if (device === "desktop") await generate.press("Enter");
    else await generate.tap();
    const result = q(".first-draft-result");
    if (fallback) {
      await q("#mobile-email").waitFor();
      await q(".auth-photo-recap img, [data-mobile-web=auth-card] li img")
        .first()
        .waitFor();
      assert.equal(await result.count(), 0);
      assert.equal(drafts, 1);
      assert.equal(claimed, 0);
      assert.equal(stats().generations, 0);
    } else {
      await result.waitFor();
      if (trialFront)
        await result
          .locator('a[download="autolister-front.jpg"] img')
          .waitFor();
      await shot(trialFront ? "trial-sample" : "first");
      assert.equal(
        await result.locator('[data-first-field="title"] p').textContent(),
        title,
      );
      const copyTitle = result.locator('[data-first-field="title"] button');
      // Both clipboard paths fail. A failed copy must never trigger the offer.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: undefined,
        });
        document.execCommand = () => false;
      });
      await activate(copyTitle);
      await result
        .getByText("Could not copy. Try again.", { exact: true })
        .waitFor();
      await page.waitForTimeout(500);
      assert.equal(await q("dialog.mobile-extension-suggestion").count(), 0);
      await page.evaluate(() => {
        delete navigator.clipboard;
        delete document.execCommand;
      });
      await activate(copyTitle);
      await result.getByText("Copied", { exact: true }).waitFor();
      const popup = q("dialog.mobile-extension-suggestion[open]");
      await popup.waitFor();
      assert.equal(await popup.evaluate((el) => el.matches(":modal")), true);
      assert.equal(
        await page.evaluate(() => document.activeElement.id),
        "extension-suggestion-title",
      );
      assert.equal(
        await popup.locator("h2").textContent(),
        "Skip the copy and paste",
      );
      assert.match(
        await popup.locator("a").getAttribute("href"),
        /^https:\/\/chromewebstore\.google\.com\//,
      );
      await shot("extension-popup");
      if (device === "desktop") {
        assert.equal(
          await page.evaluate(() => navigator.clipboard.readText()),
          title,
        );
        await page.keyboard.press("Shift+Tab");
        assert.ok(
          await popup
            .locator(".suggest-close")
            .evaluate((el) => el === document.activeElement),
        );
        await page.keyboard.press("Tab");
        assert.ok(
          await popup
            .locator("a")
            .evaluate((el) => el === document.activeElement),
        );
        await page.keyboard.press("Escape");
        await popup.waitFor({ state: "detached" });
        assert.equal(
          await result
            .locator('[data-first-field="title"] button')
            .evaluate((el) => el === document.activeElement),
          true,
        );
      } else {
        await activate(popup.locator(".suggest-later"));
        await popup.waitFor({ state: "detached" });
      }
      await activate(result.locator('[data-first-field="description"] button'));
      await result
        .locator('[data-first-field="description"]')
        .getByText("Copied", { exact: true })
        .waitFor();
      await page.waitForTimeout(500);
      assert.equal(await popup.count(), 0);
      // Wait for the post-copy event to settle before the WebKit reload.
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(600);
      await page.reload();
      await result.waitFor();
      await activate(copyTitle);
      await page.waitForTimeout(550);
      assert.equal(await popup.count(), 0);
      await page.evaluate(() =>
        localStorage.removeItem("autolister.mobile.extension-suggestion.guest"),
      );
      if (device === "mobile") {
        const requests = [];
        await page.route("**/api/email/extension-link", (route) => {
          requests.push(route.request().postDataJSON());
          return route.fulfill({ json: { sent: true } });
        });
        await page.evaluate(() => {
          window.writes = [];
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText: async (text) => window.writes.push(text) },
          });
        });
        await activate(copyTitle);
        await popup.waitFor();
        const email = "seller@example.invalid";
        await popup.getByRole("textbox", { name: "Email address" }).fill(email);
        await activate(
          popup.getByRole("button", { name: "Email me the link" }),
        );
        await popup.getByRole("heading", { name: "Email sent." }).waitFor();
        assert.deepEqual(requests, [{ email, receipt, locale: "en" }]);
        await activate(popup.getByRole("button", { name: "Done" }));
        await popup.waitFor({ state: "detached" });
        assert.deepEqual(await page.evaluate(() => window.writes), [title]);
      } else {
        await result.locator('[data-first-field="title"] p').evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const selection = document.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        });
        await page.keyboard.press("Control+c");
        await popup.waitFor();
        assert.equal(
          await page.evaluate(() => navigator.clipboard.readText()),
          title,
        );
        await popup.locator(".suggest-close").click();
      }
      await activate(q("[data-first-save]"));
      await q("[data-guest-ready]").waitFor();
      await shot("save");
      await page.waitForLoadState("networkidle");
      await activate(page.getByRole("button", { name: "Back to draft" }));
      await result.waitFor();
      if (device === "mobile") {
        await activate(q("[data-first-next]"));
        await activate(q("dialog.guest-checkout[open] .guest-login"));
      } else {
        await activate(q("[data-first-save]"));
      }
      await page.waitForLoadState("networkidle");
      await q("#mobile-email").fill(user.email);
      await q('[data-mobile-web="email-form"] button').click();
      await q("#mobile-otp").fill("012345");
      const tracked = (name) =>
        page.waitForRequest(
          (req) =>
            req.url().endsWith("/api/events/track") &&
            req.method() === "POST" &&
            req
              .postDataJSON()
              ?.events?.some(
                (event) =>
                  event.event === name &&
                  event.context?.generationAttemptId === trialId,
              ),
        );
      const [visible] = await Promise.all([
        tracked("generation_output_visible"),
        q('[data-mobile-web="verify-code"]').click(),
      ]);
      const nextItem = q('[data-draft-action="add-next"]:visible');
      await nextItem.waitFor();
      await page.waitForFunction(
        () => document.querySelector("#draft-editor-title")?.offsetHeight > 0,
      );
      const state = await snapshot();
      assert.equal(state.drafts.length, 1);
      assert.equal(state.drafts[0].description, description);
      assert.equal(state.drafts[0].title, title);
      assert.equal(state.photos.length, trialFront ? 2 : 1);
      assert.equal(drafts, 1);
      assert.equal(claimed, 1);
      assert.equal(stats().generations, 0);
      assert.equal(trialId, state.drafts[0].id);
      assert.ok(!JSON.stringify(visible.postDataJSON()).includes(receipt));
      const editedTitle = "Black jersey dress";
      await q("#draft-title").fill(editedTitle);
      await fixture.saved();
      const advance = async () => {
        if (device === "desktop") return activate(nextItem);
        const [picker] = await Promise.all([
          page.waitForEvent("filechooser"),
          activate(nextItem),
        ]);
        await picker.setFiles({
          name: "sample-front.png",
          mimeType: "image/png",
          buffer: await readFile(
            new URL(
              "../docs/qa/browser-drafts/sample-front.png",
              import.meta.url,
            ),
          ),
        });
      };
      const [edit] = await Promise.all([
        tracked("generation_output_edited"),
        advance(),
      ]);
      const evidence = edit
        .postDataJSON()
        .events.find(
          (event) => event.event === "generation_output_edited",
        ).context;
      assert.equal(evidence.mode, "guest_saved_draft");
      assert.equal(evidence.generatedTitle, title);
      assert.equal(evidence.finalTitle, editedTitle);
      assert.equal(evidence.descriptionChanged, false);
      assert.ok(!JSON.stringify(evidence).includes(receipt));
      if (device === "mobile") {
        await fixture.click("generate");
        await q('[data-draft-action="add-next"]:visible').waitFor();
        assert.equal(stats().generations, 1);
        assert.equal((await snapshot()).drafts.length, 2);
      }
    }
  }
  assert.deepEqual(stats().errors, []);
  console.log({ device, paywall, drafts, claimed, success: true });
} catch (e) {
  await shot("error-" + (paywall ? "wall" : "guest")).catch(() => {});
  console.error(
    stats().errors,
    (await page.locator("body").innerText()).slice(0, 460),
  );
  throw e;
} finally {
  await browser.close();
}
