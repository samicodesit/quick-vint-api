type ItemId = "knitwear" | "jeans" | "dress" | "book";

export const heroImageSizes =
  "(max-width: 767px) min(480px, calc(100vw - 40px)), (max-width: 900px) calc(46vw - 23.92px), min(480px, calc(46vw - 38.64px))";

function imageSource(
  name: string,
  widths: number[],
  width: number,
  height: number,
) {
  const url = (size: number) => `/home-listings/optimized/${name}-${size}.webp`;
  return {
    src: url(widths[1]),
    srcset: widths.map((size) => `${url(size)} ${size}w`).join(", "),
    avifSrcset: widths
      .map((size) => `/home-listings/optimized/${name}-${size}.avif ${size}w`)
      .join(", "),
    width,
    height,
  };
}

export function homeItemMedia(id: ItemId) {
  const book = id === "book";
  return {
    main: imageSource(
      id,
      book ? [160, 360, 540, 765] : [160, 360, 540, 704, 768],
      book ? 765 : 768,
      book ? 1179 : 1024,
    ),
    detail: imageSource(
      `${id}-detail`,
      [160, 320, 480],
      book ? 660 : 768,
      book ? 207 : 1024,
    ),
  };
}
