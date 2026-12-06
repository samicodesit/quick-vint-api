import {
  includeHomepageRedesign,
  reviewHomepage,
} from "../scripts/homepageRedesignBuild.mts";
import {
  readHomepageAssignment,
  LANDING_REDESIGN,
} from "../scripts/homepageExperiment";

export function GET() {
  const script = includeHomepageRedesign
    ? `(() => {
        const root = document.documentElement;
        function apply() {
          const variant = ${reviewHomepage ? '"b"' : `(${readHomepageAssignment.toString()})(undefined, Date.now(), ${JSON.stringify(LANDING_REDESIGN)})?.variant`};
          root.dataset.autolisterAppearance = variant === "b" ? "b" : "a";
          const manifest = document.querySelector('link[rel="manifest"][href$=".webmanifest"]');
          if (manifest && manifest.href.includes("/app/")) {
            manifest.href = variant === "b" ? "/app/arch.webmanifest" : "/app/manifest.webmanifest";
            document.querySelector('link[rel="apple-touch-icon"]').href = variant === "b" ? "/home-listings/arch-180.png" : "/apple-touch-icon.png";
            const icon = document.querySelector('link[rel="icon"]');
            icon.type = variant === "b" ? "image/svg+xml" : "image/png";
            icon.href = variant === "b" ? "/home-listings/arch-icon.svg" : "/favicon-96x96.png";
          }
        }
        apply();
        window.addEventListener("pageshow", apply);
        window.addEventListener("storage", event => {
          if (!event.key || event.key === ${JSON.stringify(LANDING_REDESIGN.key)}) apply();
        });
      })();`
    : "";
  return new Response(script, {
    headers: { "Content-Type": "application/javascript" },
  });
}
