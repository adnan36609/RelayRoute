import { randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";

import { db } from "@/db";
import { links, workspaces } from "@/db/schema";

export const RESERVED_SLUGS = new Set([
  "api",
  "_next",
  ".well-known",
  "workspaces",
  "dashboard",
  "login",
  "register",
  "logout",
  "settings",
  "analytics",
  "links",
  "link",
  "admin",
  "health",
  "assets",
  "static",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
  "manifest.json",
]);

export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

/**
 * Normalizes user input into a valid link/workspace slug. Returns `null` for
 * empty or reserved values.
 */
export function normalizeSlug(value: string): string | null {
  const slug = slugify(value);

  if (slug.length < 2 || RESERVED_SLUGS.has(slug)) {
    return null;
  }

  return slug;
}

async function workspaceSlugExists(slug: string): Promise<boolean> {
  const [existing] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.slug, slug))
    .limit(1);

  return Boolean(existing);
}

export async function generateUniqueWorkspaceSlug(name: string): Promise<string> {
  const base = slugify(name) || "workspace";

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = `${base}-${randomBytes(3).toString("hex")}`;

    if (!(await workspaceSlugExists(candidate))) {
      return candidate;
    }
  }

  return `${base}-${randomBytes(8).toString("hex")}`;
}

async function linkSlugExists(slug: string): Promise<boolean> {
  const [existing] = await db
    .select({ id: links.id })
    .from(links)
    .where(eq(links.slug, slug))
    .limit(1);

  return Boolean(existing);
}

export async function generateUniqueLinkSlug(seed: string): Promise<string> {
  const base = slugify(seed) || "link";

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = `${base}-${randomBytes(3).toString("hex")}`;

    if (!(await linkSlugExists(candidate))) {
      return candidate;
    }
  }

  return `${base}-${randomBytes(8).toString("hex")}`;
}

export async function isLinkSlugAvailable(slug: string): Promise<boolean> {
  return !(await linkSlugExists(slug));
}
