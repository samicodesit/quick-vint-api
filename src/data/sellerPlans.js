import billing from "./billingCopy.json";
import catalog from "./sellerPlans.json";

const data = { billing, catalog };
export { mountSellerPlans };

// Shared locale resolver
function normalizeLocale(language) {
  const value = String(language || "en")
    .toLowerCase()
    .split(/[-_]/)[0];
  const code = value === "cs" ? "cz" : value;
  return Object.hasOwn(data.billing, code) ? code : "en";
}

// Shared plan renderer
// Bundled for the app and MV3 by sync-shared-translations.mjs.
// All values are fixed catalog entries. The API independently resolves the price.
function mountSellerPlans(
  host,
  language,
  initial,
  checkout,
  reposition = () => {},
) {
  const locale = normalizeLocale(language);
  const c = data.billing[locale];
  const money = new Intl.NumberFormat(locale === "cz" ? "cs" : locale, {
    style: "currency",
    currency: "EUR",
  });
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    if (tag === "button") node.type = "button";
    return node;
  };
  const root = el("div", "al-offer");
  const css = el(
    "style",
    "",
    `
.al-offer{display:grid;gap:14px;min-width:0;font:inherit;color:#111315;line-height:1.35;--accent:var(--autolister-arch-action,#111315)}
.al-offer *{box-sizing:border-box}
.al-offer button{margin:0;border:0;font:inherit;letter-spacing:normal;text-transform:none;cursor:pointer;user-select:none;-webkit-user-select:none;appearance:none;color:inherit;min-width:0;box-shadow:none;background:none;line-height:1.3}
.al-offer button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.al-offer button:disabled{opacity:.64;cursor:progress}
.al-offer .al-benefits{display:grid;gap:8px;margin:0 2px 3px;padding:0;list-style:none}
.al-offer .al-feature{display:flex;align-items:center;gap:10px;font-size:13px;font-weight:500;color:#383b40}
.al-offer .al-feature svg{width:18px;height:18px;flex:none;color:var(--accent)}
.al-offer .al-badge{display:inline-block;vertical-align:middle;border-radius:6px;padding:3px 6px;background:#d9f6ec;color:#086149;font-size:11px;line-height:1.15;font-weight:650;margin-inline-start:6px;white-space:nowrap}
.al-offer .al-intervals{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border-radius:13px;background:var(--autolister-arch-stone,#f3f2ee);padding:4px;gap:2px}
.al-offer .al-interval{padding:7px 3px;white-space:normal;overflow-wrap:anywhere;min-height:36px;font-size:13px;font-weight:600;text-align:center;border-radius:10px;color:#5c5f66}
.al-offer .al-interval[aria-pressed=true]{color:#111315;background:white;box-shadow:0 1px 5px #11131520}
.al-offer .al-items{display:grid;gap:9px}
.al-offer .al-row{display:grid;align-items:center;text-align:left;width:100%;padding:14px;grid-template-columns:18px minmax(0,1fr) auto;gap:12px;border:1px solid #deded7;border-radius:14px;background:white;white-space:normal;font-size:16px;font-weight:650;font-variant-numeric:tabular-nums}
.al-offer .al-row:before{content:"";box-sizing:border-box;width:18px;height:18px;border:1.5px solid #a3aba6;border-radius:50%}
.al-offer .al-row[aria-pressed=true]{border-color:var(--accent);background:var(--autolister-arch-tint,#ebf3ee);box-shadow:inset 0 0 0 1px var(--accent)}
.al-offer .al-row[aria-pressed=true]:before{background:white;border:5px solid var(--accent)}
.al-offer .al-row:hover{border-color:var(--accent)}
.al-offer .al-label{overflow-wrap:anywhere}
.al-offer .al-price{text-align:right;font-size:18px;letter-spacing:normal;white-space:nowrap;font-variant-numeric:tabular-nums}
.al-offer .al-period{font-size:.77em;font-weight:500;letter-spacing:normal;white-space:nowrap;color:var(--autolister-arch-muted,#5c5f66)}
.al-offer .al-detail{display:block;color:#5c5f66;font-size:13px;letter-spacing:normal;font-weight:450;margin-top:3px}
.al-offer .al-rules{display:grid;gap:6px;margin:0;padding:10px 12px;border-radius:12px;background:var(--autolister-arch-stone,#f3f2ee);color:#383b40;font-size:13px}
.al-offer .al-rule{display:grid;grid-template-columns:auto auto;gap:5px;align-items:baseline;justify-content:space-between}
.al-offer .al-cost{white-space:nowrap;font-weight:650;color:#191b1d}
.al-offer .al-buy{display:block;background:var(--accent);color:white;border-radius:12px;width:100%;min-height:48px;padding:12px;font-size:15px;text-align:center;font-weight:650}
.al-offer .al-buy:hover{background:var(--autolister-arch-hover,#26292e)}
.al-offer .al-wallet{display:grid;gap:8px;min-width:0}
.al-offer .al-wallet[hidden]{display:none}
.al-offer .al-wallet:not([hidden])+.al-buy{background:white;color:var(--accent);border:1px solid #deded7;min-height:40px;padding:8px}
.al-offer .al-wallet label{line-height:1.45;display:flex;align-items:flex-start;gap:8px;font-size:12px;color:#383b40}
.al-offer .al-wallet label a{display:inline;padding:0;margin:0;font:inherit;line-height:inherit;text-decoration:underline;color:var(--accent)}
.al-offer .al-wallet input{margin:2px;accent-color:var(--accent)}
.al-offer .al-terms{text-align:center;color:#5c5f66;font-size:12px;margin-top:-5px}
.al-offer .al-row{min-height:76px}
.al-offer .al-terms{display:grid}
.al-offer .al-terms>*{grid-area:1/1}
.al-offer .al-terms [aria-hidden]{visibility:hidden;pointer-events:none}
@media(prefers-reduced-motion:no-preference){
  .al-offer .al-interval{transition:background-color .16s ease,color .16s ease,box-shadow .16s ease}
  .al-offer .al-row{animation:al-price-in .18s ease-out}
  @keyframes al-price-in{from{opacity:.55;transform:translateY(2px)}to{opacity:1;transform:none}}
}
@media(max-width:410px){.al-offer .al-row{padding:12px 10px;gap:8px;font-size:15px}.al-offer .al-price{font-size:16px}.al-offer .al-interval{font-size:12px}.al-offer .al-badge{font-size:10px;padding:3px 4px;margin-inline-start:4px}.al-offer .al-detail{font-size:12px}}
`,
  );
  let mode = initial === "packs" ? "once" : initial,
    selected = 0,
    pending = false;
  const benefits = el("ul", "al-benefits");
  for (const [text, path] of [
    [
      c.listingBenefit,
      "M4 5h10M4 10h8M4 15h5M12 20l1-4 7-7 3 3-7 7zM18 11l3 3",
    ],
    [c.modelBenefit, "M8 3a4 4 0 0 0 8 0l6 3-2 6-3-1v10H7V11l-3 1-2-6z"],
    [c.batchBenefit, "M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5"],
  ]) {
    const row = el("li", "al-feature");
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns, "svg"),
      shape = document.createElementNS(ns, "path");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    shape.setAttribute("d", path);
    shape.setAttribute("fill", "none");
    shape.setAttribute("stroke", "currentColor");
    shape.setAttribute("stroke-width", "1.8");
    shape.setAttribute("stroke-linejoin", "round");
    shape.setAttribute("stroke-linecap", "round");
    icon.append(shape);
    row.append(icon, el("span", "", text));
    benefits.append(row);
  }
  const tabs = el("div", "al-intervals");
  const rows = el("div", "al-items");
  const rules = el("div", "al-rules");
  for (const rule of [c.frontRule, c.backRule]) {
    const [label, cost] = rule.split(" · ");
    const row = el("div", "al-rule");
    row.append(el("span", "", label), el("span", "al-cost", cost));
    rules.append(row);
  }
  const submit = el("button", "al-buy seller-submit");
  submit.dataset.planSubmit = "";
  submit.value = "submit";
  const terms = el("div", "al-terms");
  const activeTerms = el("span", "");
  terms.append(activeTerms);
  for (const text of [c.terms, c.monthlyTerms, c.annualTerms]) {
    const measure = el("span", "", text);
    measure.setAttribute("aria-hidden", "true");
    terms.append(measure);
  }
  const pick = (index) => {
    selected = index;
    const [id, count] = data.catalog[mode][index];
    Array.from(rows.children).forEach((row, i) =>
      row.setAttribute("aria-pressed", String(i === index)),
    );
    const annualTab = tabs.querySelector('[value="annual"]');
    const planIndex = mode === "once" ? 0 : index;
    const saving = Math.floor(
      100 *
        (1 -
          data.catalog.annual[planIndex][2] /
            (12 * data.catalog.monthly[planIndex][2])),
    );
    annualTab.replaceChildren(c.annual);
    annualTab.append(el("span", "al-badge", "−" + saving + "%"));
    const amount = money.format(data.catalog[mode][index][2] / 100);
    const label = c.pay + " " + amount;
    submit.textContent = label;
    submit.setAttribute(
      "aria-label",
      label +
        " · " +
        (mode === "once"
          ? c.creditCount.replace("{credits}", count)
          : id === "starter"
            ? "Starter"
            : "Pro"),
    );
    root.dispatchEvent(
      new CustomEvent("seller-selection", {
        bubbles: true,
        detail: { id, mode },
      }),
    );
  };
  function render() {
    const once = mode === "once",
      annual = mode === "annual";
    for (const tab of tabs.children)
      tab.setAttribute("aria-pressed", String(tab.value === mode));
    rows.replaceChildren();
    data.catalog[mode].forEach(([id, count, cents], i) => {
      const option = el("button", "al-row");
      option.value = id;
      const label = el(
        "span",
        "al-label",
        once
          ? c.creditCount.replace("{credits}", count)
          : id === "starter"
            ? "Starter"
            : "Pro",
      );
      if (mode === "monthly" && i === 1)
        label.append(el("span", "al-badge", c.moreCredits));
      if (!once)
        label.append(
          el(
            "span",
            "al-detail",
            c.creditCount.replace("{credits}", count) + c.perMonth,
          ),
        );
      const amount = el("span", "al-price", money.format(cents / 100));
      if (annual) amount.append(el("span", "al-period", c.perYear));
      if (annual)
        amount.append(
          el("span", "al-detail", money.format(cents / 1200) + c.perMonth),
        );
      else if (!once) amount.append(el("span", "al-detail", c.monthly));
      option.append(label, amount);
      option.onclick = () => pick(i);
      rows.append(option);
    });
    pick(selected);
    activeTerms.textContent = once
      ? c.terms
      : annual
        ? c.annualTerms
        : c.monthlyTerms;
    reposition();
  }
  for (const [key, text] of [
    ["monthly", c.monthly],
    ["annual", c.annual],
    ["once", c.oneTime],
  ]) {
    const button = el("button", "al-interval", text);
    button.value = key;
    button.onclick = () => {
      if (pending || mode === key) return;
      if (mode === "once" || key === "once") selected = 0;
      mode = key;
      render();
    };
    button.onkeydown = (e) => {
      const list = Array.from(tabs.children);
      const n = list.indexOf(button);
      const next = {
        ArrowLeft: (n + 2) % 3,
        ArrowRight: (n + 1) % 3,
        Home: 0,
        End: 2,
      }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      list[next].click();
      list[next].focus({ preventScroll: true });
    };
    tabs.append(button);
  }
  submit.onclick = async () => {
    if (pending) return;
    pending = true;
    const [id] = data.catalog[mode][selected];
    const controls = root.querySelectorAll("button");
    controls.forEach((button) => (button.disabled = true));
    try {
      await checkout(id, mode, submit);
    } finally {
      pending = false;
      controls.forEach((button) => (button.disabled = false));
    }
  };
  const wallet = el("div", "al-wallet");
  wallet.hidden = true;
  root.append(css, benefits, tabs, rows, rules, wallet, submit, terms);
  if (initial === "packs") tabs.remove();
  host.replaceChildren(root);
  render();
}
