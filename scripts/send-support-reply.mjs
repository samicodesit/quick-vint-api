import { textToSupportHtml } from "./supportMessage.mjs";
import fs from "node:fs";
import path from "node:path";

const ENV_FILES = [".env.local", ".env"];
const DEFAULT_FROM = "AutoLister AI <support@autolister.app>";

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    const [, key, rawValue] = match;
    if (process.env[key]) continue;

    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value.replace(/\\n/g, "\n");
  }
}

function loadEnv() {
  for (const file of ENV_FILES) {
    loadEnvFile(path.resolve(process.cwd(), file));
  }
}

function getArg(flag, fallback = undefined) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

function requireArg(flag) {
  const value = getArg(flag);
  if (!value) {
    console.error(`${flag} is required.`);
    usage();
    process.exit(1);
  }

  return value;
}

function usage() {
  console.error(
    [
      "Usage:",
      "  npm run ops:support-reply -- --to user@example.com --subject \"Re: ...\" --text \"Hi...\"",
      "",
      "Options:",
      "  --to <recipient>       Required. Email address or Name <email>.",
      "  --subject <subject>    Required. Subject line.",
      "  --text <body>          Required. Plain-text body.",
      "  --message-id <id>      Optional thread Message-ID for In-Reply-To.",
      "  --references <ids>     Optional References header. Defaults to --message-id.",
      "  --from <sender>        Defaults to support@autolister.app.",
      "  --reply-to <email>     Defaults to the email address in --from.",
      "  --bcc <recipient>      Optional BCC recipient.",
      "  --dry-run              Print the payload without sending.",
    ].join("\n"),
  );
}

function extractEmailAddress(sender) {
  const angleMatch = String(sender).match(/<([^<>@\s]+@[^<>@\s]+)>/);
  if (angleMatch) return angleMatch[1];

  const bareMatch = String(sender).match(/[^<>\s]+@[^<>\s]+/);
  return bareMatch?.[0] || "support@autolister.app";
}

loadEnv();

const resendApiKey = process.env.RESEND_API_KEY;
if (!resendApiKey) {
  console.error("Missing RESEND_API_KEY in environment.");
  process.exit(1);
}

const recipient = requireArg("--to");
const subject = requireArg("--subject");
const text = requireArg("--text");
const messageId = getArg("--message-id");
const references = getArg("--references") || messageId;
const bcc = getArg("--bcc");
const dryRun = process.argv.includes("--dry-run");
const from = getArg("--from", DEFAULT_FROM);
const replyTo = getArg("--reply-to", extractEmailAddress(from));

const payload = {
  from,
  to: [recipient],
  subject,
  text,
  html: textToSupportHtml(text),
  reply_to: [replyTo],
};

if (bcc) {
  payload.bcc = [bcc];
}

if (messageId || references) {
  payload.headers = {};
  if (messageId) payload.headers["In-Reply-To"] = messageId;
  if (references) payload.headers.References = references;
}

if (dryRun) {
  console.log(JSON.stringify({ dryRun: true, payload }, null, 2));
  process.exit(0);
}

const response = await fetch("https://api.resend.com/emails", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${resendApiKey}`,
    "Content-Type": "application/json",
    "User-Agent": "quick-vint-api/send-support-reply-script",
  },
  body: JSON.stringify(payload),
});

const bodyText = await response.text();
let parsedBody = bodyText;

try {
  parsedBody = JSON.parse(bodyText);
} catch {
  // Keep the raw text if the response is not JSON.
}

console.log(
  JSON.stringify(
    {
      ok: response.ok,
      status: response.status,
      body: parsedBody,
      bcc: bcc || null,
    },
    null,
    2,
  ),
);

if (!response.ok) {
  process.exit(1);
}
