import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function pages(path: "privacy" | "delete-account" | "terms") {
  const built = "dist/" + path + "/index.html";
  return [
    readFileSync("src/pages/" + path + ".astro", "utf8"),
    ...(existsSync(built) ? [readFileSync(built, "utf8")] : []),
  ].map((page) => page.replace(/\s+/g, " "));
}

describe("public native privacy and account deletion", () => {
  it("distinguishes store purchases from web prices and links to both stores", () => {
    for (const page of pages("terms")) {
      expect(page).toContain('href="#mobile-apps"');
      expect(page).toContain('href="/delete-account"');
      const mobile = page.split('id="mobile-apps"')[1].split("</section>")[0];
      expect(mobile).toContain("Android and iPhone");
      expect(mobile).toContain("renew automatically");
      expect(mobile).toContain("one-time purchases");
      expect(mobile).toContain("Restore purchases");
      expect(mobile).toContain("does not cancel store billing");
      expect(mobile).not.toContain("€");
      expect(mobile).toContain("support.apple.com/en-us/118223");
      expect(mobile).toContain("support.google.com/googleplay/answer/2479637");
    }
  });

  it("makes both privacy routes discoverable before the first section", () => {
    for (const page of pages("privacy")) {
      const top = page.split('id="mobile-apps"')[0];
      expect(top).toContain('href="/delete-account"');
      expect(top).toContain('href="#mobile-apps"');
      const mobile = page.split('id="mobile-apps"')[1].split("</section>")[0];
      for (const disclosure of [
        "Android and iPhone",
        "guest account",
        "Supabase",
        "OpenAI",
        "Google Play",
        "Apple App Store",
        "ML Kit",
        "daily account-based code",
        "15 minutes",
        "24 hours",
        "private support record",
      ]) {
        expect(mobile).toContain(disclosure);
      }
    }
  });

  it("allows signed-in and guest requests without installing the app", () => {
    for (const page of pages("delete-account")) {
      expect(page).toContain("https://autolister.app/delete-account");
      const body = page.split(/<main\b[^>]*>/)[1].split("</main>")[0];
      expect(body).toContain("Delete your AutoLister account and data");
      expect(body).toContain('href="mailto:privacy@autolister.app?subject=');
      expect(body).toContain("Email privacy@autolister.app");
      expect(body).toContain("If you were a guest");
      expect(body).toContain("If you signed in");
      expect(body).toContain("request reference");
      expect(body).toContain("30 days");
      expect(body).toContain("up to two years");
      expect(body).toContain("support.apple.com/");
      expect(body).toContain("support.google.com/googleplay/");
      expect(body).toContain('href="/privacy#mobile-apps"');
      expect(body).toContain("Check a deletion request");
      expect(body).toContain('id="reference"');
      expect(body).toContain('role="status"');
      // A lookup must never put a private reference in a URL or submit a deletion.
      expect(body).not.toMatch(/<form\b|name="reference"|confirm:\s*true/);
    }
  });
});
