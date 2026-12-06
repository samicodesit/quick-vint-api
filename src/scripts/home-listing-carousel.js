import { itemPhotos } from "./home-item-photos";
import { homeItemMedia } from "./home-item-media";
import { startSectionMotion } from "./home-section-motion";

const ease = "cubic-bezier(.22, 1, .36, 1)";
const smooth = (fraction) => (1 - Math.cos(Math.PI * fraction)) / 2;

export function startListingCarousel(scope) {
  const find = (selector) => scope.querySelector(selector);
  const copy = JSON.parse(find("#home-listing-copy").textContent);
  const demo = find(".demo");
  const shelf = find(".scene-shelf");
  const fields = find(".draft-fields");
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
  let demoVisible = false;
  let proofVisible = false;
  let current = 0;
  let wanted = 0;
  let revision = 0;
  let scene = shelf.firstElementChild;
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

  function scheduleProof() {
    clearTimeout(flipTimer);
    if (playing && proofVisible && !document.hidden)
      flipTimer = setTimeout(flipStat, 3700);
  }

  function syncMotion() {
    cancelAnimationFrame(scrollFrame);
    if (playing && demoVisible && !document.hidden && wanted === current) {
      clock.play();
      if (!reduced.matches) scrollFrame = requestAnimationFrame(scrollDraft);
    } else {
      clock.pause();
    }
  }

  function resetClock() {
    clock?.cancel();
    clock = buttons[current]
      .querySelector(".item-clock i")
      .animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], {
        duration: 8200,
        fill: "both",
      });
    clock.pause();
    clock.onfinish = () => {
      if (playing) showItem((current + 1) % itemPhotos.length);
    };
  }

  function setPlayback(value) {
    playing = value;
    examples.dataset.auto = String(value);
    const label = value ? copy.ui.pause : copy.ui.play;
    setIcon(playback, value ? "pause" : "play");
    playback.setAttribute("aria-label", label);
    playback.title = label;
    syncMotion();
    scheduleProof();
  }

  function takeControl() {
    if (playing) setPlayback(false);
    manualTarget = null;
  }

  function setPhoto(image, media, alt) {
    image.previousElementSibling.srcset = media.avifSrcset ?? "";
    image.removeAttribute("fetchpriority");
    image.decoding = "async";
    image.width = media.width;
    image.height = media.height;
    image.alt = alt;
    image.srcset = media.srcset;
    image.src = media.src;
  }

  async function showItem(index) {
    wanted = index;
    const ticket = ++revision;
    fields.getAnimations().forEach((a) => a.cancel());
    buttons.forEach((b, i) =>
      b.setAttribute("aria-pressed", String(i === index)),
    );
    syncMotion();
    if (index === current) return;
    const item = itemPhotos[index];
    const listing = copy.items[item.id];
    const media = homeItemMedia(item.id);
    const next = scene.cloneNode(true);
    next.removeAttribute("aria-hidden");
    next.classList.toggle("book-example", item.id === "book");
    const main = next.querySelector(".item-photo");
    const detail = next.querySelector(".patch-photo");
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
        pin.style.setProperty("--order", i);
        const text = document.createElement("span");
        text.textContent = listing.pins[i];
        pin.append(text);
        return pin;
      }),
    );
    // Keep the readable example in place while the requested image decodes.
    await Promise.allSettled([main.decode(), detail.decode()]);
    if (ticket !== revision) return;
    if (!reduced.matches) {
      const fadeText = fields.animate(
        [
          { opacity: 1, transform: "none" },
          { opacity: 0, transform: "translateY(-3px)" },
        ],
        { duration: 110, easing: "ease-in", fill: "forwards" },
      );
      await fadeText.finished.catch(() => {});
      fadeText.cancel();
    }
    if (ticket !== revision) return;
    const outgoing = scene;
    outgoing.setAttribute("aria-hidden", "true");
    shelf.append(next);
    scene = next;
    if (!reduced.matches) {
      const fade = next.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 430,
        easing: ease,
      });
      fade.finished.then(
        () => outgoing.remove(),
        () => outgoing.remove(),
      );
      main.animate([{ scale: 1.025 }, { scale: 1 }], {
        duration: 580,
        easing: ease,
      });
    } else {
      outgoing.remove();
    }
    current = index;
    demo.dataset.item = item.id;
    find("#basic-title").textContent = listing.basic;
    find("#draft-title").innerHTML = listing.title;
    body.innerHTML = `<p>${listing.intro}</p><p>- ${listing.bullets.join("<br>- ")}</p><p class="tags">${listing.hashtags.join(" ")}</p>`;
    body.scrollTop = 0;
    manualTarget = null;
    if (!reduced.matches)
      fields.animate(
        [
          { opacity: 0, transform: "translateY(5px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 340, easing: ease },
      );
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
  body.addEventListener("scroll", updateArrows, { passive: true });
  body.addEventListener("scrollend", () => {
    manualTarget = null;
  });
  find(".showcase").addEventListener("focusin", (event) => {
    if (event.target !== playback && event.target.matches(":focus-visible"))
      takeControl();
  });
  playback.addEventListener("click", () => {
    if (!playing) {
      resetClock();
      body.scrollTo({
        top: 0,
        behavior: reduced.matches ? "instant" : "smooth",
      });
    }
    setPlayback(!playing);
  });
  reduced.addEventListener("change", () => {
    if (reduced.matches) takeControl();
  });
  document.addEventListener("visibilitychange", () => {
    syncMotion();
    scheduleProof();
  });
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
        syncMotion();
      } else {
        proofVisible = visible;
        scheduleProof();
      }
    },
    proof,
  );
}
