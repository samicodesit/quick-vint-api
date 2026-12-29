import { vi } from "vitest";

// Stub network calls only. Exercise the real validation, filtering and failure paths.
export function stubSafety(
  block: (request: any) => string | undefined = () => undefined,
  flagText: (input: string) => boolean = () => false,
) {
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url === "https://api.openai.com/v1/moderations")
      return Response.json({
        results: [
          {
            flagged: typeof body.input === "string" && flagText(body.input),
            categories: {
              sexual: false,
              "sexual/minors": false,
              harassment: false,
              "harassment/threatening": false,
              hate: false,
              "hate/threatening": false,
              illicit: false,
              "illicit/violent": false,
              "self-harm": false,
              "self-harm/intent": false,
              "self-harm/instructions": false,
              violence: false,
              "violence/graphic": false,
            },
          },
        ],
      });
    if (
      url !== "https://api.openai.com/v1/responses" ||
      body.text?.format?.name !== "resale_safety"
    )
      throw Error("Unexpected network request");
    const rejected = block(body);
    const text = JSON.stringify(
      Object.fromEntries(
        body.text.format.schema.required.map((key: string) => [
          key,
          key !== rejected,
        ]),
      ),
    );
    return Response.json({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
    });
  });
  vi.stubGlobal("fetch", provider);
  return provider;
}
