import sharp from "sharp";

// Resize a transient provider input only. Stored photos and QA evidence stay intact.
export async function listingImageInput(url: string, edge: number) {
  const match = /^data:image\/(?:png|jpeg|webp);base64,/i.exec(url);
  if (!match) return url;
  try {
    const input = sharp(Buffer.from(url.slice(match[0].length), "base64"), {
      limitInputPixels: 40000000,
    });
    const { width, height } = await input.metadata();
    if (Math.max(width || 0, height || 0) <= edge) return url;
    const jpeg = await input
      .rotate()
      .resize({
        width: edge,
        height: edge,
        fit: "inside",
        withoutEnlargement: true,
      })
      .flatten({ background: "white" })
      .jpeg({ quality: 90 })
      .toBuffer();
    return "data:image/jpeg;base64," + jpeg.toString("base64");
  } catch {
    return url;
  }
}
