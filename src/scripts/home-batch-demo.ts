const STAGE_DURATIONS_MS = [2400, 2200, 2900, 8100] as const;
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
    const tabs = this.querySelectorAll<HTMLButtonElement>(".draft-tab");
    const forms = this.querySelectorAll<HTMLElement>(".draft-form");
    const showDraft = (index: number) => {
      tabs.forEach((tab, i) => {
        tab.setAttribute("aria-pressed", String(i === index));
        forms[i].hidden = i !== index;
      });
    };
    tabs.forEach((tab, index) => {
      tab.addEventListener(
        "focus",
        () => {
          if (tab.matches(":focus-visible")) {
            this.paused = true;
            this.update(true);
          }
        },
        options,
      );
      tab.addEventListener(
        "click",
        () => {
          this.paused = true;
          showDraft(index);
          this.update(true);
        },
        options,
      );
    });
    const clock = this.querySelector<HTMLElement>(".draft-strip")!;
    clock.style.setProperty(
      "--draft-duration",
      `${STAGE_DURATIONS_MS[DRAFTS_PHASE] / tabs.length}ms`,
    );
    clock.addEventListener(
      "animationiteration",
      (event) => {
        if (event.target !== clock || this.paused) return;
        const index = Array.from(tabs).findIndex(
          (tab) => tab.getAttribute("aria-pressed") === "true",
        );
        if (index + 1 < tabs.length) showDraft(index + 1);
      },
      options,
    );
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
          if (this.phase !== DRAFTS_PHASE) showDraft(0);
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
          if (this.phase === DRAFTS_PHASE) showDraft(0);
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
