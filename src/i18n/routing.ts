import { DEFAULT_SITE_LOCALE } from "./site.js";
import type { SiteLocale } from "./site.js";

export const LOCALE_FLAGS: Record<SiteLocale, string> = {
  en: "gb",
  fr: "fr",
  de: "de",
  nl: "nl",
  pl: "pl",
  es: "es",
  it: "it",
  pt: "pt",
  el: "gr",
};

/**
 * Returns the absolute path for a given locale and base path.
 *   en + /          → /
 *   en + /pricing   → /pricing
 *   fr + /          → /fr/
 *   fr + /pricing   → /fr/pricing
 */
export function localizedPath(lang: SiteLocale, path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const normalizedPath = cleanPath === "/" ? "/" : cleanPath.replace(/\/$/, "");

  if (lang === DEFAULT_SITE_LOCALE) {
    return normalizedPath;
  }

  if (normalizedPath === "/") {
    return `/${lang}/`;
  }

  return `/${lang}${normalizedPath}`;
}

export function localizedAppPath(locale: SiteLocale, path = "/app"): string {
  if (locale !== "el") return path;
  const url = new URL(path, "https://autolister.app");
  url.searchParams.set("lang", locale);
  return url.pathname + url.search + url.hash;
}
