import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SUPPORTED_SITE_LOCALES } from "../../i18n/site";

const configSource = readFileSync("astro.config.mjs", "utf8");

describe("public sitemap boundaries", () => {
  it("excludes private app and account routes from the sitemap filter", () => {
    for (const path of [
      "/app",
      "/app/auth/callback",
      "/auth/callback",
      "/customer-usage",
    ]) {
      expect(configSource).toContain(`"${path}"`);
    }
  });

  it("lists the same homepage and pricing URLs as their canonicals", () => {
    if (!existsSync("dist/sitemap-0.xml")) return;
    const sitemap = readFileSync("dist/sitemap-0.xml", "utf8");
    for (const locale of SUPPORTED_SITE_LOCALES) {
      const prefix = locale === "en" ? "" : "/" + locale;
      expect(sitemap).toContain(
        "<loc>https://autolister.app" + prefix + "/</loc>",
      );
      expect(sitemap).toContain(
        "<loc>https://autolister.app" + prefix + "/pricing</loc>",
      );
    }
  });

  it("lists only indexable canonical URLs from the rendered build", () => {
    const sitemapPath = "dist/sitemap-0.xml";
    if (!existsSync(sitemapPath)) return;
    const sitemap = readFileSync(sitemapPath, "utf8");
    const urls = Array.from(
      sitemap.matchAll(/<loc>(.*?)<\/loc>/g),
      (match) => match[1],
    );
    expect(urls.length).toBeGreaterThan(100);
    expect(new Set(urls).size).toBe(urls.length);
    for (const url of urls) {
      const { pathname } = new URL(url);
      const page =
        pathname === "/" ? "/home-default" : pathname.replace(/\/$/, "");
      const html = readFileSync("dist" + page + "/index.html", "utf8").split(
        "</head>",
      )[0];
      expect(html, url).toContain('<link rel="canonical" href="' + url + '"');
      expect(html, url).not.toMatch(
        /<meta[^>]+name="(?:robots|googlebot)"[^>]+content="[^"]*noindex/i,
      );
    }
  });

  it("preserves native writing in the localized page sources", () => {
    const support = readFileSync("src/i18n/support.ts", "utf8");
    const model = readFileSync("src/i18n/modelPhotos.ts", "utf8");
    expect(support).toContain("Sprawdź, jak korzystać");
    expect(support).toContain("Βοήθεια και υποστήριξη");
    expect(model).toContain("Muestra cómo queda tu ropa puesta.");
    expect(model).toContain("Fotografias de roupa com modelos de IA");
    for (const copy of [support, model]) {
      expect(copy).not.toMatch(/\p{L}\?\p{L}|\?{2,}|�/u);
    }
  });

  it("redirects the old sitemap URL to the current sitemap index", () => {
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
    expect(vercel.redirects).toContainEqual({
      source: "/sitemap.xml",
      destination: "/sitemap-index.xml",
      permanent: true,
    });
  });

  it("does not emit private routes in the built sitemap", () => {
    const sitemapPath = "dist/sitemap-0.xml";
    if (!existsSync(sitemapPath)) return;
    const sitemap = readFileSync(sitemapPath, "utf8");
    for (const path of [
      "/app",
      "/app/auth/callback",
      "/auth/callback",
      "/customer-usage",
      "/tiktok",
      "/x",
    ]) {
      expect(sitemap).not.toContain(`https://autolister.app${path}`);
    }
  });
});
