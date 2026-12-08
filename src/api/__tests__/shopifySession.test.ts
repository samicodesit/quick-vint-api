import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  readShopifySession,
  shopifyDocumentHeaders,
  exchangeShopifySession,
} from "../../../utils/shopifySession";

const secret = "fixture-secret";
const clientId = "fixture-app";
const base = {
  aud: clientId,
  iss: "https://vintage-shop.myshopify.com/admin",
  dest: "https://vintage-shop.myshopify.com",
  sub: "12",
  iat: 100,
  nbf: 100,
  exp: 160,
};

function idToken(
  changes: Record<string, unknown> = {},
  signingSecret = secret,
) {
  const part = (v: object) =>
    Buffer.from(JSON.stringify(v)).toString("base64url");
  const signed =
    part({ alg: "HS256", typ: "JWT" }) + "." + part({ ...base, ...changes });
  return (
    signed +
    "." +
    createHmac("sha256", signingSecret).update(signed).digest("base64url")
  );
}

describe("Shopify Admin embedded app", () => {
  it("uses only the verified token to select the merchant store", () => {
    expect(
      readShopifySession("Bearer " + idToken(), clientId, secret, 120),
    ).toMatchObject({
      shop: "vintage-shop.myshopify.com",
      userId: "12",
    });
    for (const token of [
      idToken({}, "wrong-secret"),
      idToken({ aud: "different-app" }),
      idToken({ dest: "https://vintage-shop.myshopify.com.attacker.test" }),
      idToken({ iss: "https://other-store.myshopify.com/admin" }),
      idToken({ exp: 119 }),
      idToken({ nbf: 130 }),
      idToken({ dest: "https://vintage-shop.myshopify.com/a" }),
    ]) {
      expect(
        readShopifySession("Bearer " + token, clientId, secret, 120),
      ).toBeNull();
    }
  });

  it("limits the frame to Shopify Admin and the exact store domain", () => {
    expect(
      shopifyDocumentHeaders("bad.myshopify.com.evil.test").get(
        "Content-Security-Policy",
      ),
    ).toBe("frame-ancestors 'none'");
    expect(
      shopifyDocumentHeaders("vintage-shop.myshopify.com").get(
        "Content-Security-Policy",
      ),
    ).toBe(
      "frame-ancestors https://vintage-shop.myshopify.com https://admin.shopify.com",
    );
  });

  it("exchanges the ID token for a staff-scoped Admin token", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ access_token: "shopify-access-token" }),
    );
    const token = idToken();
    const session = readShopifySession(
      "Bearer " + token,
      clientId,
      secret,
      120,
    );
    expect(
      await exchangeShopifySession(
        session!,
        clientId,
        secret,
        fetchImpl as unknown as typeof fetch,
      ),
    ).toBe("shopify-access-token");
    const [url, options] = fetchImpl.mock.calls[0];
    const body = options.body as URLSearchParams;
    expect(url).toBe(
      "https://vintage-shop.myshopify.com/admin/oauth/access_token",
    );
    expect(options.redirect).toBe("error");
    expect(body.get("subject_token")).toBe(token);
    expect(body.get("requested_token_type")).toBe(
      "urn:shopify:params:oauth:token-type:online-access-token",
    );
  });
});
