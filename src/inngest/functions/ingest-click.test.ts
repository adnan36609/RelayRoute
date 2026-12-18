import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/db", () => ({
  db: {
    insert: vi.fn(),
    update: vi.fn(),
  },
}));

import { db } from "@/db";
import { clickEvents } from "@/db/schema";
import type { LinkClickedEventData } from "@/inngest/client";
import { ingestLinkClick, recordLinkClick } from "./ingest-click";

const insertMock = db.insert as unknown as Mock;
const updateMock = db.update as unknown as Mock;

const linkId = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const workspaceId = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const GOOGLEBOT_UA =
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";

const baseData: LinkClickedEventData = {
  eventId: "evt_01HTEST",
  linkId,
  workspaceId,
  clickedAt: "2026-01-15T10:00:00.000Z",
  userAgent: IPHONE_UA,
  referer: "https://www.google.com/search?q=relayroute",
  country: "US",
  city: "San Francisco",
};

interface InsertSetup {
  values: Mock;
  onConflictDoNothing: Mock;
  returning: Mock;
}

function setupInsert(rowsPerCall: unknown[][]): InsertSetup {
  let callIndex = 0;

  const values = vi.fn();
  const onConflictDoNothing = vi.fn();
  const returning = vi.fn();

  insertMock.mockImplementation(() => {
    const rows = rowsPerCall[callIndex] ?? [];
    callIndex += 1;

    returning.mockResolvedValue(rows);
    onConflictDoNothing.mockReturnValue({ returning });
    values.mockReturnValue({ onConflictDoNothing });

    return { values };
  });

  return { values, onConflictDoNothing, returning };
}

function setupUpdate(): { set: Mock; where: Mock } {
  const where = vi.fn().mockResolvedValue(undefined);
  const set = vi.fn().mockReturnValue({ where });

  updateMock.mockReturnValue({ set });

  return { set, where };
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ingestLinkClick configuration", () => {
  it("retries failed runs and deduplicates by event ID", () => {
    expect(ingestLinkClick.opts.retries).toBe(3);
    expect(ingestLinkClick.opts.idempotency).toBe("event.data.eventId");
  });
});

describe("recordLinkClick", () => {
  it("records a click event with normalized telemetry", async () => {
    const insert = setupInsert([[{ id: "event-row-id" }]]);
    const update = setupUpdate();

    const result = await recordLinkClick(baseData);

    expect(result).toEqual({
      recorded: true,
      clickEventId: "event-row-id",
    });

    expect(insertMock).toHaveBeenCalledTimes(1);
    expect(insert.values).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: baseData.eventId,
        linkId,
        workspaceId,
        clickedAt: new Date(baseData.clickedAt),
        country: "US",
        city: "San Francisco",
        device: "Mobile",
        browser: "Mobile Safari",
        os: "iOS",
        referrer: "www.google.com",
        isBot: false,
      }),
    );

    expect(insert.onConflictDoNothing).toHaveBeenCalledWith({
      target: clickEvents.eventId,
    });

    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(update.set).toHaveBeenCalledTimes(1);
    expect(update.set.mock.calls[0]?.[0]).toHaveProperty("clicksCount");
    expect(update.where).toHaveBeenCalledTimes(1);
  });

  it("does not increment the link counter for a duplicate event ID", async () => {
    setupInsert([[]]);
    const update = setupUpdate();

    const result = await recordLinkClick(baseData);

    expect(result).toEqual({ recorded: false, clickEventId: null });
    expect(updateMock).not.toHaveBeenCalled();
    expect(update.set).not.toHaveBeenCalled();
  });

  it("counts the same event ID only once across repeated deliveries", async () => {
    setupInsert([[{ id: "first-insert" }], []]);
    setupUpdate();

    const first = await recordLinkClick(baseData);
    const duplicate = await recordLinkClick(baseData);

    expect(first).toEqual({
      recorded: true,
      clickEventId: "first-insert",
    });
    expect(duplicate).toEqual({ recorded: false, clickEventId: null });
    expect(updateMock).toHaveBeenCalledTimes(1);
  });

  it("flags bot traffic and collapses self-referrals", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://relayroute.com");
    const insert = setupInsert([[{ id: "bot-event-id" }]]);
    setupUpdate();

    await recordLinkClick({
      ...baseData,
      eventId: "evt_bot",
      userAgent: GOOGLEBOT_UA,
      referer: "https://relayroute.com/analytics",
      country: "",
      city: "",
    });

    expect(insert.values).toHaveBeenCalledWith(
      expect.objectContaining({
        device: "Bot",
        isBot: true,
        referrer: "Direct",
        country: "Unknown",
        city: "Unknown",
      }),
    );
  });
});
