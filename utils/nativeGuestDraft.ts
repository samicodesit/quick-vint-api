import type { VercelResponse } from "@vercel/node";
import { z } from "zod";
import { supabase } from "./supabaseClient";
import { resultSchema } from "./firstDraftText";

const response = z.strictObject({
  state: z.enum([
    "missing",
    "expired",
    "conflict",
    "pending",
    "reserved",
    "used",
    "succeeded",
    "failed",
    "denied",
    "busy",
  ]),
  receipt: z.uuid().optional(),
  front: z.string().optional(),
  frontState: z.enum(["idle", "pending", "failed", "succeeded"]).optional(),
  result: resultSchema
    .extend({ receipt: z.uuid(), front: z.string().optional() })
    .optional(),
});

export async function nativeGuestStep(
  owner: string,
  request: string,
  action:
    | "reserve"
    | "read"
    | "fail"
    | "complete"
    | "start_front"
    | "finish_front",
  input: Record<string, unknown> = {},
) {
  const { data, error } = await supabase.rpc("native_guest_step", {
    p_owner: owner,
    p_request: request,
    p_action: action,
    p_input: input,
  });
  if (error) throw Error("guest_draft_unavailable");
  return response.parse(data);
}

export function deliverNativeGuest(
  res: VercelResponse,
  job: z.infer<typeof response>,
  photo = false,
) {
  switch (job.state) {
    case "succeeded": {
      if (photo && job.front) return res.status(200).json({ front: job.front });
      if (!photo && job.result) return res.status(200).json(job.result);
      throw Error("missing_guest_result");
    }
    case "pending":
      return res
        .status(photo ? 202 : 409)
        .json({ state: "pending", code: "generation_in_progress" });
    case "used":
      return res.status(429).json({ code: "trial_used" });
    case "denied":
      return res.status(403).json({ code: "account_unavailable" });
    case "expired":
      return res.status(410).json({ code: "expired" });
    case "conflict":
    case "missing":
      return res.status(409).json({ code: "source_changed" });
    case "busy":
      return res.status(429).json({ code: "trial_unavailable" });
    case "failed":
      if (photo) return res.status(422).json({ code: "front_unavailable" });
  }
  return res.status(503).json({ code: "generation_unavailable" });
}
