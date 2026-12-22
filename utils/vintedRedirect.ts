// Vinted Country URL mapping for create listing pages
// Based on Vinted's international domains and their create listing URLs

export const INSTALL_VINTED_DOMAINS = {
  // Main European markets
  FR: "vinted.fr",
  DE: "vinted.de",
  GB: "vinted.co.uk",
  UK: "vinted.co.uk",
  ES: "vinted.es",
  IT: "vinted.it",
  BE: "vinted.be",
  NL: "vinted.nl",
  AT: "vinted.at",
  PL: "vinted.pl",
  CZ: "vinted.cz",
  LT: "vinted.lt",
  DK: "vinted.dk",
  FI: "vinted.fi",
  GR: "vinted.gr",
  HR: "vinted.hr",
  HU: "vinted.hu",
  IE: "vinted.ie",
  RO: "vinted.ro",
  SE: "vinted.se",
  SK: "vinted.sk",
  LU: "vinted.lu",
  PT: "vinted.pt",

  // Other markets
  US: "vinted.com",
  AU: "vinted.com.au",

  // Default fallback
  DEFAULT: "vinted.com",
} as const;

export const VINTED_DOMAINS = {
  ...INSTALL_VINTED_DOMAINS,
  LV: "vinted.lv",
  CA: "vinted.ca",
} as const;

export type VintedCountryCode = keyof typeof VINTED_DOMAINS;

const STRICT_VINTED_COUNTRY_CODES = new Set(
  Object.keys(VINTED_DOMAINS).filter((code) => code !== "DEFAULT"),
);

/**
 * Return a create-listing URL only for an explicitly supported market.
 *
 * The extension helper above intentionally keeps its historical DEFAULT
 * fallback. Mobile web uses this strict variant so an unknown or user-supplied
 * hostname can never become a navigation target.
 */
export function getSafeVintedCreateListingUrl(countryCode: string): string {
  const normalized = String(countryCode || "")
    .trim()
    .toUpperCase();
  if (!STRICT_VINTED_COUNTRY_CODES.has(normalized)) {
    throw new Error("unsupported_country");
  }

  const domain = VINTED_DOMAINS[normalized as VintedCountryCode];
  const url = new URL(`https://www.${domain}/items/new`);
  const allowedHost = `www.${domain}`;
  if (
    url.protocol !== "https:" ||
    url.hostname !== allowedHost ||
    url.pathname !== "/items/new" ||
    url.search ||
    url.hash
  ) {
    throw new Error("unsupported_vinted_url");
  }
  return url.toString();
}

/**
 * Get the appropriate Vinted create listing URL based on user's country
 * @param countryCode ISO 2-letter country code (e.g., 'FR', 'DE', 'US')
 * @returns Full URL to Vinted's create listing page for that country
 */
export function getVintedCreateListingUrl(countryCode?: string): string {
  const normalizedCountry = countryCode?.toUpperCase() as VintedCountryCode;
  const domain = VINTED_DOMAINS[normalizedCountry] || VINTED_DOMAINS.DEFAULT;

  // Vinted's create listing path is consistent across domains
  return `https://www.${domain}/items/new`;
}

/**
 * Detect user's country from various sources and redirect to appropriate Vinted
 * This can be used in the success page or as a utility function
 */
export function detectUserCountryAndGetVintedUrl(): string {
  // Try to detect country from browser/system
  let countryCode: string | undefined;

  // Method 1: Timezone reflects location more reliably than browser language.
  if (typeof Intl !== "undefined") {
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      // Basic timezone to country mapping for major Vinted markets
      const timezoneToCountry: Record<string, string> = {
        "Europe/Paris": "FR",
        "Europe/Berlin": "DE",
        "Europe/London": "UK",
        "Europe/Madrid": "ES",
        "Europe/Rome": "IT",
        "Europe/Brussels": "BE",
        "Europe/Amsterdam": "NL",
        "Europe/Vienna": "AT",
        "Europe/Warsaw": "PL",
        "Europe/Prague": "CZ",
        "Europe/Vilnius": "LT",
        "Europe/Riga": "LV",
        "Europe/Luxembourg": "LU",
        "Europe/Lisbon": "PT",
        "America/New_York": "US",
        "America/Los_Angeles": "US",
        "America/Chicago": "US",
        "America/Toronto": "CA",
        "America/Vancouver": "CA",
        "Australia/Sydney": "AU",
        "Australia/Melbourne": "AU",
        "Australia/Brisbane": "AU",
        "Australia/Adelaide": "AU",
        "Australia/Perth": "AU",
      };
      countryCode = timezoneToCountry[timezone];
    } catch {
      // Fallback if Intl is not available
    }
  }

  // Method 2: Fall back to the browser's regional language.
  if (!countryCode && typeof navigator !== "undefined" && navigator.language) {
    const parts = navigator.language.split("-");
    if (parts.length > 1) {
      countryCode = parts[1];
    }
  }

  return getVintedCreateListingUrl(countryCode);
}

/**
 * Create a smart redirect button that goes to the user's local Vinted
 * Can be used in success.html or other pages
 */
export function createVintedRedirectButton(): string {
  const vintedUrl = detectUserCountryAndGetVintedUrl();
  return `
    <a href="${vintedUrl}" target="_blank" class="btn btn-primary" id="vinted-redirect">
      Start Creating Listings on Vinted
    </a>
    <script>
      // Optional: Update button text based on detected country
      document.addEventListener('DOMContentLoaded', function() {
        const btn = document.getElementById('vinted-redirect');
        const url = '${vintedUrl}';
        if (url.includes('vinted.fr')) {
          btn.textContent = 'Créer des annonces sur Vinted';
        } else if (url.includes('vinted.de')) {
          btn.textContent = 'Erstelle Anzeigen auf Vinted';
        } else if (url.includes('vinted.es')) {
          btn.textContent = 'Crear anuncios en Vinted';
        } else if (url.includes('vinted.it')) {
          btn.textContent = 'Crea annunci su Vinted';
        }
        // Add more language localizations as needed
      });
    </script>
  `;
}
