import { itemPhotos } from "./home-item-photos";
import { heroImageSizes, homeItemMedia } from "./home-item-media";
import { startSectionMotion } from "./home-section-motion";

const resumeDelay = 5000;
const loadingDelay = 180;
const slideDuration = 8200;
const ease = "cubic-bezier(.22, 1, .36, 1)";
const smooth = (fraction) => (1 - Math.cos(Math.PI * fraction)) / 2;

export function startListingCarousel(scope) {
  const find = (selector) => scope.querySelector(selector);
  const copy = JSON.parse(find("#home-listing-copy").textContent);
  const showcase = find(".showcase");
  const demo = find(".demo");
  const shelf = find(".scene-shelf");
  const card = find(".card");
  const body = find("#body");
  const playback = find("#playback");
  const examples = find("#examples");
  const buttons = [...examples.children];
  const proof = find(".proof-rotator");
  const slides = [...proof.children];
  const arrows = [find("#up"), find("#down")];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const icons = {
    up: "M5 10l5-5 5 5",
    down: "M5 7l5 5 5-5",
    pause: "M7 4v12M13 4v12",
    play: "M6 3.5l10 6.5-10 6.5z",
  };
  function setIcon(button, name) {
    button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`;
  }

  let playing = !reduced.matches;
  let interactionPaused = false;
  let resumeTimer;
  let demoVisible = false;
  let proofVisible = false;
  let current = 0;
  let pending;
  let loadingTimer;
  let pausedScrollTop = 0;
  const initialScene = shelf.firstElementChild;
  let scene = initialScene;
  let initialPhotosSettled = false;
  let staged;
  let nextAuto = 1;
  let clock;
  let scrollFrame;
  let scrollRange = 0;
  let manualTarget;
  let stat = 0;
  let flipTimer;

  function updateArrows() {
    const position = body.scrollTop;
    arrows[0].setAttribute("aria-disabled", String(position < 1));
    arrows[1].setAttribute(
      "aria-disabled",
      String(position >= scrollRange - 1),
    );
  }

  function measure() {
    scrollRange = Math.max(0, body.scrollHeight - body.clientHeight);
    updateArrows();
  }

  function scrollDraft() {
    if (clock.playState !== "running" || reduced.matches) return;
    const t = clock.currentTime / 1000;
    // Give the next visible example a head start after the first reading pass.
    if (t >= 5.9 && !staged && !navigator.connection?.saveData)
      stageItem(nextAuto);
    // Leave time to read at each end, then retrace the same text.
    if (t >= 1.1 && t <= 4.8) {
      body.scrollTop = scrollRange * smooth((t - 1.1) / 3.7);
    } else if (t > 4.8 && t < 5.9) {
      body.scrollTop = scrollRange;
    } else if (t >= 5.9) {
      body.scrollTop = scrollRange * (1 - smooth(Math.min(1, (t - 5.9) / 1.7)));
    }
    scrollFrame = requestAnimationFrame(scrollDraft);
  }

  function flipStat() {
    const old = slides[stat];
    stat = (stat + 1) % slides.length;
    const next = slides[stat];
    old.dataset.active = "false";
    old.setAttribute("aria-hidden", "true");
    next.dataset.active = "true";
    next.setAttribute("aria-hidden", "false");
    if (!reduced.matches) {
      old.animate(
        [
          { opacity: 1, transform: "translateY(0) rotateX(0)" },
          { opacity: 0, transform: "translateY(-42%) rotateX(78deg)" },
        ],
        { duration: 260, easing: "ease-in", fill: "backwards" },
      );
      next.animate(
        [
          { opacity: 0, transform: "translateY(45%) rotateX(-76deg)" },
          { opacity: 1, transform: "translateY(0) rotateX(0)" },
        ],
        { delay: 55, duration: 470, easing: ease, fill: "backwards" },
      );
    }
    scheduleProof();
  }

  function autoplayActive() {
    return playing && !interactionPaused;
  }

  function scheduleProof() {
    clearTimeout(flipTimer);
    if (autoplayActive() && proofVisible && !document.hidden)
      flipTimer = setTimeout(flipStat, 3700);
  }

  function canAdvance() {
    return (
      autoplayActive() &&
      demoVisible &&
      !document.hidden &&
      !pending &&
      (scene !== initialScene || initialPhotosSettled)
    );
  }

  function syncMotion() {
    cancelAnimationFrame(scrollFrame);
    if (!canAdvance()) {
      clock.pause();
      return;
    }
    if (clock.currentTime >= slideDuration) {
      showItem(nextAuto, true);
      return;
    }
    clock.play();
    if (!reduced.matches) scrollFrame = requestAnimationFrame(scrollDraft);
  }

  function resetClock() {
    clock?.cancel();
    clock = buttons[current]
      .querySelector(".item-clock i")
      .animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
        duration: slideDuration,
        fill: "both",
      });
    clock.pause();
    clock.onfinish = () => {
      if (canAdvance()) showItem(nextAuto, true);
    };
  }

  function setPlayback(value) {
    const wasPlaying = autoplayActive();
    clearTimeout(resumeTimer);
    interactionPaused = false;
    playing = value;
    examples.dataset.auto = String(value);
    const label = value ? copy.ui.pause : copy.ui.play;
    setIcon(playback, value ? "pause" : "play");
    playback.setAttribute("aria-label", label);
    playback.title = label;
    if (!value) {
      if (wasPlaying) pausedScrollTop = body.scrollTop;
      cancelAutomaticSwap();
    } else if (!wasPlaying && Math.abs(body.scrollTop - pausedScrollTop) > 1) {
      resetClock();
      body.scrollTo({
        top: 0,
        behavior: reduced.matches ? "instant" : "smooth",
      });
    }
    syncMotion();
    scheduleProof();
  }

  function scheduleResume() {
    clearTimeout(resumeTimer);
    if (!interactionPaused) return;
    resumeTimer = setTimeout(() => {
      const focused = document.activeElement;
      if (
        focused !== playback &&
        showcase.contains(focused) &&
        focused.matches(":focus-visible")
      ) {
        return;
      }
      setPlayback(true);
    }, resumeDelay);
  }

  function takeControl() {
    manualTarget = null;
    if (!playing) return;
    if (reduced.matches) {
      setPlayback(false);
      return;
    }
    if (!interactionPaused) {
      pausedScrollTop = body.scrollTop;
      interactionPaused = true;
      cancelAutomaticSwap();
      syncMotion();
      scheduleProof();
    }
    scheduleResume();
  }

  function setPhoto(image, media, alt) {
    image.previousElementSibling.srcset = media.avifSrcset;
    image.removeAttribute("fetchpriority");
    image.decoding = "async";
    image.width = media.width;
    image.height = media.height;
    image.alt = alt;
    image.srcset = media.srcset;
    image.src = media.src;
  }

  async function decodePhoto(image) {
    try {
      await image.decode();
    } catch {
      if (!image.isConnected) return false;
      if (!image.naturalWidth) {
        // A failed AVIF response does not trigger native <picture> fallback.
        image.previousElementSibling.removeAttribute("srcset");
        await Promise.resolve();
        try {
          await image.decode();
        } catch {
          return false;
        }
      }
    }
    return image.complete && image.naturalWidth > 0;
  }

  function discardStaged() {
    staged?.scene.remove();
    staged = undefined;
  }

  function stageItem(index) {
    if (staged?.index === index) return staged;
    discardStaged();
    const item = itemPhotos[index];
    const listing = copy.items[item.id];
    const media = homeItemMedia(item.id);
    const next = scene.cloneNode(false);
    const overlays = document.createElement("div");
    overlays.className = "scene-overlays";
    overlays.append(
      scene.querySelector(".patch").cloneNode(true),
      scene.querySelector(".pins").cloneNode(false),
    );
    next.append(scene.querySelector(".photo-frame").cloneNode(true), overlays);
    next.setAttribute("aria-hidden", "true");
    next.setAttribute("data-staging", "");
    next.removeAttribute("data-first-preview");
    next.removeAttribute("data-ready");
    next.classList.toggle("book-example", item.id === "book");
    const main = next.querySelector(".item-photo");
    const detail = next.querySelector(".patch-photo");
    const mainSizes =
      item.id === "book"
        ? "(max-width: 767px) min(249px, calc(52vw - 20.8px)), (max-width: 900px) calc(23.92vw - 12.44px), min(249px, calc(23.92vw - 20.09px))"
        : heroImageSizes;
    main.sizes = mainSizes;
    main.previousElementSibling.sizes = mainSizes;
    setPhoto(main, media.main, listing.alt);
    setPhoto(detail, media.detail, listing.detailAlt);
    detail.style.objectPosition = `center ${item.detailY}`;
    next.querySelector("figcaption").textContent = listing.caption;
    next.querySelector(".pins").replaceChildren(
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
    // Decode the same connected <picture> that will become visible. A detached
    // image can select another candidate when the browser first lays it out.
    shelf.append(next);
    staged = {
      index,
      scene: next,
      ready: Promise.resolve().then(async () => {
        const loaded = await Promise.all([
          decodePhoto(main),
          decodePhoto(detail),
        ]);
        return loaded.every(Boolean);
      }),
    };
    return staged;
  }

  function leaveCardSnapshot() {
    // The outgoing photo keeps its own text throughout the dissolve. Move the
    // real controls to the incoming scene so there is only one interactive card.
    const snapshot = card.cloneNode(true);
    snapshot.inert = true;
    for (const node of snapshot.querySelectorAll("[id]"))
      node.removeAttribute("id");
    card.after(snapshot);
    snapshot.querySelector(".body").scrollTop = body.scrollTop;
  }

  function select(index) {
    buttons.forEach((button, i) =>
      button.setAttribute("aria-pressed", String(i === index)),
    );
  }

  function clearPending() {
    clearTimeout(loadingTimer);
    if (pending) {
      const button = buttons[pending.index];
      button.removeAttribute("aria-busy");
      delete button.dataset.loading;
      pending = undefined;
    }
  }

  function cancelAutomaticSwap() {
    if (!pending?.automatic) return;
    clearPending();
  }

  async function showItem(index, automatic = false) {
    if (pending?.index === index) return;
    clearPending();
    if (index === current) {
      discardStaged();
      syncMotion();
      return;
    }
    const candidate = stageItem(index);
    const request = { index, automatic };
    const button = buttons[index];
    pending = request;
    button.setAttribute("aria-busy", "true");
    loadingTimer = setTimeout(() => {
      button.dataset.loading = "true";
    }, loadingDelay);
    syncMotion();

    const ready = await candidate.ready;
    if (pending !== request) return;
    clearPending();
    if (!ready) {
      discardStaged();
      nextAuto = (index + 1) % itemPhotos.length;
      if (nextAuto === current) nextAuto = (current + 1) % itemPhotos.length;
      resetClock();
      syncMotion();
      return;
    }
    const item = itemPhotos[index];
    const listing = copy.items[item.id];
    const outgoing = scene;
    const animate = !reduced.matches && demoVisible && !document.hidden;
    if (animate) leaveCardSnapshot();
    staged = undefined;
    scene = candidate.scene;
    scene.querySelector(".scene-overlays").append(card);
    scene.removeAttribute("data-staging");
    scene.removeAttribute("aria-hidden");
    outgoing.setAttribute("aria-hidden", "true");
    outgoing.inert = true;
    if (animate) {
      const fade = scene.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 540,
        easing: "cubic-bezier(.42, 0, .28, 1)",
      });
      fade.finished.then(
        () => outgoing.remove(),
        () => outgoing.remove(),
      );
    } else {
      outgoing.remove();
    }
    current = index;
    select(index);
    nextAuto = (index + 1) % itemPhotos.length;
    demo.dataset.item = item.id;
    find("#basic-title").textContent = listing.basic;
    find("#draft-title").innerHTML = listing.title;
    const intro = listing.showcaseIntro ?? listing.intro;
    body.innerHTML = `<p>${intro}</p><p>- ${listing.bullets.join("<br>- ")}</p><p class="tags">${listing.hashtags.join(" ")}</p>`;
    body.scrollTop = 0;
    pausedScrollTop = 0;
    manualTarget = null;
    measure();
    resetClock();
    syncMotion();
  }

  buttons.forEach((button, index) => {
    button.addEventListener("click", () => {
      takeControl();
      showItem(index);
    });
  });
  examples.addEventListener("keydown", (event) => {
    const index = buttons.indexOf(event.target);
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
          ? buttons.length - 1
          : (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) %
            buttons.length;
    buttons[next].focus();
    buttons[next].click();
  });

  arrows.forEach((button, index) => {
    setIcon(button, index ? "down" : "up");
    button.addEventListener("click", () => {
      const position = manualTarget ?? body.scrollTop;
      takeControl();
      const distance = Math.max(30, body.clientHeight - 24);
      manualTarget = Math.min(
        scrollRange,
        Math.max(0, position + (index ? distance : -distance)),
      );
      body.scrollTo({
        top: manualTarget,
        behavior: reduced.matches ? "instant" : "smooth",
      });
    });
  });
  for (const event of ["pointerdown", "wheel", "focus", "keydown"]) {
    body.addEventListener(event, takeControl, { passive: true });
  }
  body.addEventListener(
    "scroll",
    () => {
      updateArrows();
      if (interactionPaused) scheduleResume();
    },
    { passive: true },
  );
  body.addEventListener("scrollend", () => {
    manualTarget = null;
  });
  showcase.addEventListener("focusin", (event) => {
    if (event.target !== playback && event.target.matches(":focus-visible"))
      takeControl();
  });
  showcase.addEventListener("focusout", () => {
    if (interactionPaused) scheduleResume();
  });
  playback.addEventListener("click", () => setPlayback(!playing));
  reduced.addEventListener("change", () => {
    if (reduced.matches) setPlayback(false);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancelAutomaticSwap();
    syncMotion();
    scheduleProof();
  });
  // One reveal for every overlay, even if the detail photo finishes last.
  // The embedded previews also let the first example survive a failed request.
  Promise.all([...initialScene.querySelectorAll("img")].map(decodePhoto)).then(
    () => {
      initialPhotosSettled = true;
      initialScene.setAttribute("data-ready", "");
      syncMotion();
    },
  );
  new ResizeObserver(measure).observe(body);
  document.fonts.ready.then(measure);
  measure();
  resetClock();
  setPlayback(playing);
  startSectionMotion(
    demo,
    (target, visible) => {
      if (target === demo) {
        demoVisible = visible;
        if (!visible) cancelAutomaticSwap();
        syncMotion();
      } else {
        proofVisible = visible;
        scheduleProof();
      }
    },
    proof,
  );
}
