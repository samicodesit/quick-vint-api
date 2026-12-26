import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const USER_ID = "123e4567-e89b-42d3-a456-426614174000";
const logRequestsMock = vi.fn();
const rpcMock = vi.fn();
const getUserMock = vi.fn();
const maybeSingleMock = vi.fn();
const profileQuery = {
  select: vi.fn(() => profileQuery),
  eq: vi.fn(() => profileQuery),
  gt: vi.fn(() => profileQuery),
  limit: vi.fn(() => profileQuery),
  maybeSingle: maybeSingleMock,
};

vi.mock("../../../utils/incidents/notifications", () => ({
  deliverPendingNotifications: vi.fn(async () => ({ sent: 0, failed: 0 })),
}));
vi.mock("../../../utils/incidents/service", () => ({
  continueIncidentWork: (work: Promise<unknown>) => {
    void work.catch(() => {});
  },
  captureAcceptedException: vi.fn(async () => {}),
}));

vi.mock("../../../utils/apiLogger", () => ({
  ApiLogger: {
    extractRequestMetadata: vi.fn((req) => ({
      userAgent: req.headers["user-agent"],
    })),
    logRequest: vi.fn(),
    logRequests: logRequestsMock,
    isInternalLogExcludedEmail: () => false,
  },
}));

vi.mock("../../../utils/duplicateIpAutoPause", () => ({
  detectAndPauseDuplicateIpAccount: vi.fn(),
}));

vi.mock("../../../utils/supabaseClient", () => ({
  supabase: {
    auth: { getUser: getUserMock },
    from: vi.fn(() => profileQuery),
    rpc: rpcMock,
  },
}));

function createResponse() {
  const response = {
    statusCode: 200,
    body: null as unknown,
    headers: {} as Record<string, unknown>,
    status: vi.fn((code: number) => {
      response.statusCode = code;
      return response;
    }),
    json: vi.fn((body: unknown) => {
      response.body = body;
      return response;
    }),
    end: vi.fn(() => response),
    setHeader: vi.fn((name: string, value: unknown) => {
      response.headers[name] = value;
      return response;
    }),
    getHeader: vi.fn((name: string) => response.headers[name]),
  };
  return response;
}

describe("events tracking attribution helpers", () => {
  beforeAll(() => {
    process.env.VERCEL_APP_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY =
      "test-service-role-key-for-import-only";
  });

  async function loadHelpers() {
    return import("../../../api/events/track.js");
  }

  it("keeps uninstall user identity from the uninstall page payload", async () => {
    const { canAttributePublicUninstallEvent, normalizeEventItems } =
      await loadHelpers();
    const [item] = normalizeEventItems({
      event: "extension_uninstalled",
      source: "uninstall_page",
      page: "/uninstall",
      userId: USER_ID,
      context: {
        analyticsClientId: "cid-123",
        extensionVersion: "1.3.24",
      },
    });

    expect(item.userId).toBe(USER_ID);
    expect(canAttributePublicUninstallEvent(item)).toBe(true);
  });

  it("does not allow non-uninstall events to claim a public user id", async () => {
    const { canAttributePublicUninstallEvent, normalizeEventItems } =
      await loadHelpers();
    const [item] = normalizeEventItems({
      event: "chrome_store_click",
      source: "site",
      page: "/",
      userId: USER_ID,
    });

    expect(item.userId).toBe(USER_ID);
    expect(canAttributePublicUninstallEvent(item)).toBe(false);
  });

  it("rejects malformed uninstall user ids", async () => {
    const { canAttributePublicUninstallEvent, isUuid, normalizeEventItems } =
      await loadHelpers();
    const [item] = normalizeEventItems({
      event: "uninstall_feedback_submitted",
      source: "uninstall_page",
      page: "/uninstall",
      userId: "not-a-user-id",
    });

    expect(isUuid(item.userId)).toBe(false);
    expect(canAttributePublicUninstallEvent(item)).toBe(false);
  });
});

describe("events tracking endpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESEND_API_KEY = "resend-key";
    getUserMock.mockResolvedValue({
      data: { user: { id: USER_ID, email: "seller@example.com" } },
    });
    maybeSingleMock.mockResolvedValue({ data: null, error: null });
    logRequestsMock.mockResolvedValue(undefined);
    rpcMock.mockResolvedValue({
      data: { status: "accepted", incidentId: "issue-1" },
      error: null,
    });
  });

  afterEach(() => vi.restoreAllMocks());

  async function postEvent(
    body: Record<string, unknown>,
    authenticated = true,
    userAgent = "Mozilla/5.0",
  ) {
    const module = await import("../../../api/events/track.js");
    const handler = (module as any).default;
    const response = createResponse();
    await handler(
      {
        method: "POST",
        headers: {
          ...(authenticated ? { authorization: "Bearer token" } : {}),
          "user-agent": userAgent,
        },
        body,
      } as any,
      response as any,
    );
    return response;
  }

  it("keeps authenticated photo actions separate from listing content and upload confirmations", async () => {
    const id = "c3754df3-72d1-40f9-bcbf-96d28db331d6";
    const occurredAt = new Date().toISOString();
    const context = {
      target: "crop_apply_clicked",
      phase: "batch_running",
      photoCount: 4,
      batchId: "ade238b8-d11b-49fa-a021-d157fe35c187",
      itemIndex: 1,
      generationAttemptId: "gen_test_123",
    };
    const send = async (target: string, authenticated = true) => {
      rpcMock.mockClear();
      await postEvent(
        {
          schemaVersion: 2,
          events: [
            {
              id,
              occurredAt,
              event: "listing_photo_action",
              source: "extension_content",
              extensionVersion: "1.4.58",
              context: {
                ...context,
                target,
                message: "private",
                imageSources: [{ sourceUrl: "private" }],
                uploadedCount: 4,
              },
            },
          ],
        },
        authenticated,
      );
      return rpcMock.mock.calls.find(
        (call) => call[0] === "incident_ingest",
      )?.[1].p_event.businessLog;
    };
    const saved = await send(context.target);
    expect(saved.endpoint).toBe("/event/listing_photo_action");
    expect(saved.full_request_body.context).toEqual(context);
    expect(saved.full_request_body.occurredAt).toBe(occurredAt);
    for (const target of [
      "editor_open_clicked",
      "cancel_clicked",
      "rotate_clicked",
      "rotate_apply_clicked",
      "crop_opened",
      "done_clicked",
      "photo_source_changed_after_edit",
      "remove_clicked",
      "removed",
      "file_selected",
      "file_selected_after_removal",
      "host_main_photo_warning",
      "reordered",
    ]) {
      expect((await send(target)).full_request_body.context).toEqual({
        ...context,
        target,
      });
    }
    expect(await send("unbounded")).toBeNull();
    expect(await send("removed", false)).toBeNull();
  });

  it("persists bounded native photo failure observations under the authenticated owner", async () => {
    const response = await postEvent({
      schemaVersion: 2,
      events: [
        {
          id: "c3754df3-72d1-40f9-bcbf-96d28db331d6",
          occurredAt: new Date().toISOString(),
          event: "batch_paused",
          source: "extension_content",
          extensionVersion: "1.4.56",
          accountId: USER_ID,
          context: {
            phase: "host_photo_confirmation",
            hostPhotoEvidenceVersion: 1,
            loadedPreviewPhotoCount: 3,
            nativePhotoLastStatus: 403,
            nativePhotoFirstErrorStatus: 403,
            nativePhotoRequestCount: 3,
            nativePhoto4xxCount: 3,
            nativePhotoTimingAvailable: true,
            nativePhotoUrls: ["https://private.invalid/photo"],
            pendingPreviewPhotoCount: "https://private.invalid/photo",
          },
        },
      ],
    });
    expect(response.statusCode).toBe(200);
    const call = rpcMock.mock.calls.find(
      (call) => call[0] === "incident_ingest",
    );
    expect(call?.[1]?.p_user_id).toBe(USER_ID);
    expect(call?.[1]?.p_verified).toBe(true);
    expect(call?.[1]?.p_event).toMatchObject({
      context: {
        hostPhotoEvidenceVersion: 1,
        loadedPreviewPhotoCount: 3,
        nativePhotoLastStatus: 403,
        nativePhotoFirstErrorStatus: 403,
        nativePhotoRequestCount: 3,
        nativePhoto4xxCount: 3,
        nativePhotoTimingAvailable: true,
      },
    });
    expect(call?.[1]?.p_event.context).not.toHaveProperty("nativePhotoUrls");
    expect(call?.[1]?.p_event.context).not.toHaveProperty(
      "pendingPreviewPhotoCount",
    );
  });

  const reviewEvent = {
    id: "87cf727d-c184-4b7f-9b83-9bf2823f0213",
    occurredAt: new Date().toISOString(),
    event: "web_draft_workspace_action",
    source: "mobile_web",
    accountId: USER_ID,
  };
  const draftId = "73bf727d-c184-4b7f-9b83-9bf2823f0213";
  const operationId = "55cf727d-c184-4b7f-9b83-9bf2823f0213";
  const reviewRow = () =>
    rpcMock.mock.calls.find((call) => call[0] === "incident_ingest")?.[1]
      ?.p_event.businessLog;
  it.each([
    ["add_next_shown", { workspaceItemId: draftId }],
    ["add_next_item", { workspaceItemId: draftId, operationId }],
    ["next_item_photos_saved", { workspaceItemId: draftId, operationId }],
    ["mark_as_listed", { workspaceItemId: draftId }],
    ["usage_meter_shown", {}],
    ["usage_meter_get_more", {}],
  ])("retains only the allowed fields for %s", async (target, fields) => {
    await postEvent({
      schemaVersion: 2,
      events: [
        {
          ...reviewEvent,
          context: {
            target,
            workspaceItemId: draftId,
            operationId,
            webSessionId: USER_ID,
            analyticsClientId: "private identifier",
            message: "private listing",
            photoUrl: "private photo",
          },
        },
      ],
    });
    expect(reviewRow()).toEqual({
      endpoint: "/event/web_draft_workspace_action",
      request_method: "SYSTEM",
      response_status: 204,
      full_request_body: {
        analyticsOnly: true,
        source: "mobile_web",
        event: reviewEvent.event,
        transportEventId: reviewEvent.id,
        occurredAt: reviewEvent.occurredAt,
        context: { target, ...fields, webSessionId: USER_ID },
      },
    });
  });
  it("drops unbound, unauthenticated, foreign and malformed workspace actions", async () => {
    const event = {
      ...reviewEvent,
      context: {
        target: "add_next_item",
        workspaceItemId: draftId,
        operationId,
      },
    };
    for (const [candidate, authenticated] of [
      [{ ...event, accountId: undefined }, false],
      [{ ...event, accountId: undefined }, true],
      [{ ...event, accountId: draftId }, true],
      [{ ...event, source: "extension_content" }, true],
      [
        {
          ...event,
          context: { ...event.context, workspaceItemId: "private text" },
        },
        true,
      ],
      [
        {
          ...event,
          context: { ...event.context, operationId: "private text" },
        },
        true,
      ],
      [{ ...event, context: { ...event.context, target: "arbitrary" } }, true],
    ] as const) {
      rpcMock.mockClear();
      await postEvent({ schemaVersion: 2, events: [candidate] }, authenticated);
      expect(reviewRow()).toBeFalsy();
    }
  });

  it.each([
    "model_button_viewed",
    "model_setup_viewed",
    "generation_blocked",
    "generation_recovered",
    "generation_recovery_pending",
    "model_invitation_shown",
    "model_creation_completed",
    "model_photos_requested",
    "model_photos_uploaded",
    "model_photos_order_failed",
    "model_photos_attached",
    "listing_tour_completed",
  ])("retains %s as bounded adoption evidence", async (event) => {
    await postEvent({
      event,
      source: "extension_content",
      context: {
        operationId: "op-1",
        entryPoint: "toolbar",
        preferences: { hair: "red" },
        imageUrl: "https://private.invalid/model.jpg",
      },
    });
    const payload = rpcMock.mock.calls.find(
      (call) => call[0] === "incident_ingest",
    )?.[1];
    expect(payload).toBeDefined();
    expect(JSON.stringify(payload)).toContain(`/event/${event}`);
    expect(JSON.stringify(payload)).toContain('"analyticsOnly":true');
    expect(JSON.stringify(payload)).not.toMatch(
      /preferences|hair|imageUrl|private.invalid/,
    );
  });

  it.each([
    ["manual_upload_start", { photoCount: 4 }],
    ["batch_computer_upload_error", { photoCount: 4 }],
    ["batch_computer_upload_error", { photoCount: 501 }],
    ["manual_upload_storage_ready", { uploadedCount: 4, expectedCount: 4 }],
    ["manual_upload_storage_error", { expectedCount: 4 }],
  ])(
    "retains %s correlation without requiring a phone registration",
    async (event, counts) => {
      const result = await postEvent({
        schemaVersion: 2,
        events: [
          {
            id: "87cf727d-c184-4b7f-9b83-9bf2823f0213",
            occurredAt: new Date().toISOString(),
            event,
            source: "extension_content",
            extensionVersion: "1.4.39",
            accountId: USER_ID,
            phoneSessionKey: "a".repeat(64),
            context: {
              operationId: "gen_manual_fixture",
              ...counts,
              sessionId: "private-upload-bearer",
              fileName: "private-shirt.jpg",
              message: "private seller text",
            },
          },
        ],
      });
      expect(result.statusCode).toBe(200);
      const input = rpcMock.mock.calls.find(
        (call) => call[0] === "incident_ingest",
      )?.[1];
      expect(input.p_user_id).toBe(USER_ID);
      expect(input.p_event.phoneKey).toBeUndefined();
      expect(input.p_event.businessLog).toMatchObject({
        endpoint: `/event/${event}`,
        request_method: "SYSTEM",
        response_status: 204,
        full_request_body: {
          analyticsOnly: true,
          event,
          source: "extension_content",
          extensionVersion: "1.4.39",
          context: {
            operationId: "gen_manual_fixture",
            manualUploadSessionKey: "a".repeat(64),
            ...counts,
          },
        },
      });
      expect(JSON.stringify(input.p_event.businessLog)).not.toMatch(
        /private-upload-bearer|private-shirt|private seller|user_agent|user_email/,
      );
    },
  );

  it.each(["manual_upload_storage_ready", "batch_computer_upload_error"])(
    "does not retain a %s summary for an anonymous or foreign owner",
    async (eventName) => {
      const event = {
        id: "87cf727d-c184-4b7f-9b83-9bf2823f0213",
        occurredAt: new Date().toISOString(),
        event: eventName,
        source: "extension_content",
        phoneSessionKey: "a".repeat(64),
        context: {
          operationId: "gen_manual_fixture",
          uploadedCount: 1,
          expectedCount: 1,
          photoCount: 1,
        },
      };
      await postEvent({ schemaVersion: 2, events: [event] }, false);
      expect(
        rpcMock.mock.calls.find((call) => call[0] === "incident_ingest")?.[1]
          .p_event.businessLog,
      ).toBeNull();
      rpcMock.mockClear();
      maybeSingleMock.mockResolvedValue({
        data: {
          user_id: "223e4567-e89b-42d3-a456-426614174000",
          identity_verified: true,
        },
        error: null,
      });
      const response = await postEvent({ schemaVersion: 2, events: [event] });
      expect(response.body).toMatchObject({
        rejections: [{ id: event.id, reason: "identity_mismatch" }],
      });
      expect(rpcMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    { phoneSessionKey: "not-a-hash", source: "extension_content" },
    { phoneSessionKey: ["a".repeat(64)], source: "extension_content" },
    { phoneSessionKey: "a".repeat(64), source: "phone_upload_page" },
  ])("does not retain unsupported manual correlation %j", async (metadata) => {
    await postEvent({
      schemaVersion: 2,
      events: [
        {
          id: "87cf727d-c184-4b7f-9b83-9bf2823f0213",
          occurredAt: new Date().toISOString(),
          event: "manual_upload_start",
          ...metadata,
          context: { operationId: "gen_manual_fixture", photoCount: 1 },
        },
      ],
    });
    expect(
      rpcMock.mock.calls.find((call) => call[0] === "incident_ingest")?.[1]
        .p_event.businessLog,
    ).toBeNull();
  });

  it("retains drop disposition when a manual phase carries queue health", async () => {
    await postEvent({
      schemaVersion: 2,
      events: [
        {
          id: "87cf727d-c184-4b7f-9b83-9bf2823f0213",
          occurredAt: new Date().toISOString(),
          event: "manual_upload_start",
          source: "extension_content",
          phoneSessionKey: "a".repeat(64),
          context: {
            operationId: "gen_manual_fixture",
            photoCount: 1,
            queueDropped: 2,
            queueDroppedCritical: 1,
            queueDroppedCapacity: 2,
            queueDroppedEventTypes: '{"token_refresh_failed":2}',
          },
        },
      ],
    });
    expect(
      rpcMock.mock.calls.find((call) => call[0] === "incident_ingest")?.[1]
        .p_event.businessLog.full_request_body.context,
    ).toMatchObject({
      manualUploadSessionKey: "a".repeat(64),
      queueDropped: 2,
      queueDroppedCritical: 1,
      queueDroppedCapacity: 2,
      queueDroppedEventTypes: '{"token_refresh_failed":2}',
    });
  });

  it("retains bounded transport status, order and attempts for a manual upload error", async () => {
    await postEvent({
      schemaVersion: 2,
      events: [
        {
          id: "87cf727d-c184-4b7f-9b83-9bf2823f0213",
          occurredAt: new Date().toISOString(),
          event: "manual_upload_storage_error",
          source: "extension_content",
          phoneSessionKey: "a".repeat(64),
          context: {
            operationId: "gen_manual_fixture",
            expectedCount: 4,
            status: 503,
            order: 2,
            attempts: 3,
            message: "private request with raw session and filename",
          },
        },
      ],
    });
    const body = rpcMock.mock.calls.find(
      (call) => call[0] === "incident_ingest",
    )?.[1].p_event.businessLog.full_request_body;
    expect(body.context).toMatchObject({
      statusCode: 503,
      order: 2,
      attempts: 3,
    });
    expect(JSON.stringify(body)).not.toContain("private request");
  });

  it("commits a manual phase with its verified owner and deduplicates a lost acknowledgment", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
      );
      rpcMock.mockImplementation(async (_name, args) => {
        const result = await db.query<any>(
          "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
          [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
        );
        return { data: result.rows[0].result };
      });
      const event = {
        id: "87cf727d-c184-4b7f-9b83-9bf2823f0213",
        occurredAt: new Date().toISOString(),
        event: "manual_upload_start",
        source: "extension_content",
        accountId: USER_ID,
        phoneSessionKey: "a".repeat(64),
        context: { operationId: "gen_manual_fixture", photoCount: 4 },
      };
      expect(
        (await postEvent({ schemaVersion: 2, events: [event] })).body,
      ).toMatchObject({ acknowledgedIds: [event.id] });
      expect(
        (await postEvent({ schemaVersion: 2, events: [event] })).body,
      ).toMatchObject({ duplicateIds: [event.id] });
      const rows = (
        await db.query<any>("SELECT user_id,full_request_body FROM api_logs")
      ).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0].user_id).toBe(USER_ID);
      expect(rows[0].full_request_body.context).toEqual({
        operationId: "gen_manual_fixture",
        photoCount: 4,
        manualUploadSessionKey: "a".repeat(64),
      });
      expect(
        (
          await db.query(
            "SELECT id FROM incident_flows WHERE id LIKE 'phone:%'",
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  }, 15000);

  it.each([
    { uploadedCount: 5, expectedCount: 4 },
    { uploadedCount: -1, expectedCount: 4 },
    { uploadedCount: 1.5, expectedCount: 4 },
    { uploadedCount: 1, expectedCount: 501 },
  ])("omits malformed manual summary counts %j", async (counts) => {
    await postEvent({
      schemaVersion: 2,
      events: [
        {
          id: "87cf727d-c184-4b7f-9b83-9bf2823f0213",
          occurredAt: new Date().toISOString(),
          event: "manual_upload_storage_ready",
          source: "extension_content",
          phoneSessionKey: "a".repeat(64),
          context: { operationId: "gen_manual_fixture", ...counts },
        },
      ],
    });
    expect(
      rpcMock.mock.calls.find((call) => call[0] === "incident_ingest")?.[1]
        .p_event.businessLog,
    ).toBeNull();
  });

  it("retains only bounded photo counts for the verified phone upload session", async () => {
    const phoneSessionKey = "a".repeat(64);
    const id = "87cf727d-c184-4b7f-9b83-9bf2823f0213";
    const occurredAt = new Date().toISOString();
    const summary = {
      id,
      occurredAt,
      event: "phone_upload_send_summary",
      source: "phone_upload_page",
      phoneSessionKey,
      context: {
        mode: "batch",
        expectedPhotoCount: 125,
        confirmedPhotoCount: 123,
        failedPhotoCount: 2,
        error: "private photo description",
      },
    };
    const send = (event: typeof summary) =>
      postEvent({ schemaVersion: 2, events: [event] }, false);
    const ingest = () =>
      rpcMock.mock.calls.find((call) => call[0] === "incident_ingest")?.[1];

    maybeSingleMock.mockResolvedValue({
      data: { user_id: USER_ID, identity_verified: true },
      error: null,
    });
    const accepted = await send(summary);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.body).toMatchObject({ acknowledgedIds: [id] });
    expect(ingest()).toMatchObject({
      p_user_id: USER_ID,
      p_verified: true,
      p_event: {
        businessLog: {
          endpoint: "/event/phone_upload_send_summary",
          request_method: "SYSTEM",
          response_status: 204,
          full_request_body: {
            event: "phone_upload_send_summary",
            source: "phone_upload_page",
            transportEventId: id,
            occurredAt,
            context: {
              phoneSessionKey,
              mode: "batch",
              expectedPhotoCount: 125,
              confirmedPhotoCount: 123,
              failedPhotoCount: 2,
            },
          },
        },
      },
    });
    expect(
      ingest().p_event.businessLog.full_request_body.context,
    ).not.toHaveProperty("error");

    rpcMock.mockClear();
    const malformed = await send({
      ...summary,
      context: { ...summary.context, confirmedPhotoCount: 126 },
    });
    expect(malformed.body).toMatchObject({ acknowledgedIds: [id] });
    expect(ingest().p_event.businessLog).toBeNull();

    rpcMock.mockClear();
    maybeSingleMock.mockResolvedValue({ data: null, error: null });
    const anonymous = await send(summary);
    expect(anonymous.body).toMatchObject({ acknowledgedIds: [id] });
    expect(ingest().p_event.businessLog).toBeNull();
  });

  it("keeps seller edit text through ingestion without leaking it into diagnostics", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
      );
      rpcMock.mockImplementation(async (_name, args) => {
        const result = await db.query<any>(
          "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
          [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
        );
        return { data: result.rows[0].result };
      });
      const event = {
        id: "d623926a-35a6-4bf5-8027-8ab335c71111",
        occurredAt: new Date().toISOString(),
        event: "generation_output_edited",
        source: "extension_content",
        extensionVersion: "1.4.28",
        context: {
          generationAttemptId: "gen-edit",
          editSequence: 2,
          titleChanged: true,
          descriptionChanged: true,
          generatedTitle: "Czarna kurtka",
          finalTitle: "Czarna kurtka M",
          generatedDescription: "Bardzo dobra kurtka.\nRozmiar M",
          finalDescription: "Rozmiar M",
          previousDescription: "redundant",
          imageSources: [{ sourceUrl: "https://private.test/photo" }],
          access_token: "secret",
        },
      };
      expect(
        (await postEvent({ schemaVersion: 2, events: [event] })).body,
      ).toMatchObject({ acknowledgedIds: [event.id] });
      expect(
        (await postEvent({ schemaVersion: 2, events: [event] })).body,
      ).toMatchObject({ duplicateIds: [event.id] });
      const rows = (await db.query<any>("SELECT * FROM api_logs")).rows;
      expect(rows).toHaveLength(1);
      expect(rows[0].full_request_body.context).toMatchObject({
        generatedTitle: "Czarna kurtka",
        finalTitle: "Czarna kurtka M",
        generatedDescription: "Bardzo dobra kurtka.\nRozmiar M",
        finalDescription: "Rozmiar M",
      });
      expect(rows[0].user_id).toBe(USER_ID);
      expect(rows[0].user_email).toBeNull();
      expect(rows[0].user_agent).toBeNull();
      expect(JSON.stringify(rows)).not.toContain("redundant");
      expect(JSON.stringify(rows)).not.toContain("private.test");
      const args = rpcMock.mock.calls[0][1];
      expect(args.p_event.context).not.toHaveProperty("generatedTitle");
      expect(
        (await db.query("SELECT id FROM incident_groups")).rows,
      ).toHaveLength(0);
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  }, 15000);

  it.each(["extension_content", "mobile_web"])(
    "keeps the request identity and occurrence time on %s form exposure",
    async (source) => {
      const occurredAt = new Date(Date.now() - 3600000).toISOString();
      const event = {
        id: "d623926a-35a6-4bf5-8027-8ab335c71122",
        occurredAt,
        source,
        accountId: USER_ID,
        event: "generation_output_visible",
        page: source === "mobile_web" ? "/app" : "/items/new",
        context: {
          generationAttemptId: "attempt",
          generationRequestId: "request",
        },
      };
      await postEvent({ schemaVersion: 2, events: [event] });
      expect(
        rpcMock.mock.calls[0][1].p_event.businessLog.full_request_body,
      ).toMatchObject({
        occurredAt,
        context: {
          generationAttemptId: "attempt",
          generationRequestId: "request",
        },
      });
    },
  );

  it("retains mobile saved-draft text and its request link only on the authenticated app path", async () => {
    const ev = {
      id: "d623926a-35a6-4bf5-8027-8ab335c71119",
      occurredAt: new Date().toISOString(),
      accountId: USER_ID,
      event: "generation_output_edited",
      source: "mobile_web",
      page: "/app",
      context: {
        generationAttemptId: "attempt",
        generationRequestId: "request",
        mode: "saved_draft",
        titleChanged: true,
        generatedTitle: "Coat",
        finalTitle: "Coat size S",
      },
    };
    const send = (event: typeof ev, auth = true) =>
      postEvent({ schemaVersion: 2, events: [event] }, auth);
    await send(ev);
    expect(
      rpcMock.mock.calls[0][1].p_event.businessLog.full_request_body.context,
    ).toMatchObject({
      textCaptureVersion: 1,
      finalTitle: "Coat size S",
      generationRequestId: "request",
      mode: "saved_draft",
    });
    rpcMock.mockClear();
    await send({ ...ev, page: "/other" });
    expect(
      rpcMock.mock.calls[0][1].p_event.businessLog.full_request_body.context,
    ).not.toHaveProperty("finalTitle");
    rpcMock.mockClear();
    await send(ev, false);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("bounds and redacts edit text, preserves intentional empty strings, and excludes it from other events", async () => {
    const context = {
      generatedTitle: "Contact seller@example.com",
      finalTitle: "",
      generatedDescription: "🧥".repeat(2000),
      finalDescription: "Bearer private-token",
      previousTitle: "unneeded",
    };
    await postEvent({
      event: "generation_output_edited",
      source: "extension_content",
      context: { ...context, queueDropped: 2, queueDroppedCapacity: 2 },
    });
    const saved =
      rpcMock.mock.calls[0][1].p_event.businessLog.full_request_body.context;
    expect(saved.finalTitle).toBe("");
    expect(saved.generatedTitle).toContain("[email]");
    expect(saved.finalDescription).toBe("[credential]");
    expect(
      Buffer.byteLength(JSON.stringify(saved.generatedDescription)),
    ).toBeLessThanOrEqual(3074);
    expect(saved.textTruncatedFields).toContain("generatedDescription");
    expect(saved.textRedacted).toBe(true);
    expect(saved.queueDroppedCapacity).toBe(2);
    expect(saved).not.toHaveProperty("previousTitle");
    rpcMock.mockClear();
    await postEvent(
      {
        event: "generation_output_edited",
        source: "extension_content",
        context,
      },
      false,
    );
    expect(
      rpcMock.mock.calls[0][1].p_event.businessLog.full_request_body.context,
    ).not.toHaveProperty("generatedTitle");
    rpcMock.mockClear();
    await postEvent({ event: "generate_click", context });
    expect(
      rpcMock.mock.calls[0][1].p_event.businessLog.full_request_body.context,
    ).not.toHaveProperty("generatedTitle");
  });

  it.each([
    ["free_limit_view_tabs_v1", "mobile_web", true, true],
    ["free_limit_view_tabs_v1", "extension_content", true, true],
    ["free_limit_view_combined_v1", "extension_content", true, false],
    ["free_limit_view_tabs_v1", "extension_content", false, false],
    ["free_limit_view_tabs_v1", "website", true, false],
  ] as const)(
    "records only a verified pricing exposure: %s / %s / authenticated %s",
    async (event, source, authenticated, retained) => {
      await postEvent(
        {
          schemaVersion: 2,
          events: [
            {
              id: "d623926a-35a6-4bf5-8027-8ab335c71110",
              occurredAt: new Date().toISOString(),
              event,
              source,
            },
          ],
        },
        authenticated,
      );
      const record = rpcMock.mock.calls[0][1];
      if (retained) {
        expect(record.p_user_id).toBe(USER_ID);
        expect(record.p_event.businessLog.endpoint).toBe(
          "/event/" + event + "/" + source,
        );
      } else expect(record.p_event.businessLog).toBeNull();
    },
  );
  it("keeps optional upgrade feedback as a bounded analytics record", async () => {
    await postEvent({
      schemaVersion: 2,
      events: [
        {
          id: "d623926a-35a6-4bf5-8027-8ab335c71110",
          occurredAt: new Date().toISOString(),
          event: "upgrade_feedback_submitted",
          source: "extension_content",
          context: {
            reason: "other",
            message: "Seasonal seller",
            analyticsClientId: "browser",
          },
        },
      ],
    });
    const record = rpcMock.mock.calls[0][1].p_event.businessLog;
    expect(record.full_request_body.analyticsOnly).toBe(true);
    expect(record.full_request_body.context).toEqual({
      reason: "other",
      message: "Seasonal seller",
    });
    expect(record).not.toHaveProperty("user_email");
  });

  it("retains bounded batch outcome facts with original receipt correlation and no heavy customer payload", async () => {
    const occurredAt = new Date().toISOString();
    const res = await postEvent({
      schemaVersion: 2,
      events: [
        {
          id: "d623926a-35a6-4bf5-8027-8ab335c71110",
          event: "batch_complete",
          occurredAt,
          source: "extension_background",
          extensionVersion: "1.4.24",
          context: {
            batchId: "a423926a-35a6-4bf5-8027-8ab335c71110",
            analyticsClientId: "client-a",
            completedCount: 4,
            total: 4,
            recoveryAgeMs: 300000,
            pauseDurationMs: 120000,
            activeDurationMs: 180000,
            timingComplete: true,
            resumeTrigger: "user_resume",
          },
        },
      ],
    });
    expect(res.statusCode).toBe(200);
    const args = rpcMock.mock.calls.find(
      ([name]) => name === "incident_ingest",
    )?.[1] as any;
    expect(args.p_event.businessLog).toMatchObject({
      endpoint: "/event/batch_complete",
      full_request_body: {
        analyticsOnly: true,
        transportEventId: "d623926a-35a6-4bf5-8027-8ab335c71110",
        occurredAt,
        context: {
          completedCount: 4,
          total: 4,
          recoveryAgeMs: 300000,
          pauseDurationMs: 120000,
          activeDurationMs: 180000,
          resumeTrigger: "user_resume",
        },
      },
    });
    expect(args.p_event.businessLog).not.toHaveProperty("user_email");
    expect(args.p_event.businessLog).not.toHaveProperty("ip_address");
  });

  it("does not grant anonymous refresh reports the authenticated summary retention policy", async () => {
    await postEvent(
      {
        schemaVersion: 2,
        events: [
          {
            id: "b423926a-35a6-4bf5-8027-8ab335c72220",
            occurredAt: new Date().toISOString(),
            event: "token_refresh_failed",
            source: "extension_background",
            context: {
              operationId: "anonymous-refresh",
              queueAgeMs: 1000,
              queueSendAttempts: 2,
              queueLastStatus: 0,
              queueLastFailure: "network",
              message: "private",
            },
          },
        ],
      },
      false,
    );
    const args = rpcMock.mock.calls.find(
      (call) => call[0] === "incident_ingest",
    )?.[1];
    expect(args.p_verified).toBe(false);
    expect(args.p_event.businessLog.full_request_body).not.toHaveProperty(
      "analyticsOnly",
    );
    expect(JSON.stringify(args.p_event.businessLog)).not.toContain("private");
  });

  it("retains the real background failure cohort beyond three examples and suppresses it after same-client renewal", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
      );
      await db.exec(
        readFileSync(
          "migrations/2026-10-19_actionable_auth_email_indexes.sql",
          "utf8",
        ).replace(/ CONCURRENTLY/g, ""),
      );
      await db.exec(
        readFileSync(
          "migrations/2026-10-19_actionable_auth_email_policy.sql",
          "utf8",
        ),
      );
      rpcMock.mockImplementation(async (_name, args) => ({
        data: (
          await db.query<any>(
            "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
            [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
          )
        ).rows[0].result,
      }));
      let lastOperation = "";
      const now = Date.now();
      for (let index = 0; index < 7; index++) {
        lastOperation = `b423926a-35a6-4bf5-8027-8ab335c7212${index}`;
        const event = {
          id: `b423926a-35a6-4bf5-8027-8ab335c7222${index}`,
          event: "token_refresh_failed",
          source: "extension_background",
          extensionVersion: "1.4.21",
          occurredAt: new Date(now - (8 - index) * 60000).toISOString(),
          context: {
            operationId: lastOperation,
            analyticsClientId: "same-browser",
            entryPoint: "scheduled_refresh",
            message: "Failed to fetch",
            stack: "unnecessary-stack",
            access_token: "private",
            queueAgeMs: 51553000,
            queueSendAttempts: 6,
            queueLastStatus: 0,
            queueLastAttemptAgeMs: 3600000,
            queueLastFailure: "network",
            ...(index === 0
              ? {
                  queueDropped: 2,
                  queueDroppedCapacity: 2,
                  queueDroppedEventTypes: '{"token_refresh_failed":2}',
                }
              : {}),
          },
        };
        expect(
          (await postEvent({ schemaVersion: 2, events: [event] })).body,
        ).toMatchObject({ acknowledgedIds: [event.id] });
      }
      const retained = (
        await db.query<any>(
          "SELECT full_request_body FROM api_logs WHERE endpoint='/event/token_refresh_failed'",
        )
      ).rows;
      expect(retained).toHaveLength(7);
      expect(JSON.stringify(retained)).not.toContain("private");
      expect(JSON.stringify(retained)).not.toContain("unnecessary-stack");
      expect(retained[0].full_request_body).toMatchObject({
        analyticsOnly: true,
        context: {
          queueAgeMs: 51553000,
          queueSendAttempts: 6,
          queueLastStatus: 0,
          queueLastAttemptAgeMs: 3600000,
          queueLastFailure: "network",
        },
      });
      expect(
        retained.find((row) => row.full_request_body.context.queueDropped)
          ?.full_request_body,
      ).toMatchObject({
        analyticsOnly: true,
        context: {
          queueDropped: 2,
          queueDroppedCapacity: 2,
          queueDroppedEventTypes: '{"token_refresh_failed":2}',
        },
      });
      const success = {
        id: "c423926a-35a6-4bf5-8027-8ab335c72229",
        event: "auth_session_result",
        source: "extension_background",
        extensionVersion: "1.4.21",
        occurredAt: new Date().toISOString(),
        context: {
          operationId: lastOperation,
          analyticsClientId: "same-browser",
          authRefreshOperationId: "d423926a-35a6-4bf5-8027-8ab335c72229",
          resultStatus: "silent_renewed",
          reason: "token_refresh_success",
          signInRequired: false,
        },
      };
      expect(
        (await postEvent({ schemaVersion: 2, events: [success] })).body,
      ).toMatchObject({ acknowledgedIds: [success.id] });
      expect(
        (await db.query("SELECT * FROM incident_claim_notifications(5)")).rows,
      ).toHaveLength(0);
      expect(
        (
          await db.query<any>(
            "SELECT status,notification_status,occurrences,jsonb_array_length(examples) AS examples FROM incident_groups",
          )
        ).rows[0],
      ).toMatchObject({
        status: "open",
        notification_status: "quiet",
        occurrences: 7,
        examples: 3,
      });
      expect(
        (
          await db.query<any>(
            "SELECT count(*)::int AS n FROM incident_receipts",
          )
        ).rows[0].n,
      ).toBe(8);
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  }, 15000);

  it.each(["auth_action_result", "auth_session_result"])(
    "persists %s correlation through the endpoint and native SQL",
    async (eventName) => {
      const db = new PGlite();
      try {
        await db.exec(
          "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
        );
        await db.exec(
          readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
        );
        rpcMock.mockImplementation(async (_name, args) => {
          const result = await db.query<any>(
            "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
            [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
          );
          return { data: result.rows[0].result };
        });
        const outcomes =
          eventName === "auth_session_result"
            ? ["silent_renewed", "signed_in"]
            : [
                "refresh_joined",
                "credentials_returned",
                "blocked",
                "recovered",
                "succeeded",
              ];
        for (const [index, resultStatus] of outcomes.entries()) {
          const context = {
            operationId: "action-1",
            authRefreshOperationId: "refresh-1",
            parentOperationId: "action-1",
            entryPoint: "generate",
            resultStatus,
            ...(eventName === "auth_session_result"
              ? { signInRequired: false }
              : {}),
            attempt: index + 1,
          };
          const event = {
            id: `b423926a-35a6-4bf5-8027-8ab335c7222${index}`,
            occurredAt: new Date().toISOString(),
            event: eventName,
            extensionVersion: "1.4.20",
            source: index < 2 ? "extension_background" : "extension_content",
            context: { ...context, access_token: "private" },
          };
          expect(
            (await postEvent({ schemaVersion: 2, events: [event] })).body,
          ).toMatchObject({ acknowledgedIds: [event.id] });
          expect(
            (await postEvent({ schemaVersion: 2, events: [event] })).body,
          ).toMatchObject({ duplicateIds: [event.id] });
          const row = (
            await db.query<any>(
              "SELECT user_id,full_request_body FROM api_logs WHERE full_request_body->>'transportEventId'=$1",
              [event.id],
            )
          ).rows[0];
          expect(row).toMatchObject({
            user_id: USER_ID,
            full_request_body: { context },
          });
          expect(JSON.stringify(row)).not.toContain("private");
          if (eventName === "auth_session_result")
            expect(row.full_request_body).toMatchObject({
              occurredAt: event.occurredAt,
              transportEventId: event.id,
              extensionVersion: "1.4.20",
            });
        }
        expect(
          (await db.query<any>("SELECT id FROM api_logs")).rows,
        ).toHaveLength(outcomes.length);
        expect(
          (await db.query<any>("SELECT id FROM incident_groups")).rows,
        ).toHaveLength(0);
        expect(
          (await db.query<any>("SELECT id FROM incident_flows WHERE running"))
            .rows,
        ).toHaveLength(0);
      } finally {
        rpcMock.mockReset();
        await db.close();
      }
    },
    15000,
  );

  it.each([
    [
      "generation_error",
      {
        target: "draft_workspace",
        errorCode: "network_error",
        stage: "photo_upload_send",
        errorName: "load_failed",
      },
    ],
    [
      "web_paywall_view",
      { reason: "plans", entryPoint: "profile_menu", tier: "free" },
    ],
    [
      "checkout_start",
      { reason: "plans", entryPoint: "profile_menu", tier: "pro" },
    ],
    [
      "web_style_setup",
      {
        phase: "complete",
        method: "apply",
        descriptionLength: "short",
        useBulletPoints: true,
        useHashtags: false,
        useEmojis: false,
        includeSellerNote: true,
      },
    ],
    [
      "web_style_setup",
      {
        phase: "complete",
        method: "skip",
        descriptionLength: "long",
        useBulletPoints: false,
        useHashtags: true,
        useEmojis: true,
        includeSellerNote: false,
      },
    ],
  ])(
    "retains safe %s funnel context through the endpoint and business log",
    async (event, choices) => {
      const context = {
        ...choices,
        source: "home_hero",
        webSessionId: "session-1",
        analyticsClientId: "browser-1",
      };
      const response = await postEvent({
        schemaVersion: 2,
        events: [
          {
            id: "b423926a-35a6-4bf5-8027-8ab335c72223",
            occurredAt: new Date().toISOString(),
            event,
            source: "mobile_web",
            page: "/app",
            context: {
              ...context,
              descriptionFooterText: "private note",
              imageUrl: "https://private.test/photo",
            },
          },
        ],
      });
      expect(response.statusCode).toBe(200);
      const write = rpcMock.mock.calls.find(
        ([name]) => name === "incident_ingest",
      )![1].p_event;
      expect(write.context).toEqual(context);
      expect(write.businessLog.full_request_body.context).toEqual(context);
      expect(write.definition.kind).toBe(
        event === "checkout_start" ? "checkpoint" : "business",
      );
      expect(write.definition.running).not.toBe(true);
    },
  );

  it.each(
    ["extension_content", "extension_popup", "website", "mobile_web"].flatMap(
      (source) =>
        ["checkout_start", "checkout_opened", "checkout_failed"].map(
          (event) => [source, event],
        ),
    ),
  )(
    "retains %s %s checkout evidence with safe attribution",
    async (source, event) => {
      const occurredAt = new Date(Date.now() - 60000).toISOString();
      const id = "c423926a-35a6-4bf5-8027-8ab335c72224";
      const context = {
        operationId: "checkout-attempt",
        checkoutType: "credit_pack",
        packId: "credits_50",
        limitCode: "free_lifetime_limit",
        errorCode: "checkout_unavailable",
      };
      await postEvent({
        schemaVersion: 2,
        events: [
          {
            id,
            occurredAt,
            event,
            source,
            context: {
              ...context,
              checkoutUrl: "https://checkout.stripe.com/private",
              token: "private",
            },
          },
        ],
      });
      const write = rpcMock.mock.calls.find(
        ([name]) => name === "incident_ingest",
      )![1].p_event;
      expect(write.businessLog?.full_request_body).toMatchObject({
        event,
        source,
        transportEventId: id,
        occurredAt,
        context,
      });
      expect(JSON.stringify(write.businessLog)).not.toContain("private");
      expect(write.definition.kind).toBe(
        event === "checkout_failed" ? "incident" : "checkpoint",
      );
    },
  );

  it("persists anonymous and verified web events once across response-loss retries", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
      );
      rpcMock.mockImplementation(async (_name, args) => {
        const result = await db.query<any>(
          "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
          [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
        );
        return { data: result.rows[0].result };
      });
      const visit = {
        id: "a423926a-35a6-4bf5-8027-8ab335c72223",
        occurredAt: new Date().toISOString(),
        event: "web_app_view",
        source: "mobile_web",
        page: "/app?secret=private",
        context: {
          analyticsClientId: "browser-1",
          webSessionId: "session-1",
          source: "home_hero",
          description: "private text",
          imageUrl: "private image",
          token: "private token",
        },
      };
      expect(
        (await postEvent({ schemaVersion: 2, events: [visit] }, false)).body,
      ).toMatchObject({ acknowledgedIds: [visit.id] });
      expect(
        (await postEvent({ schemaVersion: 2, events: [visit] }, false)).body,
      ).toMatchObject({ duplicateIds: [visit.id] });
      const auth = {
        ...visit,
        id: "b423926a-35a6-4bf5-8027-8ab335c72223",
        event: "auth_complete",
        accountId: USER_ID,
        context: {
          analyticsClientId: "browser-1",
          webSessionId: "session-1",
          method: "email",
        },
      };
      expect(
        (await postEvent({ schemaVersion: 2, events: [auth] })).body,
      ).toMatchObject({ acknowledgedIds: [auth.id] });
      expect(
        (await postEvent({ schemaVersion: 2, events: [auth] })).body,
      ).toMatchObject({ duplicateIds: [auth.id] });
      const checkout = {
        ...auth,
        id: "c423926a-35a6-4bf5-8027-8ab335c72223",
        event: "checkout_start",
        context: {
          tier: "starter",
          analyticsClientId: "browser-1",
          webSessionId: "session-1",
        },
      };
      expect(
        (await postEvent({ schemaVersion: 2, events: [checkout] })).body,
      ).toMatchObject({ acknowledgedIds: [checkout.id] });
      const rows = (
        await db.query<any>(
          "SELECT user_id,full_request_body FROM api_logs ORDER BY created_at",
        )
      ).rows;
      expect(rows).toHaveLength(3);
      expect(rows[0].user_id).toBeNull();
      expect(rows[1].user_id).toBe(USER_ID);
      expect(rows[0].full_request_body).toMatchObject({
        source: "mobile_web",
        page: "/app",
        transportEventId: visit.id,
        context: {
          analyticsClientId: "browser-1",
          webSessionId: "session-1",
          source: "home_hero",
        },
      });
      expect(rows[1].full_request_body.context.method).toBe("email");
      expect(rows[2].full_request_body).toMatchObject({
        event: "checkout_start",
        source: "mobile_web",
        transportEventId: checkout.id,
        context: { tier: "starter" },
      });
      const extensionCheckout = {
        ...checkout,
        id: "c423926a-35a6-4bf5-8027-8ab335c72225",
        source: "extension_content",
      };
      await postEvent({ schemaVersion: 2, events: [extensionCheckout] });
      await postEvent({ schemaVersion: 2, events: [extensionCheckout] });
      expect(
        (
          await db.query<any>(
            "SELECT id FROM api_logs WHERE full_request_body->>'transportEventId'=$1",
            [extensionCheckout.id],
          )
        ).rows,
      ).toHaveLength(1);
      expect(
        (await db.query<any>("SELECT id FROM incident_flows WHERE running"))
          .rows,
      ).toHaveLength(0);
      expect(JSON.stringify(rows)).not.toContain("private");
      const gate = {
        ...visit,
        event: "photo_first_auth_gate",
        id: "c423926a-35a6-4bf5-8027-8ab335c72226",
        context: {
          ...visit.context,
          analyticsClientId: "123e4567-e89b-42d3-a456-426614174008",
          webSessionId: "123e4567-e89b-42d3-a456-426614174001",
          entryPoint: "generate_draft",
          email: "private@example.test",
        },
      };
      expect(
        (await postEvent({ schemaVersion: 2, events: [gate] }, false)).body,
      ).toMatchObject({ acknowledgedIds: [gate.id] });
      expect(
        (await postEvent({ schemaVersion: 2, events: [gate] }, false)).body,
      ).toMatchObject({ duplicateIds: [gate.id] });
      const draftEvent = {
        ...gate,
        id: "c423926a-35a6-4bf5-8027-8ab335c72227",
        event: "first_draft_step",
        context: {
          ...gate.context,
          entryPoint: "ready",
          title: "private draft",
          receipt: "private receipt",
        },
      };
      expect(
        (await postEvent({ schemaVersion: 2, events: [draftEvent] }, false))
          .body,
      ).toMatchObject({ acknowledgedIds: [draftEvent.id] });
      const guestRows = (
        await db.query(
          "SELECT user_id, ip_address, user_agent, full_request_body FROM api_logs WHERE endpoint='/event/first_draft_step'",
        )
      ).rows;
      expect(guestRows).toMatchObject([
        {
          user_id: null,
          ip_address: null,
          user_agent: null,
          full_request_body: { context: { entryPoint: "ready" } },
        },
      ]);
      expect(JSON.stringify(guestRows)).not.toContain("private");
      const workspaceItemId = "c423926a-35a6-4bf5-8027-8ab335c72229";
      const steps = [
        "visible",
        "copied",
        "plans_open",
        "checkout_click",
        "payment_verified",
        "filled",
        "changed",
      ].map((entryPoint, i) => ({
        ...draftEvent,
        id: "c423926a-35a6-4bf5-8027-8ab335c7223" + i,
        source: ["filled", "changed"].includes(entryPoint)
          ? "extension_content"
          : "mobile_web",
        extensionVersion: "1.4.63",
        context: {
          ...draftEvent.context,
          workspaceItemId,
          entryPoint,
          elapsedMs: 24123,
          field: entryPoint === "copied" ? "title" : "private",
          method: "private",
          count: 200,
          mode: "single",
          titleChanged: true,
          descriptionChanged: false,
          finalTitle: "private seller edit",
          email: "private@example.test",
        },
      }));
      expect(
        (await postEvent({ schemaVersion: 2, events: steps }, false)).body,
      ).toMatchObject({
        acknowledgedIds: expect.arrayContaining(steps.map((e) => e.id)),
      });
      const tracked = (
        await db.query<any>(
          "SELECT user_id,ip_address,user_agent,full_request_body FROM api_logs WHERE endpoint='/event/first_draft_step' and full_request_body->'context'->>'workspaceItemId'=$1",
          [workspaceItemId],
        )
      ).rows;
      expect(tracked).toHaveLength(steps.length);
      expect(JSON.stringify(tracked)).not.toContain("private");
      for (const row of tracked) {
        expect(row).toMatchObject({
          user_id: null,
          ip_address: null,
          user_agent: null,
        });
        expect(row.full_request_body.context).toMatchObject({
          elapsedMs: 24123,
          mode: "single",
        });
        expect(row.full_request_body.context).not.toHaveProperty("count");
      }
      expect(
        tracked.find((r) => r.full_request_body.context.entryPoint === "copied")
          .full_request_body.context.field,
      ).toBe("title");
      expect(
        tracked.find((r) => r.full_request_body.context.entryPoint === "filled")
          .full_request_body.source,
      ).toBe("extension_content");
      for (const { full_request_body: body } of tracked) {
        if (body.context.entryPoint === "changed") {
          expect(body.context).toMatchObject({
            titleChanged: true,
            descriptionChanged: false,
          });
        } else {
          expect(body.context).not.toHaveProperty("titleChanged");
        }
      }
      const handoffs = (
        await db.query<any>(
          "SELECT user_id, ip_address, user_agent, full_request_body FROM api_logs WHERE endpoint='/event/photo_first_auth_gate'",
        )
      ).rows;
      expect(handoffs).toEqual([
        {
          user_id: null,
          ip_address: null,
          user_agent: null,
          full_request_body: expect.objectContaining({
            transportEventId: gate.id,
            context: {
              analyticsClientId: gate.context.analyticsClientId,
              webSessionId: gate.context.webSessionId,
              entryPoint: "generate_draft",
            },
          }),
        },
      ]);
      const view = {
        id: "c423926a-35a6-4bf5-8027-8ab335c72221",
        event: "site_page_view",
        source: "website",
        page: "/pricing?private=1",
        occurredAt: new Date().toISOString(),
        context: {
          visitSource: "reddit_paid",
          analyticsClientId: "b423926a-35a6-4bf5-8027-8ab335c72221",
          message: "private",
        },
      };
      await postEvent(
        { schemaVersion: 2, events: [view] },
        false,
        "Mozilla/5.0",
      );
      await postEvent(
        {
          schemaVersion: 2,
          events: [{ ...view, id: "c423926a-35a6-4bf5-8027-8ab335c72222" }],
        },
        false,
        "Googlebot/2.1",
      );
      const visits = await db.query<any>(
        "SELECT user_agent,ip_address,full_request_body FROM api_logs WHERE endpoint='/event/site_page_view'",
      );
      expect(visits.rows).toHaveLength(1);
      expect(visits.rows[0]).toMatchObject({
        user_agent: null,
        ip_address: null,
        full_request_body: {
          page: "/pricing",
          context: {
            visitSource: "reddit_paid",
            analyticsClientId: view.context.analyticsClientId,
          },
        },
      });
      expect(JSON.stringify(visits.rows)).not.toContain("private");
      for (const [index, event] of [
        "home_hero_exposure",
        "chrome_store_click",
      ].entries()) {
        const item = {
          id: `e423926a-35a6-4bf5-8027-8ab335c7222${index}`,
          occurredAt: new Date(Date.now() - 3600000).toISOString(),
          event,
          source: "website",
          context: {
            analyticsClientId: "browser-1",
            heroExperiment: "mobile-entry-v1",
            heroVariant: "b",
          },
        };
        await postEvent(
          { schemaVersion: 2, events: [item] },
          false,
          "Googlebot/2.1",
        );
        const actual = (
          await db.query<any>(
            "SELECT full_request_body FROM api_logs WHERE endpoint=$1",
            [`/event/${event}`],
          )
        ).rows[0].full_request_body;
        expect(actual).toMatchObject({
          occurredAt: item.occurredAt,
          transportEventId: item.id,
          context: { heroExperiment: "mobile-entry-v1", heroVariant: "b" },
        });
        if (event === "home_hero_exposure")
          expect(actual.automatedTraffic).toBe(true);
      }
      expect(
        (await db.query<any>("SELECT id FROM incident_groups")).rows,
      ).toHaveLength(0);
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  }, 15000);

  it.each([false, true])(
    "durably retains drop evidence and deduplicates retries (internal account: %s)",
    async (internal) => {
      const { ApiLogger } = await import("../../../utils/apiLogger.js");
      vi.spyOn(ApiLogger, "isInternalLogExcludedEmail").mockReturnValue(
        internal,
      );
      const db = new PGlite();
      try {
        await db.exec(
          "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
        );
        await db.exec(
          readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
        );
        rpcMock.mockImplementation(async (name, args) => {
          const result = await db.query<any>(
            "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
            [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
          );
          return { data: result.rows[0].result };
        });
        const id = "a423926a-35a6-4bf5-8027-8ab335c72223";
        const occurredAt = new Date().toISOString();
        const context = {
          queueDropped: 57,
          queueDroppedExpired: 50,
          queueDroppedCapacity: 5,
          queueDroppedRejected: 2,
          queueDroppedCritical: 1,
          queueDroppedCustomerReports: 1,
          queueDropLastRejection: "expired",
          queueDroppedEventTypes:
            '{"generate_error":1,"token_refresh_failed":56}',
          authorization: "Bearer private",
          photos: ["private-photo"],
          message: "internal product detail",
        };
        const body = {
          schemaVersion: 2,
          events: [
            {
              id,
              occurredAt,
              event: "token_refresh_start",
              source: "extension_background",
              extensionVersion: "1.4.11",
              context,
            },
          ],
        };
        expect((await postEvent(body)).body).toMatchObject({
          acknowledgedIds: [id],
        });
        expect((await postEvent(body)).body).toMatchObject({
          duplicateIds: [id],
        });
        const rows = (
          await db.query<any>("SELECT endpoint,full_request_body FROM api_logs")
        ).rows;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          endpoint: "/event/telemetry_queue_dropped",
          full_request_body: {
            event: "token_refresh_start",
            occurredAt,
            transportEventId: id,
            extensionVersion: "1.4.11",
            context: {
              queueDropped: 57,
              queueDroppedExpired: 50,
              queueDroppedCapacity: 5,
              queueDroppedRejected: 2,
              queueDroppedCritical: 1,
              queueDroppedCustomerReports: 1,
              queueDropLastRejection: "expired",
              queueDroppedEventTypes:
                '{"generate_error":1,"token_refresh_failed":56}',
            },
          },
        });
        expect(JSON.stringify(rows)).not.toMatch(/private/);
        if (internal)
          expect(JSON.stringify(rows)).not.toMatch(/internal product detail/);
        expect(
          (
            await db.query<any>(
              "SELECT client_dropped FROM incident_daily_budgets",
            )
          ).rows,
        ).toEqual([{ client_dropped: 57 }]);
        expect(
          (await db.query<any>("SELECT id FROM incident_groups")).rows,
        ).toHaveLength(0);
      } finally {
        rpcMock.mockReset();
        await db.close();
      }
    },
    // Includes cold embedded PostgreSQL startup under the full suite's load,
    // matching the bounded fixture budget of the other database tests below.
    15000,
  );

  it("closes a successful batch parent without hiding a genuinely stalled batch", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
      );
      rpcMock.mockImplementation(async (name, args) => {
        if (name !== "incident_ingest") return { data: false };
        const result = await db.query<{ result: unknown }>(
          "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
          [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
        );
        return { data: result.rows[0].result, error: null };
      });
      // The real loaded-extension trace sends Done with both identifiers.
      const events = [
        { event: "batch_start", context: { batchId: "completed-batch" } },
        {
          event: "generate_request",
          context: {
            batchId: "completed-batch",
            generationAttemptId: "last-item",
          },
        },
        {
          event: "generate_success",
          context: {
            batchId: "completed-batch",
            generationAttemptId: "last-item",
          },
        },
        {
          event: "batch_worker_progress",
          context: {
            batchId: "completed-batch",
            generationAttemptId: "last-item",
          },
        },
        {
          event: "batch_done",
          context: {
            batchId: "completed-batch",
            generationAttemptId: "last-item",
          },
        },
        { event: "batch_start", context: { batchId: "genuine-stall" } },
      ];
      for (const [index, entry] of events.entries()) {
        const response = await postEvent({
          schemaVersion: 2,
          events: [
            {
              ...entry,
              id: `b423926a-35a6-4bf5-8027-8ab335c7333${index}`,
              occurredAt: new Date().toISOString(),
              source: "extension_content",
              extensionVersion: "1.4.17",
            },
          ],
        });
        expect(response.statusCode).toBe(200);
      }
      const completed = (
        await db.query<any>(
          "SELECT stage,running FROM incident_flows WHERE operation_id='completed-batch'",
        )
      ).rows;
      expect(completed).toEqual([{ stage: "user_review", running: false }]);
      await db.exec(
        "UPDATE incident_flows SET last_progress_at=now()-interval '10 minutes'",
      );
      await db.query("SELECT incident_sweep(100)");
      const incidents = (
        await db.query<any>(
          "SELECT examples FROM incident_groups WHERE event='operation_possibly_stalled'",
        )
      ).rows;
      expect(incidents).toHaveLength(1);
      expect(incidents[0].examples[0].operationId).toBe("genuine-stall");
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  }, 15000);

  it("persists injected phone-script warnings without email while real exceptions still alert", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
      );
      rpcMock.mockImplementation(async (name, args) => {
        if (name !== "incident_ingest") return { data: false };
        const result = await db.query<{ result: unknown }>(
          "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
          [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
        );
        return { data: result.rows[0].result, error: null };
      });
      const messages = [
        "TypeError: undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')",
        "TypeError: undefined is not an object (evaluating 'window.__firefox__.reader')",
        "ReferenceError: Can't find variable: __firefox__",
      ];
      for (let n = 0; n < 4; n++) {
        const message = messages[n] || "La";
        const response = await postEvent({
          schemaVersion: 2,
          events: [
            {
              id: `b423926a-35a6-4bf5-8027-8ab335c7222${n}`,
              occurredAt: new Date().toISOString(),
              event: "own_context_exception",
              source: "phone_upload_page",
              context: {
                errorName:
                  n === 3 ? "Error" : n === 2 ? "ReferenceError" : "TypeError",
                message,
                stack: "global code@[url]",
                ...(n === 3
                  ? {
                      exceptionProvenance: {
                        version: 1,
                        pageRuntime: 1,
                        capture: "error",
                        location: {
                          source: "phone_page",
                          line: 726,
                          column: 18,
                          token: "private",
                        },
                        frames: [
                          { source: "phone_runtime", line: 726, column: 18 },
                        ],
                        filename:
                          "https://autolister.app/phone-upload?s=private",
                      },
                    }
                  : {}),
              },
            },
          ],
        });
        expect(response.statusCode).toBe(200);
      }
      const rows = (
        await db.query<any>(
          "SELECT event,severity,notification_status,examples FROM incident_groups",
        )
      ).rows;
      const warnings = rows.filter(
        (row) => row.event === "browser_script_exception",
      );
      expect(warnings).toHaveLength(2);
      expect(
        warnings.every(
          (row) =>
            row.severity === "warning" && row.notification_status === "quiet",
        ),
      ).toBe(true);
      expect(
        warnings
          .flatMap((row) => row.examples)
          .map((example) => example.context.message),
      ).toEqual(expect.arrayContaining(messages));
      expect(
        rows.find((row) => row.event === "own_context_exception"),
      ).toMatchObject({ severity: "blocking", notification_status: "pending" });
      const retained = rows.find((row) => row.event === "own_context_exception")
        .examples[0].context;
      expect(retained.exceptionProvenance).toEqual({
        version: 1,
        pageRuntime: 1,
        capture: "error",
        location: { source: "phone_page", line: 726, column: 18 },
        frames: [{ source: "phone_runtime", line: 726, column: 18 }],
      });
      expect(JSON.stringify(retained)).not.toContain("private");
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  }, 15000);

  it("saves legacy generation pairs without creating running watchdog flows", async () => {
    const response = await postEvent({
      events: [
        {
          event: "generate_request",
          source: "extension_content",
          extensionVersion: "1.4.6",
          context: { generationAttemptId: "legacy-attempt", photoCount: 4 },
        },
        {
          event: "generate_success",
          source: "extension_content",
          extensionVersion: "1.4.6",
          context: { photoCount: 4 },
        },
      ],
    });
    expect(response.statusCode).toBe(204);
    const writes = rpcMock.mock.calls
      .filter(([name]) => name === "incident_ingest")
      .map(([, args]) => args.p_event);
    expect(writes).toHaveLength(2);
    expect(writes.map((event) => event.definition)).toEqual([
      { kind: "checkpoint", stage: "generation_requested", running: false },
      { kind: "checkpoint", stage: "generation_received", running: false },
    ]);
    expect(writes[0].operationId).toBe("legacy-attempt");
    expect(writes[1].operationId).toBeNull();
    for (const event of writes) {
      expect(event.context.photoCount).toBe(4);
      expect(event.businessLog.endpoint).toBe(`/event/${event.event}`);
    }
  });

  it("does not raise legacy generation stalls in the real database sweep", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; " +
          "CREATE TABLE api_logs (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, user_id uuid, user_email text, endpoint text, request_method text, response_status integer, user_agent text, origin text, ip_address text, full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
      );
      rpcMock.mockImplementation(async (name, args) => {
        expect(name).toBe("incident_ingest");
        const result = await db.query<{ result: unknown }>(
          "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
          [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
        );
        return { data: result.rows[0].result, error: null };
      });
      const response = await postEvent({
        events: [
          {
            event: "generate_request",
            source: "extension_content",
            context: { generationAttemptId: "legacy-request" },
          },
          { event: "generate_success", source: "extension_content" },
        ],
      });
      expect(response.statusCode).toBe(204);
      await db.exec(
        "UPDATE incident_flows SET last_progress_at=now()-interval '6 minutes'; SELECT incident_sweep(100);",
      );
      expect((await db.query("SELECT * FROM incident_groups")).rows).toEqual(
        [],
      );
      const flows = (await db.query("SELECT running FROM incident_flows")).rows;
      expect(flows).toEqual([{ running: false }, { running: false }]);
      expect((await db.query("SELECT id FROM api_logs")).rows).toHaveLength(2);
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  }, 15000);

  it("watches version 2 generation requests but stops the timer after receipt regardless of release label", async () => {
    const events = ["generate_request", "generate_success"].map(
      (event, index) => ({
        id: `a423926a-35a6-4bf5-8027-8ab335c7111${index}`,
        occurredAt: new Date().toISOString(),
        event,
        source: "extension_content",
        extensionVersion: "1.4.6",
        context: { generationAttemptId: "correlated-attempt", photoCount: 4 },
      }),
    );
    const response = await postEvent({ schemaVersion: 2, events });
    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      acknowledgedIds: events.map((event) => event.id),
    });
    const writes = rpcMock.mock.calls
      .filter(([name]) => name === "incident_ingest")
      .map(([, args]) => args.p_event);
    expect(writes).toHaveLength(2);
    expect(writes.map((event) => event.definition)).toEqual([
      { kind: "checkpoint", stage: "generation_requested", running: true },
      { kind: "checkpoint", stage: "generation_received", running: false },
    ]);
    expect(
      writes.every((event) => event.operationId === "correlated-attempt"),
    ).toBe(true);
  });

  it("still records explicit legacy generation failures as incidents", async () => {
    const response = await postEvent({
      event: "generate_error",
      source: "extension_content",
      extensionVersion: "1.4.6",
      context: { generationAttemptId: "failed-attempt", statusCode: 500 },
    });
    expect(response.statusCode).toBe(204);
    const write = rpcMock.mock.calls.find(
      ([name]) => name === "incident_ingest",
    )![1].p_event;
    expect(write.definition.kind).toBe("incident");
    expect(write.operationId).toBe("failed-attempt");
  });

  it.each(["checkout_start", "billing_portal_start"])(
    "retains uncorrelated %s evidence without creating a false running flow",
    async (event) => {
      const response = await postEvent(
        {
          schemaVersion: 2,
          events: [
            {
              id: "c423926a-35a6-4bf5-8027-8ab335c71110",
              occurredAt: new Date().toISOString(),
              event,
              source: "website",
              context: {},
            },
          ],
        },
        false,
      );
      expect(response.statusCode).toBe(200);
      const write = rpcMock.mock.calls.find(
        ([name]) => name === "incident_ingest",
      )![1].p_event;
      expect(write.definition).toMatchObject({
        kind: "checkpoint",
        stage: "checkout_requested",
        running: false,
      });
    },
  );

  it("ends correlated checkout flows in the real sweep while retaining genuine pending requests and failures", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE api_logs (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, user_id uuid, user_email text, endpoint text, request_method text, response_status integer, user_agent text, origin text, ip_address text, full_request_body jsonb);",
      );
      await db.exec(
        readFileSync("migrations/2026-10-03_incident_tracking.sql", "utf8"),
      );
      rpcMock.mockImplementation(async (name, args) => {
        expect(name).toBe("incident_ingest");
        const result = await db.query<{ result: unknown }>(
          "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
          [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
        );
        return { data: result.rows[0].result, error: null };
      });
      const pairs = [
        ["checkout_start", null],
        ["billing_portal_start", null],
        ["checkout_start", "complete"],
        ["checkout_opened", "complete"],
        ["billing_portal_start", "portal"],
        ["billing_portal_opened", "portal"],
        ["checkout_start", "failed"],
        ["checkout_failed", "failed"],
        ["checkout_start", "pending"],
      ];
      const response = await postEvent(
        {
          schemaVersion: 2,
          events: pairs.map(([event, operationId], index) => ({
            id: `c423926a-35a6-4bf5-8027-8ab335c7111${index}`,
            occurredAt: new Date(Date.now() + index).toISOString(),
            event,
            source: "website",
            context: {
              ...(operationId ? { operationId } : {}),
              ...(event === "checkout_failed"
                ? {
                    stage: "checkout_requested",
                    errorCode: "CHECKOUT_REQUEST_ERROR",
                  }
                : {}),
            },
          })),
        },
        false,
      );
      expect(response.statusCode).toBe(200);
      await db.exec(
        "UPDATE incident_flows SET last_progress_at=now()-interval '6 minutes'; SELECT incident_sweep(100);",
      );
      const groups = (
        await db.query("SELECT event FROM incident_groups ORDER BY event")
      ).rows;
      expect(groups).toEqual([
        { event: "checkout_failed" },
        { event: "operation_possibly_stalled" },
      ]);
      const stalled = (
        await db.query(
          "SELECT examples->0->>'operationId' AS operation FROM incident_groups WHERE event='operation_possibly_stalled'",
        )
      ).rows;
      expect(stalled).toEqual([{ operation: "pending" }]);
      expect(
        (await db.query("SELECT * FROM incident_flows WHERE running=true"))
          .rows,
      ).toEqual([]);
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  });

  it("durably accepts authenticated listing reports", async () => {
    const response = await postEvent({
      event: "listing_report_submitted",
      source: "extension_content",
      page: "https://www.vinted.nl/items/new",
      plan: "pro",
      extensionVersion: "1.3.25",
      context: {
        category: "tool_bug",
        message: "The generated title is empty",
      },
    });

    expect(response.statusCode).toBe(204);
    expect(rpcMock).toHaveBeenCalledWith(
      "incident_ingest",
      expect.objectContaining({
        p_verified: true,
        p_user_id: USER_ID,
        p_event: expect.objectContaining({
          event: "listing_report_submitted",
          definition: expect.objectContaining({ kind: "report" }),
        }),
      }),
    );
  });

  it("acknowledges a report only after its permanent record commits, then deduplicates a lost reply", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        "CREATE ROLE service_role; CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE profiles(id uuid PRIMARY KEY,email text); CREATE TABLE api_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),created_at timestamptz DEFAULT now(),user_id uuid,user_email text,endpoint text,request_method text,response_status integer,user_agent text,origin text,ip_address text,full_request_body jsonb);",
      );
      for (const migration of [
        "2026-10-03_incident_tracking.sql",
        "2026-10-08_customer_report_history.sql",
      ])
        await db.exec(readFileSync(`migrations/${migration}`, "utf8"));
      rpcMock.mockImplementation(async (name, args) => {
        expect(name).toBe("incident_ingest");
        try {
          const result = await db.query<any>(
            "SELECT incident_ingest($1::jsonb,$2::uuid,$3::boolean) AS result",
            [JSON.stringify(args.p_event), args.p_user_id, args.p_verified],
          );
          return { data: result.rows[0].result };
        } catch (error) {
          return { error };
        }
      });
      const id = "a423926a-35a6-4bf5-8027-8ab335c72222";
      const body = {
        schemaVersion: 2,
        events: [
          {
            id,
            occurredAt: new Date().toISOString(),
            event: "listing_report_submitted",
            source: "extension_content",
            context: {
              category: "tool_bug",
              message: "My photos disappeared",
              operationId: id,
              userId: "forged",
            },
          },
        ],
      };
      await db.exec(
        "ALTER TABLE api_logs ADD CONSTRAINT reject_report CHECK(endpoint <> '/event/listing_report_submitted')",
      );
      const failed = await postEvent(body);
      expect(failed.statusCode).toBe(503);
      expect(failed.body).toMatchObject({
        acknowledgedIds: [],
        duplicateIds: [],
      });
      await db.exec("ALTER TABLE api_logs DROP CONSTRAINT reject_report");
      const accepted = await postEvent(body);
      expect(accepted.statusCode).toBe(200);
      expect(accepted.body).toMatchObject({ acknowledgedIds: [id] });
      const retried = await postEvent(body);
      expect(retried.body).toMatchObject({
        acknowledgedIds: [],
        duplicateIds: [id],
        reports: (accepted.body as any).reports,
      });
      expect(
        (
          await db.query<any>(
            "SELECT user_id,full_request_body->'context' AS context FROM api_logs",
          )
        ).rows,
      ).toEqual([
        {
          user_id: USER_ID,
          context: {
            category: "tool_bug",
            message: "My photos disappeared",
            operationId: id,
          },
        },
      ]);
      expect(
        (await db.query<any>("SELECT occurrences FROM incident_groups")).rows,
      ).toEqual([{ occurrences: 1 }]);
    } finally {
      rpcMock.mockReset();
      await db.close();
    }
  });

  it("keeps ordinary product events distinct from reports", async () => {
    const response = await postEvent({
      event: "listing_report_opened",
      context: { source: "listing_tools" },
    });

    expect(response.statusCode).toBe(204);
    expect(
      rpcMock.mock.calls.every(
        ([, args]) =>
          args.p_event.event !== "listing_report_submitted" ||
          args.p_verified === false,
      ),
    ).toBe(true);
  });

  it("returns a retryable error when legacy persistence fails", async () => {
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: { message: "database unavailable" },
    });
    const response = await postEvent({ event: "listing_tools_ready" });
    expect(response.statusCode).toBe(503);
    expect(response.headers["Retry-After"]).toBe("60");
  });

  it("returns per-event v2 acknowledgements and explicit rejections", async () => {
    const id = "a423926a-35a6-4bf5-8027-8ab335c71110";
    const response = await postEvent({
      schemaVersion: 2,
      events: [
        {
          id,
          occurredAt: new Date().toISOString(),
          event: "fields_apply_failed",
          source: "extension_content",
        },
        { id: "bad", event: "fields_apply_failed" },
      ],
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({
      acknowledgedIds: [id],
      duplicateIds: [],
      rejections: [{ id: "bad", reason: "invalid_id" }],
      reports: { [id]: "issue-1" },
    });
  });

  it("does not acknowledge v2 events after a database failure", async () => {
    rpcMock.mockResolvedValueOnce({
      data: null,
      error: { message: "db unavailable" },
    });
    const response = await postEvent({
      schemaVersion: 2,
      events: [
        {
          id: "a423926a-35a6-4bf5-8027-8ab335c71110",
          occurredAt: new Date().toISOString(),
          event: "fields_apply_failed",
        },
      ],
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).toMatchObject({ acknowledgedIds: [] });
  });

  it("does not let anonymous report events trigger email", async () => {
    const response = await postEvent(
      {
        event: "listing_report_submitted",
        context: { category: "other", message: "Something broke" },
      },
      false,
    );

    expect(response.statusCode).toBe(204);
    expect(
      rpcMock.mock.calls.every(
        ([, args]) =>
          args.p_event.event !== "listing_report_submitted" ||
          args.p_verified === false,
      ),
    ).toBe(true);
  });

  it("does not treat public uninstall attribution as report authentication", async () => {
    maybeSingleMock.mockResolvedValue({
      data: { id: USER_ID, email: "seller@example.com" },
      error: null,
    });

    const response = await postEvent(
      {
        events: [
          {
            event: "uninstall_feedback_submitted",
            source: "uninstall_page",
            page: "/uninstall",
            userId: USER_ID,
          },
          {
            event: "listing_report_submitted",
            context: { category: "other", message: "Something broke" },
          },
        ],
      },
      false,
    );

    expect(response.statusCode).toBe(204);
    expect(
      rpcMock.mock.calls.every(
        ([, args]) =>
          args.p_event.event !== "listing_report_submitted" ||
          args.p_verified === false,
      ),
    ).toBe(true);
  });

  it("accepts a report independently of notification delivery", async () => {
    const response = await postEvent({
      event: "listing_report_submitted",
      context: { category: "other", message: "Something broke" },
    });
    expect(response.statusCode).toBe(204);
    expect(rpcMock).toHaveBeenCalledOnce();
  });
});
