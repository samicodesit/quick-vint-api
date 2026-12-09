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

  it("does not emit private routes in the built sitemap", () => {
    const sitemapPath = "dist/sitemap-0.xml";
    if (!existsSync(sitemapPath)) return;
    const sitemap = readFileSync(sitemapPath, "utf8");
    for (const path of [
      "/app/",
      "/app/auth/callback/",
      "/auth/callback/",
      "/customer-usage/",
    ]) {
      expect(sitemap).not.toContain(`https://autolister.app${path}`);
    }
  });
});
