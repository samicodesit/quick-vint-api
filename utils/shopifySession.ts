import { createHmac, timingSafeEqual } from "node:crypto";

export function validShopifyShop(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(value)
  );
}

export function shopifyDocumentHeaders(shop: unknown) {
  return new globalThis.Headers({
    "Content-Security-Policy": validShopifyShop(shop)
      ? "frame-ancestors https://" + shop + " https://admin.shopify.com"
      : "frame-ancestors 'none'",
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow",
    "Referrer-Policy": "no-referrer",
    "Content-Type": "text/html; charset=utf-8",
  });
}

export function readShopifySession(
  authorization: unknown,
  clientId: string,
  secret: string,
  now = Math.floor(Date.now() / 1000),
) {
  if (
    !clientId ||
    !secret ||
    typeof authorization !== "string" ||
    authorization.length > 4096
  )
    return null;
  const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/i.exec(authorization);
  if (!match) return null;
  const [whole, headerPart, payloadPart, signature] = match;
  const signed = headerPart + "." + payloadPart;
  const expected = createHmac("sha256", secret).update(signed).digest();
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(expected, actual))
    return null;
  try {
    const header = JSON.parse(
      Buffer.from(headerPart, "base64url").toString("utf8"),
    );
    const claims = JSON.parse(
      Buffer.from(payloadPart, "base64url").toString("utf8"),
    );
    if (header?.alg !== "HS256" || claims?.aud !== clientId) return null;
    const shop =
      typeof claims.dest === "string" && claims.dest.startsWith("https://")
        ? claims.dest.slice(8)
        : null;
    if (!validShopifyShop(shop) || claims.iss !== "https://" + shop + "/admin")
      return null;
    if (
      !Number.isInteger(claims.exp) ||
      claims.exp <= now ||
      !Number.isInteger(claims.nbf) ||
      claims.nbf > now + 5 ||
      !Number.isInteger(claims.iat) ||
      claims.iat > now + 5 ||
      claims.exp - claims.iat > 90 ||
      claims.exp <= claims.iat ||
      typeof claims.sub !== "string" ||
      !/^\d+$/.test(claims.sub)
    )
      return null;
    return { shop, userId: claims.sub as string, token: whole.slice(7) };
  } catch {
    return null;
  }
}

export async function exchangeShopifySession(
  session: NonNullable<ReturnType<typeof readShopifySession>>,
  clientId: string,
  secret: string,
  request: typeof fetch = fetch,
) {
  const response = await request(
    "https://" + session.shop + "/admin/oauth/access_token",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: secret,
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: session.token,
        subject_token_type: "urn:ietf:params:oauth:token-type:id_token",
        requested_token_type:
          "urn:shopify:params:oauth:token-type:online-access-token",
      }),
    },
  );
  if (!response.ok)
    throw new Error(
      "Shopify could not authorize this request. Reopen AutoLister in Shopify Admin.",
    );
  const data = await response.json();
  if (typeof data.access_token !== "string" || !data.access_token)
    throw new Error("Shopify did not return an access token.");
  return data.access_token as string;
}
