import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { CHROME_EXTENSION_ORIGIN } from "../../utils/allowedOrigins";
import { getTrustedTrialIp } from "../../utils/freeTrialIpQuota";
import {
  mobileJpeg,
  nativeAccessAllowed,
  nativeIdentity,
} from "../../utils/nativeMobile";
import { supabase } from "../../utils/supabaseClient";

// Separate from phone-upload. This relay never starts generation, spends a
// credit, or provides a Supabase session to the paired browser.
const capability = z.string().regex(/^[0-9a-f]{64}$/);
const pair = { id: z.uuidv4(), key: capability };
const slot = z.int().min(0).max(99);
const item = z.strictObject({
  title: z
    .string()
    .max(200)
    .refine((value) => !!value.trim()),
  description: z
    .string()
    .max(10000)
    .refine((value) => !!value.trim()),
  count: z.int().min(1).max(12),
});
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open") }),
  z.strictObject({
    action: z.literal("start"),
    ...pair,
    items: z.array(item).min(1).max(20),
  }),
  z.strictObject({
    action: z.literal("put"),
    ...pair,
    index: slot,
    jpeg: mobileJpeg,
  }),
  z.strictObject({ action: z.literal("finish"), ...pair }),
  z.strictObject({ action: z.literal("abort"), ...pair }),
  z.strictObject({ action: z.literal("status"), ...pair }),
  z.strictObject({ action: z.literal("read"), ...pair, index: slot }),
  z.strictObject({ action: z.literal("close"), ...pair }),
]);
const secret = () => randomBytes(32).toString("hex");
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Vary", "Origin");
  const fail = (status: number) => res.status(status).json({ ok: false });
  if (
    !nativeAccessAllowed(req) ||
    process.env.MOBILE_TRANSFER_ENABLED !== "true"
  )
    return fail(404);
  const extension = req.headers.origin === CHROME_EXTENSION_ORIGIN;
  if (!extension && req.headers.origin !== undefined) return fail(403);
  if (extension) {
    res.setHeader("Access-Control-Allow-Origin", CHROME_EXTENSION_ORIGIN);
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return res.status(204).end();
  }
  if (req.method !== "POST") return fail(405);
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    return fail(415);
  const parsed = request.safeParse(req.body);
  if (!parsed.success) return fail(400);
  const input = parsed.data;
  if (extension !== ["open", "status", "read", "close"].includes(input.action))
    return fail(403);
  const args: Record<string, unknown> = { p_action: input.action };
  const output: Record<string, string> = {};
  try {
    if (input.action === "open") {
      const key = process.env.FREE_TRIAL_IP_HASH_KEY;
      const ip = getTrustedTrialIp(req.headers);
      if (
        !key ||
        key.length < 32 ||
        !req.headers["x-vercel-forwarded-for"] ||
        !ip
      )
        return fail(503);
      output.id = randomUUID();
      output.reader = secret();
      output.writer = secret();
      args.p_id = output.id;
      args.p_key = hash(output.reader);
      args.p_next_key = hash(output.writer);
      args.p_ip = createHmac("sha256", key)
        .update("mobile-transfer:" + ip)
        .digest("hex");
    } else {
      args.p_id = input.id;
      args.p_key = hash(input.key);
      if (input.action === "start") {
        const total = input.items.reduce((sum, entry) => sum + entry.count, 0);
        if (total > 100) return fail(400);
        // A verified anonymous user can send their own local photos. This
        // does not grant paid access or unlock any account data.
        if (!(await nativeIdentity(req))) return fail(401);
        args.p_items = input.items;
        args.p_count = total;
        output.upload = secret();
        args.p_next_key = hash(output.upload);
      }
      if ("index" in input) args.p_slot = input.index;
      if (input.action === "put") args.p_jpeg = input.jpeg;
    }
    const { data, error } = await supabase.rpc("mobile_transfer", args);
    if (error || !data) return fail(503);
    if (data.error === "limited") return fail(429);
    if (data.error === "expired") return fail(410);
    if (data.error) return fail(409);
    return res.status(200).json({ ...data, ...output });
  } catch {
    // Neither request bodies nor capabilities belong in diagnostics.
    return fail(503);
  }
}
