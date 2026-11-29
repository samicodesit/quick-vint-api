import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isMobileWebEnabled } from "../../../utils/mobileWeb";

describe("mobile web server rollout configuration", () => {
  it("covers both app documents and requires the exact mobile flag", () => {
    const vercel: {
      headers: Array<{
        source: string;
        headers: Array<{ key: string; value: string }>;
      }>;
    } = JSON.parse(readFileSync("vercel.json", "utf8"));

    for (const pathname of [
      "/app",
      "/app/",
      "/app/index.html",
      "/app/auth/callback",
      "/app/auth/callback/",
      "/app/chatgpt",
    ]) {
      const headers = vercel.headers
        .filter(
          (entry) =>
            ["/app", "/app/(.*)"].includes(entry.source) &&
            new RegExp(`^${entry.source}$`).test(pathname),
        )
        .flatMap((entry) => entry.headers);
      expect(headers, pathname).toContainEqual({
        key: "X-Robots-Tag",
        value: "noindex, nofollow",
      });
      expect(headers, pathname).toContainEqual({
        key: "Content-Security-Policy",
        value: "frame-ancestors 'none'",
      });
    }

    expect(
      isMobileWebEnabled({
        MOBILE_WEB_APP_ENABLED: "true",
      } as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(
      isMobileWebEnabled({ MOBILE_WEB_APP_ENABLED: "1" } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      isMobileWebEnabled({
        MOBILE_WEB_APP_ENABLED: "TRUE",
      } as NodeJS.ProcessEnv),
    ).toBe(false);
  });
});
