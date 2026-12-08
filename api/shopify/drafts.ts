import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  exchangeShopifySession,
  readShopifySession,
} from "../../utils/shopifySession";

export const config = { api: { bodyParser: false } };
const maxBodyBytes = 4_000_000;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET" && req.method !== "POST")
    return res.status(405).json({ error: "Method not allowed." });
  const clientId = process.env.SHOPIFY_APP_CLIENT_ID;
  const secret = process.env.SHOPIFY_APP_CLIENT_SECRET;
  if (!clientId || !secret)
    return res
      .status(404)
      .json({ error: "AutoLister for Shopify is unavailable." });
  const session = readShopifySession(
    req.headers.authorization,
    clientId,
    secret,
  );
  const allowedShop = process.env.SHOPIFY_APP_ALLOWED_SHOP;
  if (!session || (allowedShop && session.shop !== allowedShop))
    return res
      .status(401)
      .json({ error: "Open AutoLister from Apps in Shopify Admin." });
  if (req.method === "GET") return res.status(200).json({ shop: session.shop });

  const contentType = req.headers["content-type"];
  if (
    typeof contentType !== "string" ||
    !contentType.startsWith("multipart/form-data;")
  )
    return res.status(415).json({ error: "Send each draft with its photos." });
  const { RejectedInput, createShopifyHandoffForShop, parseDraftRequest } =
    await import("../../utils/shopifyDraftHandoff.mjs");
  try {
    let length = 0;
    const chunks: Buffer[] = [];
    for await (const part of req) {
      const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
      length += chunk.length;
      if (length > maxBodyBytes)
        return res
          .status(413)
          .json({ error: "This item's photos are too large." });
      chunks.push(chunk);
    }
    const form = await new globalThis.Response(Buffer.concat(chunks), {
      headers: { "Content-Type": contentType },
    })
      .formData()
      .catch(() => {
        throw new RejectedInput("Choose the item's photos again.");
      });
    const draft = await parseDraftRequest(form);
    let token: Promise<string> | undefined;
    const handoff = createShopifyHandoffForShop(session.shop, () => {
      token ??= exchangeShopifySession(session, clientId, secret);
      return token;
    });
    const saved = await handoff(draft);
    const id = /^gid:\/\/shopify\/Product\/(\d+)$/.exec(saved.id)?.[1];
    if (!id) throw new Error("Shopify did not return a product link.");
    return res
      .status(200)
      .json({ id, url: "https://" + session.shop + "/admin/products/" + id });
  } catch (error) {
    return res.status(error instanceof RejectedInput ? 400 : 502).json({
      error:
        error instanceof Error
          ? error.message
          : "Shopify could not save this draft.",
    });
  }
}
