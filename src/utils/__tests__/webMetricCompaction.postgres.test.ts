import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("web metric compaction in PostgreSQL", () => {
  it("removes private evidence, preserves bounded metrics and feedback, and expires metrics", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT now(), endpoint text, response_status integer, image_urls jsonb,raw_prompt text,generated_title text,generated_description text,user_agent text,origin text,ip_address text,user_email text,full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-12_web_metric_compaction.sql", "utf8"),
      );
      await db.exec(
        readFileSync("migrations/2026-10-12_web_metric_outcomes.sql", "utf8"),
      );
      await db.exec(
        readFileSync("migrations/2026-10-15_style_funnel_metrics.sql", "utf8"),
      );
      await db.exec(
        readFileSync(
          "migrations/2026-10-27_checkout_funnel_metrics.sql",
          "utf8",
        ),
      );
      await db.exec(
        readFileSync("migrations/2026-11-02_input_photo_review.sql", "utf8"),
      );
      await db.exec(
        readFileSync("migrations/2026-12-01_long_opener_trial.sql", "utf8"),
      );
      await db.exec(
        readFileSync(
          "migrations/2026-12-07_homepage_redesign_measurement.sql",
          "utf8",
        ),
      );
      const browserId = "00000000-0000-4000-8000-000000000001";
      const receipt = {
        client: "extension",
        requestId: "00000000-0000-4000-8000-000000000021",
        analyticsClientId: browserId,
        generationCommitted: true,
        generationStartedAt: "2026-12-07T10:00:00Z",
      };
      const expose = {
        event: "home_hero_exposure",
        source: "website",
        context: {
          analyticsClientId: browserId,
          heroExperiment: "landing-redesign-v1",
          heroVariant: "b",
        },
      };
      const restore = {
        event: "session_restored",
        source: "mobile_web",
        context: { analyticsClientId: browserId },
      };
      for (const [endpoint, body] of [
        ["/api/generate", receipt],
        ["/event/home_hero_exposure", expose],
        ["/event/session_restored", restore],
      ]) {
        const {
          rows: [row],
        } = await db.query<{ id: string }>(
          "INSERT INTO api_logs(endpoint,full_request_body,created_at,response_status) VALUES($1,$2,now()-interval '8 days',200) RETURNING id",
          [
            endpoint,
            JSON.stringify({
              ...(body as object),
              imageUrls: ["private-photo"],
              description: "private-copy",
            }),
          ],
        );
        await db.query("SELECT compact_api_logs_for_web_metrics($1::uuid[])", [
          [row.id],
        ]);
        const read = async () =>
          (
            await db.query<{ full_request_body: unknown }>(
              "SELECT full_request_body FROM api_logs WHERE id=$1",
              [row.id],
            )
          ).rows[0].full_request_body;
        expect(await read()).toMatchObject({
          ...(body as object),
          analyticsOnly: true,
        });
        expect(JSON.stringify(await read())).not.toContain("private");
        await db.query(
          "UPDATE api_logs SET created_at=now()-interval '31 days' WHERE id=$1",
          [row.id],
        );
        await db.query("SELECT compact_api_logs_for_web_metrics($1::uuid[])", [
          [row.id],
        ]);
        expect(await read()).toBeNull();
      }
      const bodies = [
        [
          "/api/generate",
          {
            client: "mobile_web",
            requestId: "request-1",
            analyticsClientId: "00000000-0000-4000-8000-000000000001",
            imageCount: 2,
            openaiImageCount: 2,
            draftLongOpenerArm: "optional_opener",
            imageUrls: ["private-photo"],
            descriptionFooter: "private-note",
          },
        ],
        [
          "/event/copy",
          {
            event: "copy",
            source: "mobile_web",
            transportEventId: "event-1",
            context: {
              analyticsClientId: "browser-1",
              webSessionId: "session-1",
              field: "description",
              elapsedMs: 6320,
              resultStatus: "alternate",
              description: "private-text",
              imageUrl: "private-url",
            },
          },
        ],
        ["/api/generate", { imageUrls: ["extension-photo"] }],
        [
          "/event/listing_report_submitted",
          { context: { message: "customer feedback" } },
        ],
        [
          "/api/generate",
          { client: "mobile_web", requestId: "expired-request" },
        ],
      ];
      for (const [index, [endpoint, body]] of bodies.entries())
        await db.query(
          "INSERT INTO api_logs(endpoint,full_request_body,created_at,image_urls,raw_prompt,generated_title,generated_description,user_email) VALUES($1,$2,now()-$3::interval,'[\"private-image\"]','private-prompt','private-title','private-description','private-email')",
          [endpoint, JSON.stringify(body), index === 4 ? "31 days" : "8 hours"],
        );
      const rows = await db.query<any>(
        "SELECT id,endpoint FROM api_logs ORDER BY created_at DESC,id",
      );
      await db.query("SELECT compact_api_logs_for_web_metrics($1::uuid[])", [
        rows.rows.map((r) => r.id),
      ]);
      const after = (await db.query<any>("SELECT * FROM api_logs")).rows;
      const web = after.find(
        (r) => r.full_request_body?.requestId === "request-1",
      );
      expect(web.full_request_body).toEqual({
        analyticsOnly: true,
        client: "mobile_web",
        requestId: "request-1",
        draftLongOpenerArm: "optional_opener",
        analyticsClientId: "00000000-0000-4000-8000-000000000001",
        imageCount: 2,
        openaiImageCount: 2,
      });
      expect(web.image_urls).toBeNull();
      expect(web.generated_description).toBeNull();
      expect(web.user_email).toBeNull();
      expect(
        after.find((r) => r.endpoint === "/event/copy").full_request_body,
      ).toEqual({
        analyticsOnly: true,
        event: "copy",
        source: "mobile_web",
        transportEventId: "event-1",
        context: {
          analyticsClientId: "browser-1",
          webSessionId: "session-1",
          field: "description",
          elapsedMs: 6320,
          resultStatus: "alternate",
        },
      });
      expect(
        after
          .filter((r) => r.endpoint === "/api/generate" && r.id !== web.id)
          .every((r) => r.full_request_body === null),
      ).toBe(true);
      expect(
        after.find((r) => r.endpoint === "/event/listing_report_submitted")
          .full_request_body.context.message,
      ).toBe("customer feedback");
      for (const event of [
        "home_hero_exposure",
        "chrome_store_click",
        "web_generation_run",
        "web_paywall_view",
        "web_style_setup",
        "checkout_return",
        "subscription_started",
        "checkout_start",
        "checkout_opened",
        "checkout_failed",
      ]) {
        const source =
          event === "subscription_started"
            ? "stripe_webhook"
            : ["checkout_start", "checkout_opened", "checkout_failed"].includes(
                  event,
                )
              ? "extension_content"
              : event.startsWith("home_") || event === "chrome_store_click"
                ? "website"
                : "mobile_web";
        const body = {
          event,
          source,
          transportEventId: "checkout-event",
          occurredAt: "2026-10-27T00:00:00Z",
          context: {
            packId: "credits_50",
            limitCode: "free_lifetime_limit",
            checkoutType: "credit_pack",
            operationId: "checkout-attempt",
            target: "manage",
            heroExperiment: "mobile-entry-v1",
            heroVariant: "b",
            method: "batch",
            count: 10,
            status: "success",
            tier: "starter",
            reason: "limit_reached",
            entryPoint: "profile_menu",
            phase: "complete",
            titleLanguageCode: "fr",
            descriptionLanguageCode: "nl",
            descriptionLength: "short",
            useBulletPoints: true,
            useHashtags: false,
            useEmojis: false,
            includeSellerNote: true,
            descriptionFooterText: "private-note",
            description: "private-text",
            imageUrls: ["private-photo"],
          },
        };
        const inserted = await db.query<any>(
          "INSERT INTO api_logs(endpoint,full_request_body,created_at) VALUES($1,$2,now()-interval '8 hours') RETURNING id",
          [`/event/${event}`, JSON.stringify(body)],
        );
        await db.query("SELECT compact_api_logs_for_web_metrics($1::uuid[])", [
          [inserted.rows[0].id],
        ]);
        const compacted = (
          await db.query<any>(
            "SELECT full_request_body FROM api_logs WHERE id=$1",
            [inserted.rows[0].id],
          )
        ).rows[0].full_request_body;
        expect(compacted.context).toMatchObject({
          heroExperiment: "mobile-entry-v1",
          heroVariant: "b",
          method: "batch",
          count: 10,
          status: "success",
          tier: "starter",
          reason: "limit_reached",
          entryPoint: "profile_menu",
          phase: "complete",
          titleLanguageCode: "fr",
          descriptionLanguageCode: "nl",
          descriptionLength: "short",
          useBulletPoints: true,
          useHashtags: false,
          useEmojis: false,
          includeSellerNote: true,
        });
        expect(JSON.stringify(compacted)).not.toContain("private");
        if (
          ["checkout_start", "checkout_opened", "checkout_failed"].includes(
            event,
          )
        ) {
          expect(compacted).toMatchObject({
            transportEventId: "checkout-event",
            occurredAt: "2026-10-27T00:00:00Z",
            context: {
              packId: "credits_50",
              limitCode: "free_lifetime_limit",
              checkoutType: "credit_pack",
              operationId: "checkout-attempt",
              target: "manage",
            },
          });
        }
        await db.query(
          "UPDATE api_logs SET created_at=now()-interval '31 days' WHERE id=$1",
          [inserted.rows[0].id],
        );
        await db.query("SELECT compact_api_logs_for_web_metrics($1::uuid[])", [
          [inserted.rows[0].id],
        ]);
        expect(
          (
            await db.query<any>(
              "SELECT full_request_body FROM api_logs WHERE id=$1",
              [inserted.rows[0].id],
            )
          ).rows[0].full_request_body,
        ).toBeNull();
      }
      expect(
        (
          await db.query<any>(
            "SELECT has_function_privilege('anon','compact_api_logs_for_web_metrics(uuid[])','EXECUTE') AS allowed",
          )
        ).rows[0].allowed,
      ).toBe(false);
    } finally {
      await db.close();
    }
  }, 20000);
});
