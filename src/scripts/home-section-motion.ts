/** Keep server-rendered results readable before hydration and with reduced motion. */
export function startSectionMotion(
  hero: Element,
  onVisibility: (target: Element, visible: boolean) => void,
  proof: Element,
) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  if (!("IntersectionObserver" in window)) {
    onVisibility(hero, true);
    onVisibility(proof, true);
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
  for (const section of document.querySelectorAll(
    ".comparison-grid, .proof-layout, .transfer-art",
  ))
    observer.observe(section);
}
