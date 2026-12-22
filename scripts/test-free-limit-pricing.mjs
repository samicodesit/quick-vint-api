// Keep the existing command and reuse the real blocked-draft journey.
import assert from "node:assert/strict";

const base =
  process.env.BILLING_QA_URL ||
  process.env.DRAFT_BROWSER_URL ||
  "http://127.0.0.1:4331";
assert(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
process.env.DRAFT_BROWSER_URL = base;
process.env.DRAFT_BROWSER_PAYWALL_ONLY = "1";
if (process.env.PAYWALL_QA_LOCALE)
  process.env.DRAFT_BROWSER_LOCALE = process.env.PAYWALL_QA_LOCALE;
if (process.env.PAYWALL_QA_OUTPUT)
  process.env.DRAFT_BROWSER_OUTPUT = process.env.PAYWALL_QA_OUTPUT;
await import("./test-local-browser-drafts.mjs");
