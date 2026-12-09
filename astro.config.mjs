import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import { defineConfig } from "astro/config";
import { mkdir, rename } from "node:fs/promises";

import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  site: "https://autolister.app",
  output: "static",
  integrations: [
    mdx(),
    sitemap({
      serialize: (item) => {
        const { pathname } = new URL(item.url);
        // These pages declare slashless canonicals in every locale. Locale
        // homepages keep the trailing slash.
        if (
          /^\/(?:[a-z]{2}\/)?(?:pricing|support|ai-model-photos|vinted-description-template|vinted-listing-checklist|vinted-photo-to-listing)\/$/.test(
            pathname,
          )
        ) {
          return { ...item, url: item.url.slice(0, -1) };
        }
        return item;
      },
      filter: (page) => {
        const pathname = new URL(page).pathname.replace(/\/+$/, "") || "/";
        const excludedPaths = new Set([
          "/admin",
          "/home-us",
          "/app",
          "/app/auth/callback",
          "/app/chatgpt",
          "/oauth/consent",
          "/oauth/reviewer",
          "/auth/callback",
          "/cancel",
          "/customer-usage",
          "/email-templates",
          "/phone-upload",
          "/success",
          "/ui-components",
          "/ui-components/content-components",
          "/uninstall",
          "/unsubscribe",
          "/updates/latest",
          "/updates/1-4-0",
          "/welcome",
        ]);

        return (
          !excludedPaths.has(pathname) &&
          !pathname.startsWith("/welcome/") &&
          !pathname.startsWith("/updates/1-4-0/")
        );
      },
    }),
    {
      name: "homepage-country-output",
      hooks: {
        "astro:build:done": async ({ dir }) => {
          // Vercel serves index.html before conditional rewrites. Keep the
          // shared source route for dev, but let CDN routing select build output.
          await mkdir(new URL("home-default/", dir), { recursive: true });
          await rename(
            new URL("index.html", dir),
            new URL("home-default/index.html", dir),
          );
        },
      },
    },
  ],

  vite: {
    cacheDir: ".astro/vite",
    plugins: [tailwindcss()],
  },
});
