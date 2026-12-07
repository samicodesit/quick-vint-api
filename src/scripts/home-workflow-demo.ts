type ExampleCopy = {
  intro: string;
  friendlyIntro: string;
  details: string[];
  hashtags: string;
  title: string;
};

class ListingStyleDemo extends HTMLElement {
  private examples?: Record<string, ExampleCopy>;
  private readonly onChange = (event: Event) => {
    const titleOnly =
      event.target instanceof HTMLSelectElement &&
      event.target.name === "titleLanguage";
    this.update(true, titleOnly);
  };

  connectedCallback() {
    // The server already rendered the default example. Only reconcile restored inputs.
    const inputs = this.querySelectorAll<HTMLInputElement>("input");
    if (
      Array.from(inputs).some(
        (input) => input.checked !== input.defaultChecked,
      ) ||
      Array.from(this.querySelectorAll("select")).some(
        (select) => select.value !== this.lang,
      )
    ) {
      this.update(false);
    }
    this.addEventListener("change", this.onChange);
  }

  disconnectedCallback() {
    this.removeEventListener("change", this.onChange);
  }

  private update(interactive: boolean, titleOnly = false) {
    const body = this.querySelector<HTMLElement>(".draft-body");
    const form = this.querySelector("form");
    if (!form || !body || !this.dataset.copy) return;
    const settings = new FormData(form);
    const examples = (this.examples ??= JSON.parse(this.dataset.copy) as Record<
      string,
      ExampleCopy
    >);
    const titleLang = String(settings.get("titleLanguage"));
    const heading = this.querySelector<HTMLHeadingElement>(".draft-heading h3");
    if (heading && heading.lang !== titleLang && examples[titleLang]) {
      heading.lang = titleLang;
      heading.textContent = examples[titleLang].title;
    }
    if (titleOnly) return;
    const descLang = String(settings.get("descriptionLanguage"));
    const copy = examples[descLang];
    if (!copy) return;
    body.lang = descLang;
    const animate =
      interactive && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const earlier = new Map<string, DOMRect>();
    const previousHeight = animate ? body.getBoundingClientRect().height : 0;
    if (animate) {
      // Defer measuring the server-rendered words until a visitor changes a setting.
      for (const line of body.querySelectorAll<HTMLElement>("[data-phrase]")) {
        line.replaceChildren(
          phrase(line.textContent || "", line.dataset.phrase!),
        );
      }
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
      phrase(
        opening + (settings.has("emojis") ? `\u00a0${this.dataset.emoji}` : ""),
        "intro",
      ),
    );
    const details =
      settings.get("length") === "long"
        ? copy.details
        : copy.details.slice(0, 1);
    const bullets = settings.get("format") === "bullets";
    const detailBlock = document.createElement(bullets ? "ul" : "p");
    details.forEach((text, index) => {
      const words = phrase(text, `detail-${index}`);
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
      note.lang = this.lang;
      note.append(phrase(this.dataset.note || "", "note"));
      body.append(note);
    }
    if (settings.has("hashtags")) {
      const tags = document.createElement("p");
      tags.className = "draft-hashtags";
      tags.append(phrase(copy.hashtags, "hashtags"));
      body.append(tags);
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
