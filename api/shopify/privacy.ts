import { createHmac, timingSafeEqual } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";

export const config = { api: { bodyParser: false } };
const topics = new Set([
  "customers/data_request",
  "customers/redact",
  "shop/redact",
]);
const maxBodyBytes = 256_000;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") return res.status(405).end();
  const secret = process.env.SHOPIFY_APP_CLIENT_SECRET;
  const signature = req.headers["x-shopify-hmac-sha256"];
  if (!secret) return res.status(404).end();
  if (typeof signature !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(signature))
    return res.status(401).end();

  const hash = createHmac("sha256", secret);
  let length = 0;
  for await (const part of req) {
    const bytes = Buffer.isBuffer(part) ? part : Buffer.from(part);
    length += bytes.length;
    if (length > maxBodyBytes) return res.status(413).end();
    hash.update(bytes);
  }
  if (!timingSafeEqual(hash.digest(), Buffer.from(signature, "base64")))
    return res.status(401).end();

  const topic = req.headers["x-shopify-topic"];
  if (typeof topic !== "string" || !topics.has(topic))
    return res.status(400).end();
  // This integration stores no Shopify customer records, store records, or access tokens on the server.
  return res.status(200).end();
}
