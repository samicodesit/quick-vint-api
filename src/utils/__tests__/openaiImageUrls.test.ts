import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  batchPhotoReader,
  ImageSourceUnavailableError,
  prepareOpenAIImageUrls,
} from "../../../utils/openaiImageUrls";

const { Response, DOMException } = globalThis;

describe("signed batch originals", () => {
  const host = "https://project.supabase.co";
  const urls = Array.from(
    { length: 20 },
    (_, i) =>
      host +
      "/storage/v1/object/sign/temp-uploads/item/" +
      i +
      ".jpg?token=fixture",
  );
  beforeEach(() => {
    vi.stubEnv("VERCEL_APP_SUPABASE_URL", host);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it("limits concurrent reads to four and retains picker order while a single transient photo retries", async () => {
    let active = 0,
      peak = 0;
    const calls = new Map<number, number>();
    const read = batchPhotoReader(urls, async (input, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.redirect).toBe("manual");
      const index = urls.indexOf(String(input));
      calls.set(index, 1 + (calls.get(index) ?? 0));
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (index === 0 && calls.get(0) === 1)
        return new Response(null, { status: 503 });
      return new Response(Uint8Array.of(index), {
        headers: { "content-type": "image/jpeg" },
      });
    })!;
    const text = read(urls);
    expect(read([...urls])).toBe(text);
    expect(read([...urls].reverse())).toBeUndefined();
    expect(read(urls.slice(1))).toBeUndefined();
    expect(
      read(urls.map((url) => url.replace("fixture", "other"))),
    ).toBeUndefined();
    expect(await text).toEqual(
      urls.map(
        (_, i) =>
          "data:image/jpeg;base64," + Buffer.from([i]).toString("base64"),
      ),
    );
    expect(read([...urls])).toBe(text);
    expect(peak).toBe(4);
    expect([...calls.values()]).toEqual([2, ...Array(19).fill(1)]);
  });
  it.each([302, 403, 404])("never retries a %i response", async (status) => {
    const get = vi.fn(async () => new Response(null, { status }));
    const read = batchPhotoReader([urls[0]], get)!;
    await expect(read([urls[0]])).rejects.toThrow(String(status));
    expect(get).toHaveBeenCalledOnce();
  });
  it.each([
    new TypeError("fetch failed"),
    new DOMException("timed out", "TimeoutError"),
  ])("classifies repeated %s as temporary", async (error) => {
    const get = vi.fn(async () => {
      throw error;
    });
    const read = batchPhotoReader([urls[0]], get)!;
    await expect(read([urls[0]])).rejects.toBeInstanceOf(
      ImageSourceUnavailableError,
    );
    expect(get).toHaveBeenCalledTimes(2);
  });
  it("declines data, external, mixed and non-temporary sources", () => {
    for (const other of [
      "data:image/jpeg;base64,QQ==",
      host + "/private/photo",
      urls[0].replace("project.", "other."),
      urls[0].replace("https:", "http:"),
      urls[0].replace("//", "//user:pw@"),
      urls[0].replace(".co/", ".co:8443/"),
    ]) {
      expect(batchPhotoReader([urls[0], other])).toBeUndefined();
    }
    expect(batchPhotoReader([])).toBeUndefined();
    expect(batchPhotoReader([...urls, urls[0]])).toBeUndefined();
  });
});

describe("prepareOpenAIImageUrls", () => {
  it("keeps existing image data URLs unchanged", async () => {
    const dataUrl = "data:image/jpeg;base64,AAAA";

    await expect(prepareOpenAIImageUrls([dataUrl])).resolves.toEqual([dataUrl]);
  });

  it("converts allowed remote image URLs to data URLs", async () => {
    const fetchImpl = async () =>
      new Response(Buffer.from("image-bytes"), {
        headers: { "content-type": "image/jpeg" },
      });

    await expect(
      prepareOpenAIImageUrls(
        ["https://images1.vinted.net/t/example/f800/item.webp"],
        fetchImpl as typeof fetch,
      ),
    ).resolves.toEqual([
      `data:image/jpeg;base64,${Buffer.from("image-bytes").toString("base64")}`,
    ]);
  });

  it("rejects remote URLs from unsupported hosts", async () => {
    await expect(
      prepareOpenAIImageUrls(["https://example.com/item.jpg"]),
    ).rejects.toThrow("Invalid image URL");
  });
  it.each([500, 503, 530])(
    "distinguishes upstream %i from invalid photo input",
    async (status) => {
      await expect(
        prepareOpenAIImageUrls(
          ["https://images1.vinted.net/t/example/item.jpg"],
          (async () => new Response(null, { status })) as typeof fetch,
        ),
      ).rejects.toBeInstanceOf(ImageSourceUnavailableError);
    },
  );
  it.each([403, 404])(
    "preserves invalid or unavailable photo access %i as invalid input",
    async (status) => {
      const error = await prepareOpenAIImageUrls(
        ["https://images1.vinted.net/t/example/item.jpg"],
        (async () => new Response(null, { status })) as typeof fetch,
      ).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(ImageSourceUnavailableError);
      expect((error as Error).message).toContain("Invalid image URL");
    },
  );
});
