// Time zones are presentation hints. Stripe's original timestamp remains the
// source of truth for access, cancellation, delivery retries and billing evidence.
type Address = {
  country?: string | null;
  postal_code?: string | null;
  city?: string | null;
  state?: string | null;
};
type Payment =
  | string
  | { billing_details?: { address?: Address | null } }
  | null;
type ZoneSource = { metadata?: Record<string, string> | null };
type Customer = ZoneSource & {
  address?: Address | null;
  invoice_settings?: { default_payment_method?: Payment };
};
type Subscription = ZoneSource & { default_payment_method?: Payment };

function namedZone(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > 64 ||
    !/^[A-Za-z]+\/[A-Za-z_-]+(?:\/[A-Za-z_-]+)?$/.test(value)
  )
    return;
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return;
  }
}

export function subscriptionTimeZone(value: unknown) {
  const zone = namedZone(value);
  return zone
    ? { subscription_data: { metadata: { checkout_time_zone: zone } } }
    : {};
}

function paymentAddress(payment?: Payment) {
  return typeof payment === "object" ? payment?.billing_details?.address : null;
}

function locationName(zone: string) {
  const city = zone.split("/").pop()!.replace(/_/g, " ");
  return (
    (
      {
        Calcutta: "Kolkata",
        Katmandu: "Kathmandu",
        Kiev: "Kyiv",
        Canary: "Canary Islands",
      } as Record<string, string>
    )[city] ?? city
  );
}

// Only use a US state by itself when its clocks agree statewide. Split
// states need a finer location or an explicit zone (49 CFR part 71).
function usStateZone(state: string) {
  if (/^(CT|DC|DE|GA|MA|MD|ME|NC|NH|NJ|NY|OH|PA|RI|SC|VA|VT|WV)$/.test(state))
    return "America/New_York";
  if (/^(AL|AR|IA|IL|LA|MN|MO|MS|OK|WI)$/.test(state)) return "America/Chicago";
  if (/^(CO|MT|NM|UT|WY)$/.test(state)) return "America/Denver";
  if (/^(CA|WA)$/.test(state)) return "America/Los_Angeles";
  if (state === "HI") return "Pacific/Honolulu";
}

function billingZone(date: Date, customer: Customer, sub: Subscription) {
  const addresses = [
    customer.address,
    paymentAddress(sub.default_payment_method),
    paymentAddress(customer.invoice_settings?.default_payment_method),
  ];
  const country = addresses
    .find((a) => a?.country)
    ?.country?.trim()
    .toUpperCase();
  if (!country || !/^[A-Z]{2}$/.test(country)) return;
  // Node exposes either the current Intl.Locale method or its older accessor.
  const locale = new Intl.Locale("und-" + country) as Intl.Locale & {
    getTimeZones?: () => string[] | undefined;
    timeZones?: string[];
  };
  const zones = locale.getTimeZones?.() ?? locale.timeZones ?? [];
  if (zones.length < 2) return zones[0];

  for (const address of addresses) {
    if (address?.country?.trim().toUpperCase() !== country) continue;
    if (country === "US" && address.state) {
      const zone = usStateZone(address.state.trim().toUpperCase());
      if (zone) return zone;
    }
    const postal = address.postal_code?.trim() ?? "";
    if (country === "ES" && /^(?:0[1-9]|[1-4]\d|5[0-2])\d{3}$/.test(postal)) {
      if (/^(35|38)/.test(postal)) return "Atlantic/Canary";
      return /^(51|52)/.test(postal) ? "Africa/Ceuta" : "Europe/Madrid";
    }
    if (country === "PT" && /^[1-9]\d{3}(?:-\d{3})?$/.test(postal)) {
      if (/^9[5-9]/.test(postal)) return "Atlantic/Azores";
      return postal.startsWith("9") ? "Atlantic/Madeira" : "Europe/Lisbon";
    }
    const city = address.city?.trim().toLowerCase();
    const matching = zones.find(
      (zone) => locationName(zone).toLowerCase() === city,
    );
    if (matching) return matching;
  }
  // Some countries have several historical zones but identical clocks on
  // this date. Never assume the first zone if any current offsets differ.
  function clock(timeZone: string) {
    return date.toLocaleString("en-GB", { timeZone });
  }
  const first = clock(zones[0]);
  return zones.every((zone) => clock(zone) === first) ? zones[0] : undefined;
}

export function formatAccessEnd(
  end: number,
  customer: Customer = {},
  sub: Subscription = {},
) {
  const date = new Date(end * 1000);
  const zone =
    namedZone(customer.metadata?.time_zone) ??
    namedZone(customer.metadata?.timezone) ??
    namedZone(sub.metadata?.time_zone) ??
    namedZone(sub.metadata?.timezone) ??
    namedZone(sub.metadata?.checkout_time_zone) ??
    billingZone(date, customer, sub);
  const stamp = date.toLocaleString("en-GB", {
    timeZone: zone ?? "UTC",
    dateStyle: "long",
    timeStyle: "short",
  });
  return !zone || zone === "UTC"
    ? stamp + " UTC"
    : stamp + " (" + locationName(zone) + " time)";
}
