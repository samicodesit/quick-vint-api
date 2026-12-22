// Current visit, independent of the account's historical first-touch campaign.
// Only a channel label leaves the browser. Never send the referring URL.
export function visitSource() {
  try {
    const url = new URL(window.location.href);
    const utm = url.searchParams.get("utm_source")?.toLowerCase();
    const medium = url.searchParams.get("utm_medium")?.toLowerCase();
    const host = document.referrer ? new URL(document.referrer).hostname : "";
    if (!utm && host === url.hostname) return "internal";
    const channel = utm || host.replace(/^www\./, "");
    if (!channel) return "direct";
    const known =
      /^(reddit|google|bing|instagram|facebook|tiktok|youtube|chatgpt|perplexity|linkedin|x|twitter|pinterest|duckduckgo|email|newsletter)$/;
    const site = channel.match(
      /^(?:(?:m|l|old|www|out)\.)?([a-z]+)\.(?:com|co\.uk|fr|de|nl|it|es|pl|be|pt|ai)$/,
    )?.[1];
    const name = site || (channel === "t.co" ? "x" : channel);
    if (!known.test(name)) return utm ? "campaign" : "referral";
    if (
      utm &&
      /^(cpc|ppc|paid|paid_social|paid_search|ads)$/.test(medium || "")
    )
      return name + "_paid";
    return name;
  } catch {
    return "unknown";
  }
}
