const WEEK = 7 * 86_400_000;
const ARTICLE_PATH = /^\/(?:de\/|fr\/|nl\/)?blog\/[a-z0-9-]+$/;

// Compacted website clicks retain their button reference without the page.
// Shared references such as blog_end_en cannot identify an article.
const articleByReference = new Map([
  ["blog_items_not_selling_en", "/blog/why-are-my-vinted-items-not-selling"],
  [
    "blog_items_not_selling_fr",
    "/fr/blog/pourquoi-mes-articles-vinted-ne-se-vendent-pas",
  ],
  [
    "blog_items_not_selling_de",
    "/de/blog/warum-verkaufen-sich-meine-vinted-artikel-nicht",
  ],
  [
    "blog_items_not_selling_nl",
    "/nl/blog/waarom-verkopen-mijn-vinted-items-niet",
  ],
  ["blog_christmas_gifts_en", "/blog/sell-unwanted-christmas-gifts-on-vinted"],
  ["blog_christmas_gifts_fr", "/fr/blog/revendre-cadeaux-noel-vinted"],
  [
    "blog_christmas_gifts_de",
    "/de/blog/ungewollte-weihnachtsgeschenke-auf-vinted-verkaufen",
  ],
  [
    "blog_christmas_gifts_nl",
    "/nl/blog/ongewenste-kerstcadeaus-verkopen-op-vinted",
  ],
  [
    "blog_description_formula",
    "/blog/how-to-write-vinted-descriptions-that-sell",
  ],
  [
    "blog_how-to-write-vinted-descriptions-that-sell_end",
    "/blog/how-to-write-vinted-descriptions-that-sell",
  ],
  [
    "blog_de_description_formula",
    "/de/blog/vinted-beschreibungen-die-verkaufen",
  ],
  [
    "blog_vinted-beschreibungen-die-verkaufen_end",
    "/de/blog/vinted-beschreibungen-die-verkaufen",
  ],
  ["blog_vinted_beginner_seller", "/blog/what-is-vinted-how-it-works"],
  ["blog_what-is-vinted-how-it-works_end", "/blog/what-is-vinted-how-it-works"],
  [
    "blog_de_vinted_beginner_seller",
    "/de/blog/was-ist-vinted-wie-funktioniert-es",
  ],
  ["blog_photo_guide_draft", "/blog/vinted-photos-that-sell"],
  ["blog_many_items_workflow", "/blog/fastest-way-to-sell-many-items-at-once"],
  [
    "blog_fastest-way-to-sell-many-items-at-once_end",
    "/blog/fastest-way-to-sell-many-items-at-once",
  ],
  ["blog_batch_workflow", "/blog/batch-generate-vinted-listings"],
  [
    "blog_batch-generate-vinted-listings_end",
    "/blog/batch-generate-vinted-listings",
  ],
]);
for (const [locale, workflow, multiple] of [
  [
    "en",
    "/blog/batch-generate-vinted-listings",
    "/blog/fastest-way-to-sell-many-items-at-once",
  ],
  [
    "fr",
    "/fr/blog/generer-annonces-vinted-en-lot",
    "/fr/blog/vendre-plusieurs-articles-vinted-rapidement",
  ],
  [
    "de",
    "/de/blog/vinted-angebote-im-batch-erstellen",
    "/de/blog/viele-artikel-auf-vinted-schnell-verkaufen",
  ],
  [
    "nl",
    "/nl/blog/vinted-advertenties-in-batches-genereren",
    "/nl/blog/snel-veel-items-op-vinted-verkopen",
  ],
]) {
  for (const placement of ["inline", "end"]) {
    articleByReference.set(
      `blog_batch_workflow_${locale}_${placement}`,
      workflow,
    );
    articleByReference.set(
      `blog_batch_multiple_${locale}_${placement}`,
      multiple,
    );
  }
}

type Activity = {
  user_id?: string;
  endpoint: string;
  created_at: string;
  full_request_body?: {
    source?: string;
    page?: string;
    occurredAt?: string;
    automatedTraffic?: boolean;
    context?: { analyticsClientId?: string; source?: string };
    client?: string;
    analyticsClientId?: string;
    generationCommitted?: boolean;
    generationStartedAt?: string;
    requestId?: string;
  };
};

/** Match only server-committed first drafts from newly created accounts. */
export function buildBlogDraftStats(
  activity: Activity[],
  profiles: ReadonlyMap<string, { created_at?: string }>,
  start: number,
  end: number,
) {
  const clicks = new Map<string, { path: string; time: number }[]>();
  const articles = new Map<
    string,
    { browsers: Set<string>; firstDrafts: number }
  >();
  const firstDrafts = new Map<
    string,
    { browser?: string; client: string; time: number }
  >();

  for (const row of activity) {
    const body = row.full_request_body;
    if (!body) continue;
    if (
      row.endpoint === "/event/web_app_click" &&
      body.source === "website" &&
      body.automatedTraffic !== true
    ) {
      const browser = body.context?.analyticsClientId;
      const time = Date.parse(body.occurredAt || row.created_at);
      if (
        typeof browser !== "string" ||
        !browser ||
        !Number.isFinite(time) ||
        time < start ||
        time > end
      )
        continue;
      const observedPath = typeof body.page === "string" ? body.page : "";
      const path = observedPath
        ? observedPath.replace(/\/$/, "")
        : (articleByReference.get(body.context?.source ?? "") ?? "");
      const browserClicks = clicks.get(browser) ?? [];
      browserClicks.push({ path, time });
      clicks.set(browser, browserClicks);
      if (ARTICLE_PATH.test(path)) {
        const article = articles.get(path) ?? {
          browsers: new Set<string>(),
          firstDrafts: 0,
        };
        article.browsers.add(browser);
        articles.set(path, article);
      }
    }

    if (
      !row.user_id ||
      !["/api/generate", "/api/generation-result"].includes(row.endpoint) ||
      (body.client !== "mobile_web" && body.client !== "extension") ||
      body.generationCommitted !== true ||
      !body.requestId
    )
      continue;
    const time = Date.parse(body.generationStartedAt || row.created_at);
    if (
      !Number.isFinite(time) ||
      time < start ||
      time > end ||
      time >= (firstDrafts.get(row.user_id)?.time ?? Infinity)
    )
      continue;
    firstDrafts.set(row.user_id, {
      browser: body.analyticsClientId,
      client: body.client,
      time,
    });
  }

  for (const browserClicks of clicks.values())
    browserClicks.sort((a, b) => b.time - a.time);

  for (const [user, draft] of firstDrafts) {
    if (draft.client !== "mobile_web" || !draft.browser) continue;
    const signup = Date.parse(profiles.get(user)?.created_at || "");
    if (!Number.isFinite(signup) || signup > draft.time) continue;
    const click = clicks.get(draft.browser)?.find(({ time }) => time <= signup);
    if (!click || draft.time - click.time > WEEK) continue;
    const article = articles.get(click.path);
    if (article) article.firstDrafts++;
  }

  return [...articles]
    .map(([path, article]) => ({
      path,
      clickedBrowsers: article.browsers.size,
      firstDrafts: article.firstDrafts,
    }))
    .sort(
      (a, b) =>
        b.firstDrafts - a.firstDrafts || b.clickedBrowsers - a.clickedBrowsers,
    );
}
