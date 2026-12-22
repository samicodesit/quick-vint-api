import { batchEntryCopy } from "./batchEntryCopy";
import { DRAFT_LIMITS } from "./draftContracts";
import type { PendingItem, PendingPhoto } from "./photoFirstStorage";
import { uiFormat, uiText } from "./ui";

type Groups = NonNullable<PendingItem["batch"]>["groups"];

export function firstItemPhotos(item: PendingItem) {
  const first = item.batch?.groups[0];
  if (!first) return item.photos;
  const photos = new Map(item.photos.map((photo) => [photo.id, photo]));
  return first.photoIds.map((id) => photos.get(id)!);
}

export function mountPhotoFirstBatch(
  section: HTMLElement,
  preview: (photo: PendingPhoto) => string,
  save: (photos: PendingPhoto[], groups: Groups) => void,
  warn: (message: string) => void,
) {
  const copy = batchEntryCopy();
  const pool = section.querySelector<HTMLElement>(".photo-first-photos")!;
  const instruction = document.createElement("p");
  instruction.className = "photo-first-instruction";
  instruction.textContent = uiText("Select photos of the same item.");
  const actions = document.createElement("div");
  actions.className = "photo-first-group-actions";
  const oneEach = document.createElement("button");
  oneEach.type = "button";
  oneEach.className = "mobile-text-button";
  oneEach.textContent = copy.oneEach;
  const group = document.createElement("button");
  group.type = "button";
  group.className = "mobile-primary-button";
  actions.append(oneEach, group);
  pool.before(instruction);
  pool.after(actions);
  const list = document.createElement("ol");
  list.setAttribute("aria-label", uiText("Your batch"));
  list.className = "photo-first-groups";
  section.querySelector(".photo-first-picker")!.after(list);
  const selected = new Set<string>();

  function render(item: PendingItem | null) {
    const groups = item?.batch?.groups || [];
    const assigned = new Set(groups.flatMap((entry) => entry.photoIds));
    const unassigned =
      item?.photos.filter((photo) => !assigned.has(photo.id)) || [];
    const active = !!item?.batch && !item.result;
    list.hidden = !active || !groups.length;
    actions.hidden = instruction.hidden = !active || !unassigned.length;
    list.replaceChildren();
    if (!active) {
      selected.clear();
      oneEach.onclick = group.onclick = null;
      return;
    }
    for (const id of selected)
      if (!unassigned.some((photo) => photo.id === id)) selected.delete(id);

    function updateActions() {
      group.disabled = !selected.size;
      group.textContent = selected.size
        ? copy.group + " (" + selected.size + ")"
        : copy.group;
    }
    function create(separate: boolean) {
      // The order in the picker determines cover and gallery order.
      const ids = unassigned
        .filter(
          (photo) => selected.has(photo.id) || (separate && !selected.size),
        )
        .map((photo) => photo.id);
      if (!ids.length) return;
      const additions = separate ? ids.map((id) => [id]) : [ids];
      if (groups.length + additions.length > DRAFT_LIMITS.batch)
        return warn(uiText("Choose between 1 and 20 items."));
      if (!separate && ids.length > DRAFT_LIMITS.photos)
        return warn(uiText("Choose up to 10 photos for one item."));
      save(item!.photos, [
        ...groups,
        ...additions.map((photoIds, index) => ({
          id: groups.length + index === 0 ? item!.id : crypto.randomUUID(),
          photoIds,
        })),
      ]);
    }
    oneEach.onclick = () => create(true);
    group.onclick = () => create(false);
    updateActions();
    const photos = new Map(item.photos.map((photo) => [photo.id, photo]));
    for (const [index, entry] of groups.entries()) {
      const row = document.createElement("li");
      const label = document.createElement("strong");
      label.textContent = uiText("Item") + " " + (index + 1);
      const strip = document.createElement("div");
      strip.setAttribute("role", "group");
      strip.setAttribute(
        "aria-label",
        uiFormat(
          entry.photoIds.length === 1 ? "{0} photo added" : "{0} photos added",
          [entry.photoIds.length],
        ),
      );
      for (const id of entry.photoIds) {
        const image = document.createElement("img");
        image.alt = "";
        image.src = preview(photos.get(id)!);
        strip.append(image);
      }
      const undo = document.createElement("button");
      undo.type = "button";
      undo.className = "mobile-text-button";
      undo.textContent = uiText("Ungroup");
      undo.setAttribute(
        "aria-label",
        undo.textContent + " " + label.textContent,
      );
      undo.onclick = () => {
        const rest = groups.filter((other) => other.id !== entry.id);
        if (index === 0 && rest.length) rest[0] = { ...rest[0], id: item.id };
        save(item.photos, rest);
      };
      row.append(label, strip, undo);
      list.append(row);
    }
    for (const [index, photo] of unassigned.entries()) {
      const row = document.createElement("li");
      const choose = document.createElement("button");
      choose.type = "button";
      choose.className = "photo-first-select";
      choose.setAttribute("aria-pressed", String(selected.has(photo.id)));
      const image = document.createElement("img");
      image.alt = uiText("Item photo") + " " + (index + 1);
      image.src = preview(photo);
      choose.append(image);
      choose.onclick = () => {
        if (!selected.delete(photo.id)) selected.add(photo.id);
        choose.setAttribute("aria-pressed", String(selected.has(photo.id)));
        warn("");
        updateActions();
      };
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute(
        "aria-label",
        uiText("Remove photo") + " " + (index + 1),
      );
      remove.innerHTML = '<span aria-hidden="true">×</span>';
      remove.onclick = () =>
        save(
          item.photos.filter((other) => other.id !== photo.id),
          groups,
        );
      row.append(choose, remove);
      pool.append(row);
    }
  }
  return { render };
}
