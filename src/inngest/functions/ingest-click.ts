import { and, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { clickEvents, links } from "@/db/schema";
import {
  inngest,
  linkClickedEvent,
  type LinkClickedEventData,
} from "@/inngest/client";
import {
  normalizeReferrer,
  parseUserAgentAndBot,
} from "@/lib/telemetry";

export interface IngestLinkClickResult {
  recorded: boolean;
  clickEventId: string | null;
}

function getAppHost(): string | undefined {
  return process.env.NEXT_PUBLIC_APP_URL ?? process.env.APP_URL;
}

/**
 * Inserts a click event idempotently. Returns the inserted row ID, or `null`
 * when the event ID was already processed.
 */
export async function insertClickEvent(
  data: LinkClickedEventData,
): Promise<string | null> {
  const userAgent = parseUserAgentAndBot(data.userAgent);
  const referrer = normalizeReferrer(data.referer, getAppHost());

  const inserted = await db
    .insert(clickEvents)
    .values({
      eventId: data.eventId,
      linkId: data.linkId,
      workspaceId: data.workspaceId,
      clickedAt: new Date(data.clickedAt),
      country: data.country || "Unknown",
      city: data.city || "Unknown",
      device: userAgent.device,
      browser: userAgent.browser,
      os: userAgent.os,
      referrer,
      isBot: userAgent.isBot,
    })
    .onConflictDoNothing({ target: clickEvents.eventId })
    .returning({ id: clickEvents.id });

  return inserted[0]?.id ?? null;
}

/**
 * Atomically increments the click counter for a link within its workspace.
 */
export async function incrementLinkClicks(
  linkId: string,
  workspaceId: string,
): Promise<void> {
  await db
    .update(links)
    .set({ clicksCount: sql`${links.clicksCount} + 1` })
    .where(
      and(eq(links.id, linkId), eq(links.workspaceId, workspaceId)),
    );
}

/**
 * Records a click and increments the link counter only when the event ID was
 * newly inserted. Repeated deliveries of the same event never double-count.
 */
export async function recordLinkClick(
  data: LinkClickedEventData,
): Promise<IngestLinkClickResult> {
  const clickEventId = await insertClickEvent(data);

  if (!clickEventId) {
    return { recorded: false, clickEventId: null };
  }

  await incrementLinkClicks(data.linkId, data.workspaceId);

  return { recorded: true, clickEventId };
}

export const ingestLinkClick = inngest.createFunction(
  {
    id: "ingest-link-click",
    name: "Ingest link click",
    retries: 3,
    // Inngest also deduplicates runs by event ID; the database unique index
    // remains the final guard if a run is replayed manually.
    idempotency: "event.data.eventId",
    triggers: [linkClickedEvent],
  },
  async ({ event, step }) => {
    const clickEventId = await step.run("insert-click-event", () =>
      insertClickEvent(event.data),
    );

    if (!clickEventId) {
      return { recorded: false, clickEventId: null };
    }

    // A separate memoized step means a failed increment is retried without
    // re-running the insert step (and therefore without losing the count).
    await step.run("increment-link-clicks", () =>
      incrementLinkClicks(event.data.linkId, event.data.workspaceId),
    );

    return { recorded: true, clickEventId };
  },
);
