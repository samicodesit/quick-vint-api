export function GET() {
  const script = `(() => {
    document.documentElement.dataset.autolisterAppearance = "b";
    const manifest = document.querySelector('link[rel="manifest"][href$=".webmanifest"]');
    if (manifest && manifest.href.includes("/app/")) {
      manifest.href = "/app/arch.webmanifest";
      const touch = document.querySelector('link[rel="apple-touch-icon"]');
      if (touch) touch.href = "/home-listings/arch-180.png";
      const icon = document.querySelector('link[rel="icon"]');
      if (icon) {
        icon.type = "image/svg+xml";
        icon.href = "/home-listings/arch-icon.svg";
      }
    }
  })();`;
  return new Response(script, {
    headers: { "Content-Type": "application/javascript" },
  });
}
