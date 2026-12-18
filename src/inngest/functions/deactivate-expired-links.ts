import { and, eq, lt } from "drizzle-orm";

import { db } from "@/db";
import { links } from "@/db/schema";
import { inngest } from "@/inngest/client";

export const EXPIRED_LINK_CRON = "0 0 * * *";

/**
 * Marks every active link whose expiry is in the past as inactive. Returns the
 * number of rows changed so the scheduled function reports useful output.
 */
export async function deactivateExpiredLinks(
  now: Date = new Date(),
): Promise<number> {
  const updated = await db
    .update(links)
    .set({ isActive: false, updatedAt: now })
    .where(and(eq(links.isActive, true), lt(links.expiresAt, now)))
    .returning({ id: links.id });

  return updated.length;
}

export const deactivateExpiredLinksJob = inngest.createFunction(
  {
    id: "deactivate-expired-links",
    name: "Deactivate expired links",
    retries: 3,
    triggers: [{ cron: EXPIRED_LINK_CRON }],
  },
  async ({ step }) =>
    step.run("deactivate-expired-links", () => deactivateExpiredLinks()),
);
