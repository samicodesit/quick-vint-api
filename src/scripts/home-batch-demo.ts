const STAGE_DURATIONS_MS = [3200, 2800, 3600, 4400] as const;
const DRAFTS_PHASE = STAGE_DURATIONS_MS.length - 1;

class BatchListingDemo extends HTMLElement {
  private observer?: IntersectionObserver;
  private events?: AbortController;
  private paused = false;
  private visible = false;
  private phase = DRAFTS_PHASE;

  connectedCallback() {
    this.events = new AbortController();
    const options = { signal: this.events.signal };
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const buttons = this.querySelectorAll<HTMLButtonElement>("[data-step]");
    this.visible = false;
    this.paused = motion.matches;
    this.phase = this.paused ? DRAFTS_PHASE : 0;
    this.querySelector<HTMLElement>(".batch-controls")!.hidden = false;

    buttons.forEach((button, index) => {
      button.style.setProperty(
        "--stage-duration",
        `${STAGE_DURATIONS_MS[index]}ms`,
      );
      button.addEventListener(
        "click",
        () => {
          this.paused = true;
          this.phase = index;
          this.update(true);
        },
        options,
      );
      // The visible meter is the clock, so resuming preserves its position.
      button.querySelector(".stage-progress")!.addEventListener(
        "animationend",
        () => {
          if (index !== this.phase || this.paused) return;
          this.phase = (index + 1) % buttons.length;
          this.update();
        },
        options,
      );
    });
    this.querySelector(".generate-cue")!.addEventListener(
      "click",
      () => {
        buttons[DRAFTS_PHASE].click();
        buttons[DRAFTS_PHASE].focus({ preventScroll: true });
      },
      options,
    );
    this.querySelector(".batch-play")!.addEventListener(
      "click",
      () => {
        this.paused = !this.paused;
        this.update();
      },
      options,
    );
    motion.addEventListener(
      "change",
      () => {
        if (motion.matches) {
          this.paused = true;
          this.phase = DRAFTS_PHASE;
          this.update();
        }
      },
      options,
    );
    document.addEventListener(
      "visibilitychange",
      () => this.updatePlayback(),
      options,
    );
    this.observer = new IntersectionObserver(
      ([entry]) => {
        this.visible = entry.intersectionRatio >= 0.3;
        this.updatePlayback();
      },
      { threshold: 0.3 },
    );
    this.observer.observe(this);
    this.update();
  }

  disconnectedCallback() {
    this.events?.abort();
    this.observer?.disconnect();
    this.removeAttribute("data-running");
  }

  private update(inspect = false) {
    this.toggleAttribute("data-inspect", inspect);
    this.dataset.phase = String(this.phase);
    this.querySelector<HTMLButtonElement>(".generate-cue")!.disabled =
      this.phase !== 2;
    this.toggleAttribute("data-paused", this.paused);
    this.querySelectorAll("[data-step]").forEach((button, i) => {
      button.setAttribute("aria-pressed", String(this.phase === i));
    });
    this.querySelector(".batch-play")!.setAttribute(
      "aria-label",
      (this.paused ? this.dataset.play : this.dataset.pause)!,
    );
    this.updatePlayback();
  }

  private updatePlayback() {
    this.toggleAttribute(
      "data-running",
      this.visible && !document.hidden && !this.paused,
    );
  }
}

if (!customElements.get("batch-listing-demo"))
  customElements.define("batch-listing-demo", BatchListingDemo);
