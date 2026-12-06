import { itemPhotos } from "./home-item-photos";
export function startListingCarousel(scope) {
  const find = (selector) => scope.querySelector(selector);
  const copy = JSON.parse(find("#home-listing-copy").textContent);
  const demo = find(".demo");
  const bodyField = find("#body");
  const playback = find("#playback");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const items = itemPhotos;
  const icons = {
    up: "M5 10l5-5 5 5",
    down: "M5 7l5 5 5-5",
    pause: "M7 4v12M13 4v12",
    play: "M6 3.5l10 6.5-10 6.5z",
  };
  const icon = (name) =>
    '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    icons[name] +
    '"/></svg>';
  const manualArrows = [find("#up"), find("#down")];
  const itemButtons = [];
  const examples = find("#examples");
  const itemDuration = 6500;
  let current = 0;
  let playing = !reducedMotion.matches;
  let visible = false;
  let elapsed = 0;
  let lastTick = 0;
  let stage = 0;
  let stat = 0;
  let scrollFrame = 0;
  let stops = [0];
  let requestedOffset = null;

  function setPlayback(value) {
    playing = value;
    examples.dataset.auto = String(value);
    const action = playing ? copy.ui.pause : copy.ui.play;
    playback.innerHTML = icon(playing ? "pause" : "play");
    playback.setAttribute("aria-label", action);
    playback.title = action;
  }

  function takeControl() {
    setPlayback(false);
    cancelAnimationFrame(scrollFrame);
    requestedOffset = null;
  }

  function measurePages() {
    const end = Math.max(0, bodyField.scrollHeight - bodyField.clientHeight);
    const pages = Math.ceil(end / Math.max(40, bodyField.clientHeight - 16));
    stops = pages
      ? Array.from({ length: pages + 1 }, (_, i) =>
          Math.round((i * end) / pages),
        )
      : [0];
    updateArrows();
  }

  function updateArrows() {
    const bottom = bodyField.scrollHeight - bodyField.clientHeight;
    manualArrows[0].setAttribute(
      "aria-disabled",
      String(bodyField.scrollTop < 1),
    );
    manualArrows[1].setAttribute(
      "aria-disabled",
      String(bodyField.scrollTop >= bottom - 1),
    );
  }

  function moveText(target) {
    cancelAnimationFrame(scrollFrame);
    const from = bodyField.scrollTop;
    const to = Math.max(
      0,
      Math.min(target, bodyField.scrollHeight - bodyField.clientHeight),
    );
    requestedOffset = to;
    if (reducedMotion.matches) {
      bodyField.scrollTop = to;
      updateArrows();
      return;
    }
    const start = performance.now();
    function step(now) {
      const progress = Math.min(1, (now - start) / 300);
      bodyField.scrollTop = from + (to - from) * (1 - (1 - progress) ** 3);
      if (progress < 1) scrollFrame = requestAnimationFrame(step);
      else {
        requestedOffset = null;
        updateArrows();
      }
    }
    scrollFrame = requestAnimationFrame(step);
  }

  function showItem(index, animate) {
    cancelAnimationFrame(scrollFrame);
    current = index;
    elapsed = stage = 0;
    itemButtons[index].style.setProperty("--elapsed", 0);
    const item = items[index];
    const listing = copy.items[item.id];
    demo.dataset.item = item.id;
    find("#basic-title").textContent = listing.basic;
    demo.style.setProperty("--photo", 'url("' + item.photo + '")');
    demo.classList.toggle("book-example", Boolean(item.detailPhoto));
    demo.style.setProperty(
      "--detail-photo",
      item.detailPhoto ? 'url("' + item.detailPhoto + '")' : "var(--photo)",
    );
    demo.style.setProperty("--detail-y", item.detailY);
    find(".item-photo").setAttribute("aria-label", listing.alt);
    find(".patch-photo").setAttribute("aria-label", listing.detailAlt);
    find("figcaption").textContent = listing.caption;
    find("#pins").replaceChildren(
      ...item.pins.map(([direction, x, y], i) => {
        const pin = document.createElement("div");
        pin.className = "pin " + direction;
        pin.style.left = x + "%";
        pin.style.top = y + "cqw";
        const text = document.createElement("span");
        text.textContent = listing.pins[i];
        pin.append(text);
        return pin;
      }),
    );
    find("#draft-title").innerHTML = listing.title;
    bodyField.innerHTML =
      "<p>" +
      listing.intro +
      "</p><p>- " +
      listing.bullets.join("<br>- ") +
      '</p><p class="tags">' +
      listing.hashtags.join(" ") +
      "</p>";
    bodyField.scrollTop = 0;
    requestedOffset = null;
    itemButtons.forEach((button, i) =>
      button.setAttribute("aria-pressed", String(i === index)),
    );
    measurePages();
    if (animate && !reducedMotion.matches) {
      for (const selector of [
        ".item-photo",
        ".evidence",
        "#draft-title",
        "#body",
      ]) {
        const el = find(selector);
        el.getAnimations().forEach((animation) => animation.cancel());
        el.animate(
          [
            { opacity: 0.55, transform: "translateY(3px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 190, easing: "ease-out" },
        );
      }
    }
  }

  items.forEach((item, index) => {
    const button = examples.children[index];
    button.addEventListener("click", () => {
      takeControl();
      showItem(index, true);
    });
    itemButtons.push(button);
  });
  find("#examples").addEventListener("keydown", (event) => {
    const index = itemButtons.indexOf(event.target);
    if (
      index < 0 ||
      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
    )
      return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (index + (event.key === "ArrowLeft" ? -1 : 1) + items.length) %
            items.length;
    itemButtons[next].focus();
    itemButtons[next].click();
  });

  manualArrows.forEach((button, index) => {
    button.innerHTML = icon(index ? "down" : "up");
    button.addEventListener("click", () => {
      const position = requestedOffset ?? bodyField.scrollTop;
      takeControl();
      const next = index
        ? stops.find((y) => y > position + 1)
        : stops.findLast((y) => y < position - 1);
      if (next !== undefined) moveText(next);
    });
  });
  for (const event of ["pointerdown", "wheel", "focus", "keydown"]) {
    bodyField.addEventListener(event, takeControl, { passive: true });
  }
  bodyField.addEventListener("scroll", updateArrows, { passive: true });
  find(".showcase").addEventListener("focusin", (e) => {
    if (e.target !== playback && e.target.matches(":focus-visible"))
      takeControl();
  });
  playback.addEventListener("click", () => {
    if (playing) {
      takeControl();
      return;
    }
    elapsed = stage = 0;
    itemButtons[current].style.setProperty("--elapsed", 0);
    moveText(0);
    setPlayback(true);
  });
  reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) takeControl();
  });
  new ResizeObserver(measurePages).observe(bodyField);
  document.fonts.ready.then(measurePages);
  new IntersectionObserver(
    ([entry]) => {
      visible = entry.intersectionRatio >= 0.35;
    },
    { threshold: 0.35 },
  ).observe(demo);

  function tick(now) {
    const dt = lastTick ? Math.min(100, now - lastTick) : 0;
    lastTick = now;
    if (playing && visible && !document.hidden) {
      elapsed += dt;
      if (!reducedMotion.matches)
        itemButtons[current].style.setProperty(
          "--elapsed",
          Math.min(1, elapsed / itemDuration),
        );
      if (elapsed >= itemDuration) {
        showItem((current + 1) % items.length, true);
        stat = (stat + 1) % copy.stats.length;
        find("#stat").textContent = copy.stats[stat];
      } else if (stage + 1 < stops.length) {
        const nextAt =
          1500 + stage * Math.min(1700, 3150 / Math.max(1, stops.length - 2));
        if (elapsed >= nextAt) moveText(stops[++stage]);
      }
    }
    requestAnimationFrame(tick);
  }
  showItem(0, false);
  setPlayback(playing);
  requestAnimationFrame(tick);
}
