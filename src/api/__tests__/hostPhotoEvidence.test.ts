import { describe, expect, it } from "vitest";
import {
  sanitizeContext,
  normalizeIncidentEvent,
} from "../../../utils/incidents/contract";

describe("bounded native photo failure observations", () => {
  it("retains the evidence through incident event normalization used by ingestion", () => {
    const now = Date.parse("2026-12-15T20:00:00Z");
    const result = normalizeIncidentEvent(
      {
        id: "b7f96188-8827-43cb-b903-2b647874253c",
        occurredAt: new Date(now).toISOString(),
        event: "batch_paused",
        source: "extension_content",
        extensionVersion: "1.4.56",
        context: {
          phase: "host_photo_confirmation",
          hostPhotoEvidenceVersion: 1,
          nativePhotoRequestCount: 3,
          nativePhoto4xxCount: 3,
          loadedPreviewPhotoCount: 3,
          nativePhotoTimingAvailable: true,
        },
      },
      now,
    );
    expect(result.error).toBeUndefined();
    expect(result.value?.context).toMatchObject({
      hostPhotoEvidenceVersion: 1,
      nativePhotoRequestCount: 3,
      nativePhoto4xxCount: 3,
      loadedPreviewPhotoCount: 3,
      nativePhotoTimingAvailable: true,
    });
  });
  it("retains typed failure observations without changing existing interruption evidence", () => {
    const evidence = {
      hostPhotoEvidenceVersion: 1,
      loadedPreviewPhotoCount: 3,
      failedPreviewPhotoCount: 0,
      pendingPreviewPhotoCount: 0,
      nativeSrcAttributePhotoCount: 0,
      nativePhotoRequestCount: 3,
      nativePhoto2xxCount: 3,
      nativePhoto4xxCount: 0,
      nativePhoto5xxCount: 0,
      nativePhotoOtherStatusCount: 0,
      nativePhotoUnknownStatusCount: 0,
      nativePhotoTimingAvailable: true,
      nativePhotoTimingTruncated: false,
      hostPhotoPreviewTruncated: false,
      phase: "host_photo_confirmation",
      expectedPhotoCount: 3,
      confirmedPhotoCount: 0,
    };
    expect(sanitizeContext(evidence, false)).toEqual(evidence);
  });

  it.each([-1, 0.5, 101, Infinity, "https://private.invalid/photo", {}])(
    "rejects malformed or oversized preview counts: %j",
    (value) => {
      expect(
        sanitizeContext({ loadedPreviewPhotoCount: value }, false),
      ).toEqual({});
    },
  );

  it("rejects unsupported versions, oversized request counts and non-boolean availability", () => {
    expect(
      sanitizeContext(
        {
          hostPhotoEvidenceVersion: 2,
          nativePhotoRequestCount: 51,
          nativePhoto2xxCount: "https://private.invalid/photo",
          nativePhotoTimingAvailable: "true",
          nativePhotoTimingTruncated: {},
          hostPhotoPreviewTruncated: "private",
          nativePhotoUrls: ["https://private.invalid/photo"],
        },
        false,
      ),
    ).toEqual({});
  });
});
