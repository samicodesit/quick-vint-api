class BatchListingDemo extends HTMLElement {
  private timer?: number;
  private observer?: IntersectionObserver;
  private events?: AbortController;
  private paused = false;
  private visible = false;
  private phase = 2;
  private durations = [2300, 2500, 4600];

  connectedCallback() {
    this.events = new AbortController();
    const options = { signal: this.events.signal };
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    this.paused = motion.matches;
    this.phase = this.paused ? 2 : 0;
    this.querySelector<HTMLElement>(".batch-controls")!.hidden = false;
    this.querySelectorAll<HTMLButtonElement>("[data-step]").forEach(
      (button, index) => {
        button.addEventListener(
          "click",
          () => {
            this.paused = true;
            this.phase = index;
            this.update();
          },
          options,
        );
      },
    );
    this.querySelector("button.batch-play")!.addEventListener(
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
          this.phase = 2;
          this.update();
        }
      },
      options,
    );
    document.addEventListener(
      "visibilitychange",
      () => this.schedule(),
      options,
    );
    this.observer = new IntersectionObserver(
      ([entry]) => {
        this.visible = entry.intersectionRatio >= 0.3;
        this.schedule();
      },
      { threshold: 0.3 },
    );
    this.observer.observe(this);
    this.update();
  }

  disconnectedCallback() {
    this.events?.abort();
    this.observer?.disconnect();
    window.clearTimeout(this.timer);
  }

  private update() {
    this.dataset.phase = String(this.phase);
    this.toggleAttribute("data-paused", this.paused);
    this.querySelectorAll("[data-step]").forEach((button, i) => {
      button.setAttribute("aria-pressed", String(this.phase === i));
    });
    this.querySelector(".batch-play")!.setAttribute(
      "aria-label",
      (this.paused ? this.dataset.play : this.dataset.pause)!,
    );
    this.schedule();
  }

  private schedule() {
    window.clearTimeout(this.timer);
    if (!this.visible || this.paused || document.hidden) return;
    this.timer = window.setTimeout(() => {
      this.phase = (this.phase + 1) % this.durations.length;
      this.update();
    }, this.durations[this.phase]);
  }
}

if (!customElements.get("batch-listing-demo"))
  customElements.define("batch-listing-demo", BatchListingDemo);
