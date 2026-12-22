const REMOTE_IMAGE_MAX_BYTES = 8_000_000;

export class ImageSourceUnavailableError extends Error {
  constructor(status: number) {
    super(`Image source unavailable: image fetch failed (${status}).`);
    this.name = "ImageSourceUnavailableError";
  }
}

function getAllowedSupabaseHost() {
  try {
    return new URL(process.env.VERCEL_APP_SUPABASE_URL || "").hostname;
  } catch {
    return "";
  }
}

function isAllowedRemoteImageUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  const supabaseHost = getAllowedSupabaseHost();
  return (
    url.protocol === "https:" &&
    (url.hostname.endsWith(".vinted.net") ||
      url.hostname === supabaseHost ||
      url.hostname.endsWith(".supabase.co"))
  );
}

function isDataImageUrl(value: string) {
  return /^data:image\/[^;,]+;base64,/i.test(value);
}

async function remoteImageUrlToDataUrl(
  imageUrl: string,
  fetchImpl: typeof fetch,
) {
  if (!isAllowedRemoteImageUrl(imageUrl)) {
    throw new Error("Invalid image URL: unsupported image host.");
  }

  const response = await fetchImpl(imageUrl, {
    headers: { Accept: "image/*" },
  });
  if (!response.ok) {
    if (response.status >= 500) {
      throw new ImageSourceUnavailableError(response.status);
    }
    throw new Error(
      `Invalid image URL: image fetch failed (${response.status}).`,
    );
  }

  const contentType = response.headers.get("content-type")?.split(";")[0];
  if (!contentType?.startsWith("image/")) {
    throw new Error("Invalid image URL: fetched content is not an image.");
  }

  const arrayBuffer = await response.arrayBuffer();
  if (
    !arrayBuffer.byteLength ||
    arrayBuffer.byteLength > REMOTE_IMAGE_MAX_BYTES
  ) {
    throw new Error("Invalid image URL: image is empty or too large.");
  }

  return `data:${contentType};base64,${Buffer.from(arrayBuffer).toString("base64")}`;
}

export async function prepareOpenAIImageUrls(
  imageUrls: string[],
  fetchImpl: typeof fetch = fetch,
) {
  return Promise.all(
    imageUrls.map((imageUrl) => {
      if (isDataImageUrl(imageUrl)) return Promise.resolve(imageUrl);
      return remoteImageUrlToDataUrl(imageUrl, fetchImpl);
    }),
  );
}

export type BatchPhotoReader = (
  urls: readonly string[],
) => Promise<readonly string[]> | undefined;

// Keep a single batch item's signed originals in memory for the lifetime of
// this request. A claimed model job must match every source in picker order.
export function batchPhotoReader(
  urls: readonly string[],
  fetchImpl: typeof fetch = fetch,
): BatchPhotoReader | undefined {
  const host = getAllowedSupabaseHost();
  if (!host || !urls.length || urls.length > 20) return;
  for (const value of urls) {
    try {
      const url = new URL(value);
      if (
        url.protocol !== "https:" ||
        url.hostname !== host ||
        url.port ||
        url.username ||
        url.password ||
        !url.pathname.startsWith("/storage/v1/object/sign/temp-uploads/")
      )
        return;
    } catch {
      return;
    }
  }
  const originals = [...urls];
  async function download(url: string) {
    // Only the unbilled GET can be repeated, once, on a transient failure.
    for (let attempt = 0; ; attempt++) {
      const signal = AbortSignal.timeout(10_000);
      try {
        return await remoteImageUrlToDataUrl(url, (input, init) =>
          fetchImpl(input, {
            ...init,
            // Return 3xx as invalid HTTP responses without following them.
            redirect: "manual",
            signal,
          }),
        );
      } catch (error) {
        const unavailable = error instanceof ImageSourceUnavailableError;
        // A timeout after headers may reject the body with AbortError.
        if (
          !unavailable &&
          !(error instanceof TypeError) &&
          !(
            signal.aborted &&
            error instanceof Error &&
            error.name === "AbortError"
          ) &&
          !(error instanceof Error && error.name === "TimeoutError")
        )
          throw error;
        if (attempt)
          throw unavailable ? error : new ImageSourceUnavailableError(0);
      }
    }
  }
  async function load() {
    const images = new Array<string>(originals.length);
    let cursor = 0;
    async function worker() {
      while (cursor < originals.length) {
        const index = cursor++;
        try {
          images[index] = await download(originals[index]);
        } catch (error) {
          cursor = originals.length;
          throw error;
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(4, originals.length) }, worker),
    );
    return images;
  }
  let pending: Promise<readonly string[]> | undefined;
  return (sources) => {
    if (
      sources.length !== originals.length ||
      !originals.every((url, i) => sources[i] === url)
    )
      return;
    return (pending ??= load());
  };
}
