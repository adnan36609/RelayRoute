import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

vi.mock("@/db", () => ({
  db: {
    update: vi.fn(),
  },
}));

import { db } from "@/db";
import {
  deactivateExpiredLinks,
  deactivateExpiredLinksJob,
  EXPIRED_LINK_CRON,
} from "@/inngest/functions/deactivate-expired-links";

const updateMock = db.update as unknown as Mock;
const NOW = new Date("2026-06-15T00:00:00.000Z");

interface UpdateSetup {
  set: Mock;
  where: Mock;
  returning: Mock;
}

function setupUpdate(rows: Array<{ id: string }>): UpdateSetup {
  const returning = vi.fn().mockResolvedValue(rows);
  const where = vi.fn().mockReturnValue({ returning });
  const set = vi.fn().mockReturnValue({ where });

  updateMock.mockReturnValue({ set });

  return { set, where, returning };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("deactivateExpiredLinks", () => {
  it("marks active expired links inactive and returns the affected count", async () => {
    const { set, where, returning } = setupUpdate([
      { id: "link-a" },
      { id: "link-b" },
    ]);

    await expect(deactivateExpiredLinks(NOW)).resolves.toBe(2);

    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({ isActive: false, updatedAt: NOW });
    expect(where).toHaveBeenCalledTimes(1);
    expect(returning).toHaveBeenCalledWith({ id: expect.anything() });

    const query = new PgDialect().sqlToQuery(where.mock.calls[0]?.[0]);

    expect(query.sql).toContain('"links"."is_active" =');
    expect(query.sql).toContain('"links"."expires_at" <');
    expect(query.params).toContain(true);
  });

  it("returns zero when no links have expired", async () => {
    setupUpdate([]);

    await expect(deactivateExpiredLinks(NOW)).resolves.toBe(0);
  });
});

describe("deactivateExpiredLinksJob", () => {
  it("registers a daily cron with retries", () => {
    expect(deactivateExpiredLinksJob.opts.id).toBe(
      "deactivate-expired-links",
    );
    expect(deactivateExpiredLinksJob.opts.retries).toBe(3);
    expect(deactivateExpiredLinksJob.opts.triggers).toEqual([
      { cron: EXPIRED_LINK_CRON },
    ]);
  });
});
