import {
  pendingPhotoFirstAuthPhotos,
  pendingPhotoFirst,
  returnToFirstDraft,
} from "./photoFirstStorage";
import { uiFormat, uiText } from "./ui";

export function mountPhotoFirstAuthPreview(root: ParentNode) {
  const recap = root.querySelector<HTMLElement>("[data-photo-first-recap]");
  const list = recap?.querySelector("ul");
  const count = recap?.querySelector("[data-photo-first-recap-count]");
  const recapTitle = recap?.querySelector("h2");
  const originalTitle = recapTitle?.textContent;
  const urls: string[] = [];
  let active = true;
  const back = document.createElement("button");
  back.type = "button";
  back.className = "mobile-text-button";
  back.textContent = uiText("Back to draft");
  back.addEventListener("click", async () => {
    if (await returnToFirstDraft()) location.reload();
  });
  if (recap && list && count) {
    void pendingPhotoFirstAuthPhotos()
      .then(async (photos) => {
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
        const item = await pendingPhotoFirst();
        if (
          active &&
          (item?.result || item?.batch) &&
          !item.owner &&
          item.photos[0]?.id === photos[0].id
        ) {
          const card = recap.closest<HTMLElement>(
            '[data-mobile-web="auth-card"]',
          );
          if (card) {
            if (item.batch) {
              back.textContent = uiText("Back to batch");
              if (recapTitle)
                recapTitle.textContent = uiFormat("Items ({0})", [
                  item.batch.groups.length,
                ]);
            }
            card.dataset.guestReady = "";
            const title = card.querySelector("#mobile-auth-title");
            if (
              title &&
              card.querySelector(
                '[data-mobile-web="auth-choices"]:not([hidden])',
              )
            )
              title.textContent = uiText("Sign in to continue");
            recap.after(back);
          }
        }
      })
      .catch(() => undefined);
  }
  return () => {
    active = false;
    back.remove();
    if (recap) recap.hidden = true;
    if (recapTitle && originalTitle) recapTitle.textContent = originalTitle;
    list?.replaceChildren();
    urls.forEach((url) => URL.revokeObjectURL(url));
  };
}
