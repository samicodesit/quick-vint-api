import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { SUPPORTED_SITE_LOCALES } from "../../i18n/site";

it("keeps the previous install and logo URLs on the current artwork", () => {
  for (const [fallback, asset] of [
    ["logo.svg", "arch.svg"],
    ["apple-touch-icon.png", "arch-180.png"],
    ["web-app-manifest-192x192.png", "arch-192.png"],
    ["web-app-manifest-512x512.png", "arch-512.png"],
  ]) {
    expect(
      readFileSync("public/" + fallback).equals(
        readFileSync("public/home-listings/" + asset),
      ),
      fallback,
    ).toBe(true);
  }
  const css = readFileSync("src/styles/global.css", "utf8");
  expect(css).toContain("--color-brand-600: #111315");
  expect(css).not.toMatch(/#(?:4f46e5|4338ca|6366f1)/i);
});

it("keeps article examples, pricing notices and the mobile palette on the current brand", () => {
  // Astro's scoped blockquote styles can win over the shared blog theme.
  const article = readFileSync("src/layouts/BlogPostLayout.astro", "utf8");
  const quote = article.split(":global(blockquote) {")[1]?.split("}")[0];
  expect(quote).toContain("var(--autolister-arch-focus, #527761)");
  expect(quote).toContain("var(--autolister-arch-tint, #ebf3ee)");
  const previous =
    /#(?:4f46e5|4338ca|6366f1|eef2ff|c7d2fe|3730a3|3458df|2639c8|667eea|764ba2|5b50c6)(?:[\da-f]{2})?\b|rgb\(\s*(?:79 70 229|67 56 202|99 102 241|238 242 255)\s*\)/i;
  for (const file of [
    "src/layouts/BlogPostLayout.astro",
    "src/components/blog/ListingBeforeAfter.astro",
    "src/scripts/pricing.js",
    "src/styles/mobile-web-app.css",
    "src/styles/listing-drafts.css",
    "src/styles/style-onboarding.css",
    "src/styles/auth-entry.css",
    "src/app/mobile-web/photoEditor.ts",
    "public/styles.css",
    "public/user-model.css",
  ]) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(previous);
  }
});

// Inspect the HTML before browser scripts run. A normal page load can hide
// a missing theme in the static pricing page and other public previews.
it.skipIf(!existsSync("dist/home-default/index.html"))(
  "ships the homepage branding in the initial HTML for every pricing locale",
  () => {
    const pages = ["home-default", "home-us", "support", "blog"];
    for (const locale of SUPPORTED_SITE_LOCALES) {
      pages.push(locale === "en" ? "pricing" : locale + "/pricing");
    }
    for (const page of pages) {
      const html = readFileSync("dist/" + page + "/index.html", "utf8");
      expect(html, page).toMatch(/<html[^>]+data-autolister-appearance="b"/);
      expect(html, page).toContain('href="/home-listings/arch-icon.svg"');
      expect(html, page).toContain('href="/home-listings/arch-180.png"');
      for (const wordmark of ["arch-wordmark", "ending-brand"]) {
        const element = html.split('class="' + wordmark + " ")[1];
        const content = element?.split("</span>")[0];
        expect(content, page).toContain('src="/home-listings/arch.svg"');
        expect(content, page).toMatch(/>AutoLister$/);
      }
    }
  },
);
