import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  shopifyDocumentHeaders,
  validShopifyShop,
} from "../../utils/shopifySession";

function attr(value: string) {
  const values: Record<string, string> = {
    "&": "&amp;",
    '"': "&quot;",
    "<": "&lt;",
    ">": "&gt;",
  };
  return value.replace(/[&"<>]/g, (character) => values[character]);
}

export default function handler(req: VercelRequest, res: VercelResponse) {
  const shop = req.query.shop;
  shopifyDocumentHeaders(shop).forEach((value, name) =>
    res.setHeader(name, value),
  );
  if (req.method !== "GET") return res.status(405).send("Method not allowed.");
  const key = process.env.SHOPIFY_APP_CLIENT_ID;
  const supabaseUrl =
    process.env.PUBLIC_SUPABASE_URL || process.env.VERCEL_APP_SUPABASE_URL;
  const supabaseKey =
    process.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.PUBLIC_SUPABASE_ANON_KEY ||
    process.env.VERCEL_APP_SUPABASE_ANON_KEY;
  if (!key || !supabaseUrl || !supabaseKey)
    return res.status(503).send("AutoLister for Shopify is unavailable.");
  if (!validShopifyShop(shop))
    return res.status(400).send("Open AutoLister from Apps in Shopify Admin.");
  return res
    .status(200)
    .send(
      [
        '<!doctype html><html lang="en"><head><meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        '<meta name="shopify-api-key" content="' + attr(key) + '">',
        '<meta name="autolister-auth-url" content="' + attr(supabaseUrl) + '">',
        '<meta name="autolister-auth-key" content="' + attr(supabaseKey) + '">',
        '<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>',
        '<link rel="stylesheet" href="/shopify/app.css"><title>AutoLister</title>',
        '</head><body><main class="workspace" id="workspace">',
        '<header class="heading"><span class="brand">AutoLister</span><h1>Create Shopify drafts</h1></header>',
        '<p role="status" id="status">Opening AutoLister…</p>',
        '<section id="sign-in" hidden><h2>Sign in to AutoLister</h2>',
        '<form id="email-form"><label for="email">Email</label>',
        '<div class="form-actions"><input type="email" autocomplete="email" id="email" required><button>Send sign-in code</button></div></form>',
        '<form id="code-form" hidden><label for="code">Sign-in code</label>',
        '<div class="form-actions"><input id="code" inputmode="numeric" autocomplete="one-time-code" required><button>Sign in</button></div></form>',
        '<details class="reviewer"><summary>Reviewer sign-in</summary>',
        '<form id="reviewer-form"><label for="reviewer-password">Reviewer password</label>',
        '<div class="form-actions"><input type="password" id="reviewer-password" autocomplete="current-password" required><button>Sign in</button></div></form>',
        "</details></section>",
        '<section id="drafts" hidden aria-label="Product drafts">',
        '<div class="tools"><label class="picker">Add photos<input type="file" id="photos" accept="image/*" multiple></label></div>',
        '<div class="batch-layout">',
        '<section id="grouping" hidden aria-labelledby="group-title"><h2 id="group-title">Group photos</h2>',
        "<p>Select photos of the same item.</p>",
        '<div class="photo-pool" id="photo-pool" role="group" aria-label="Photos to group"></div>',
        '<div class="group-actions"><span id="selection" role="status"></span><button type="button" id="group" disabled>Group as one item</button></div></section>',
        '<section id="batch-items" hidden aria-labelledby="batch-heading"><div class="batch-actions"><h2 id="batch-heading">Items</h2>',
        '<button id="generate" type="button" disabled>Generate drafts</button></div>',
        '<ol id="items" class="items"></ol></section></div>',
        '</section></main><script type="module" src="/shopify/app.js"></script></body></html>',
      ].join(""),
    );
}
