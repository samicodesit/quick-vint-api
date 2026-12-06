type ExampleCopy = {
  intro: string;
  friendlyIntro: string;
  neck: string;
  waist: string;
  sleeve: string;
  note: string;
};

class ListingStyleDemo extends HTMLElement {
  private readonly onChange = () => this.update(true);

  connectedCallback() {
    this.update(false);
    this.addEventListener("change", this.onChange);
  }

  disconnectedCallback() {
    this.removeEventListener("change", this.onChange);
  }

  private update(interactive: boolean) {
    const body = this.querySelector<HTMLElement>(".draft-body");
    const form = this.querySelector("form");
    if (!form || !body || !this.dataset.copy) return;
    const copy: ExampleCopy = JSON.parse(this.dataset.copy);
    const settings = new FormData(form);
    const animate =
      interactive && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const earlier = new Map<string, DOMRect>();
    const previousHeight = body.getBoundingClientRect().height;
    if (animate) {
      for (const word of body.querySelectorAll<HTMLElement>("[data-word]")) {
        earlier.set(word.dataset.word!, word.getBoundingClientRect());
      }
    }
    body.getAnimations().forEach((animation) => animation.cancel());

    // Keep word identities across line breaks, including bullet-to-paragraph changes.
    function phrase(text: string, key: string) {
      const fragment = document.createDocumentFragment();
      text.split(" ").forEach((word, i) => {
        const span = document.createElement("span");
        span.dataset.word = `${key}/${word}/${i}`;
        span.textContent = word;
        if (i) fragment.append(" ");
        fragment.append(span);
      });
      return fragment;
    }

    const intro = document.createElement("p");
    const opening =
      settings.get("tone") === "friendly" ? copy.friendlyIntro : copy.intro;
    intro.append(
      phrase(opening + (settings.has("emojis") ? " 🖤" : ""), "intro"),
    );
    const details: (keyof ExampleCopy)[] = ["neck", "waist"];
    if (settings.get("length") === "long") details.push("sleeve");
    const bullets = settings.get("format") === "bullets";
    const detailBlock = document.createElement(bullets ? "ul" : "p");
    details.forEach((key, index) => {
      const words = phrase(copy[key], key);
      if (bullets) {
        const item = document.createElement("li");
        item.append(words);
        detailBlock.append(item);
      } else {
        if (index) detailBlock.append(" ");
        detailBlock.append(words);
      }
    });
    body.replaceChildren(intro, detailBlock);
    if (settings.has("note")) {
      const note = document.createElement("p");
      note.className = "seller-note";
      note.append(phrase(copy.note, "note"));
      body.append(note);
    }
    if (!animate) return;

    const height = body.getBoundingClientRect().height;
    const words = Array.from(body.querySelectorAll<HTMLElement>("[data-word]"));
    const positions = words.map((word) => word.getBoundingClientRect());
    const easing = "cubic-bezier(.22,.75,.22,1)";
    words.forEach((word, i) => {
      const from = earlier.get(word.dataset.word!);
      const to = positions[i];
      const dx = from ? from.x - to.x : 0;
      const dy = from ? from.y - to.y : 5;
      const distance = Math.hypot(dx, dy);
      if (distance < 1) return;
      // Rewrapped words settle into their new line without crossing other text.
      const travel = Math.min(1, 14 / distance);
      const start = {
        transform: `translate(${dx * travel}px, ${dy * travel}px)`,
        opacity: from && distance <= 14 ? 1 : 0,
      };
      word.animate([start, { transform: "translate(0,0)", opacity: 1 }], {
        duration: from ? 230 : 190,
        easing,
      });
    });
    if (Math.abs(height - previousHeight) > 1) {
      body.animate(
        [{ height: previousHeight + "px" }, { height: height + "px" }],
        {
          duration: 230,
          easing,
        },
      );
    }
  }
}

if (!customElements.get("listing-style-demo")) {
  customElements.define("listing-style-demo", ListingStyleDemo);
}
