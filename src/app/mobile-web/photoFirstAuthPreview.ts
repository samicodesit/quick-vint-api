import { pendingPhotoFirstAuthPhotos } from "./photoFirstStorage";
import { uiFormat } from "./ui";

export function mountPhotoFirstAuthPreview(root: ParentNode) {
  const recap = root.querySelector<HTMLElement>("[data-photo-first-recap]");
  const list = recap?.querySelector("ul");
  const count = recap?.querySelector("[data-photo-first-recap-count]");
  const urls: string[] = [];
  let active = true;
  if (recap && list && count) {
    void pendingPhotoFirstAuthPhotos()
      .then((photos) => {
        if (!active || !photos.length) return;
        count.textContent = uiFormat(
          photos.length === 1 ? "{0} photo added" : "{0} photos added",
          [photos.length],
        );
        for (const { blob } of photos.slice(0, 2)) {
          const row = document.createElement("li");
          const image = document.createElement("img");
          image.src = URL.createObjectURL(blob);
          urls.push(image.src);
          image.alt = "";
          row.append(image);
          list.append(row);
        }
        if (photos.length > 2) {
          const rest = document.createElement("li");
          rest.className = "auth-photo-overflow";
          rest.textContent = `+${photos.length - 2}`;
          list.append(rest);
        }
        recap.hidden = false;
      })
      .catch(() => undefined);
  }
  return () => {
    active = false;
    if (recap) recap.hidden = true;
    list?.replaceChildren();
    urls.forEach((url) => URL.revokeObjectURL(url));
  };
}
