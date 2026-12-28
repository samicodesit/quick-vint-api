import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import {
  billingRpc,
  iosSandboxBuyer,
  nativeBuyer,
  productFor,
  settle,
  storeFailure,
  pack,
  StoreError,
} from "../../utils/nativeStore";
import { appleClient, verifyApple } from "../../utils/nativeApple";
import { playClient, verifyPlay } from "../../utils/nativePlay";
import { nativePlatform } from "../../utils/nativeMobile";

const platform = z.enum(["ios", "android"]);
const productId = z.string().min(1).max(200);
const request = z.union([
  z.strictObject({
    action: z.literal("start"),
    platform,
    productId: productId.optional(),
  }),
  z.strictObject({
    action: z.enum(["verify", "restore"]),
    platform,
    productId,
    proof: z.string().min(10).max(65536),
  }),
]);

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const client = nativePlatform(req, res, ["POST"]);
  if (!client) return;
  const parsed = request.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ code: "invalid_request" });
  try {
    const user = await nativeBuyer(
      req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1],
    );
    const body = parsed.data;
    if (body.platform !== client) throw new StoreError("invalid_client", 403);
    const product = body.productId
      ? productFor(body.platform, body.productId)
      : undefined;
    const sandbox =
      client === "ios" && !user.is_anonymous && user.id === iosSandboxBuyer();
    const mode = sandbox ? "sandbox" : undefined;
    if (body.action === "start") {
      // The pre-release sandbox and real sales must never start together.
      const sales = process.env.NATIVE_STORE_SALES_ENABLED;
      if (
        sales !== (sandbox ? "false" : "true") ||
        (process.env.VERCEL_ENV === "production" &&
          process.env.NATIVE_MOBILE_AUDIENCE !== "public")
      )
        throw new StoreError("sales_paused", 503);
      // Check platform configuration before inviting a real purchase.
      if (client === "ios") appleClient(mode);
      else playClient();
      const response = await billingRpc(
        "start",
        { owner: user.id, product },
        mode,
      );
      return res.status(200).json({ accountToken: response.accountToken });
    }
    if (!product) throw new StoreError("unknown_product");
    await billingRpc("admit", { owner: user.id }, mode);
    const result =
      body.platform === "ios"
        ? await verifyApple(body.proof, body.productId, mode)
        : await verifyPlay(body.proof, pack(product), body.productId);
    const receipt = await settle(
      result,
      user.id,
      body.action === "restore",
      mode,
    );
    return res.status(200).json(receipt);
  } catch (error) {
    const { status, code } = storeFailure(error);
    return res.status(status).json({ code });
  }
}
