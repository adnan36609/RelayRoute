import { eq } from "drizzle-orm";

import { db } from "@/db";
import { links } from "@/db/schema";

export interface LinkMetadata {
  id: string;
  workspaceId: string;
  slug: string;
  destinationUrl: string;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  expiresAt: Date | null;
  isActive: boolean;
}

interface LinkCacheEntry {
  value: LinkMetadata;
  expiresAt: number;
}

export const DEFAULT_LINK_CACHE_TTL_MS = 15_000;

const cache = new Map<string, LinkCacheEntry>();

function resolveInitialTtl(): number {
  const configured = Number(process.env.LINK_CACHE_TTL_MS);

  return Number.isFinite(configured) && configured >= 0
    ? configured
    : DEFAULT_LINK_CACHE_TTL_MS;
}

let ttlMs = resolveInitialTtl();

/**
 * Overrides the cache TTL in milliseconds. Intended for tests and operational
 * tuning; values below zero fall back to the default.
 */
export function setLinkCacheTtlMs(value: number): void {
  ttlMs =
    Number.isFinite(value) && value >= 0
      ? value
      : DEFAULT_LINK_CACHE_TTL_MS;
}

export function getLinkCacheTtlMs(): number {
  return ttlMs;
}

export function invalidateSlugCache(slug: string): void {
  cache.delete(slug.trim());
}

export function clearSlugCache(): void {
  cache.clear();
}

/**
 * Returns cached link metadata for a slug, refreshing it from Neon when the
 * cache entry is missing or older than the configured TTL. Inactive and
 * expired links are cached too, allowing the redirect route to distinguish
 * "not found" from "gone".
 */
export async function getLinkBySlug(
  slug: string,
): Promise<LinkMetadata | null> {
  const key = slug.trim();

  if (!key) {
    return null;
  }

  const now = Date.now();
  const cached = cache.get(key);

  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  if (cached) {
    cache.delete(key);
  }

  const [link] = await db
    .select({
      id: links.id,
      workspaceId: links.workspaceId,
      slug: links.slug,
      destinationUrl: links.destinationUrl,
      utmSource: links.utmSource,
      utmMedium: links.utmMedium,
      utmCampaign: links.utmCampaign,
      expiresAt: links.expiresAt,
      isActive: links.isActive,
    })
    .from(links)
    .where(eq(links.slug, key))
    .limit(1);

  if (!link) {
    return null;
  }

  cache.set(key, { value: link, expiresAt: now + ttlMs });

  return link;
}
