/** Keep server-rendered results readable before hydration and with reduced motion. */
export function startSectionMotion(
  hero: Element,
  onVisibility: (target: Element, visible: boolean) => void,
  proof: Element,
) {
  const portrait = document.querySelector<HTMLImageElement>(
    ".pricing-portrait img[data-src][data-srcset]",
  );
  function loadPortrait() {
    if (!portrait?.dataset.src || !portrait.dataset.srcset) return;
    portrait.srcset = portrait.dataset.srcset;
    portrait.src = portrait.dataset.src;
  }

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  if (!("IntersectionObserver" in window)) {
    onVisibility(hero, true);
    onVisibility(proof, true);
    loadPortrait();
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const section = entry.target;
        const visible = entry.intersectionRatio >= 0.3;
        if (section === hero || section === proof) {
          onVisibility(section, visible);
        } else if (visible) {
          observer.unobserve(section);
          if (section === portrait) {
            loadPortrait();
            continue;
          }
          if (reduced.matches) continue;
          section.classList.add("arch-revealed");
          const values = section.querySelectorAll<HTMLElement>("[data-count]");
          if (!values.length) continue;
          const start = performance.now();
          function advance(now: number) {
            const progress = reduced.matches
              ? 1
              : Math.min(1, (now - start) / 700);
            for (const value of values) {
              const min = Number(value.dataset.min || 0);
              value.textContent = String(
                Math.round(
                  min + (Number(value.dataset.count) - min) * progress,
                ),
              );
            }
            if (progress < 1) requestAnimationFrame(advance);
          }
          advance(start);
        }
      }
    },
    { threshold: 0.3 },
  );
  observer.observe(hero);
  observer.observe(proof);
  if (portrait) observer.observe(portrait);
  for (const section of document.querySelectorAll(
    ".comparison-grid, .proof-layout, .transfer-art",
  ))
    observer.observe(section);
}
