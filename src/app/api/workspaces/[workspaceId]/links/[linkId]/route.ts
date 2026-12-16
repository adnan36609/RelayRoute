import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";
import { links } from "@/db/schema";
import {
  isUniqueViolation,
  jsonError,
  readJsonBody,
  routeErrorResponse,
  validationError,
} from "@/lib/api-utils";
import { invalidateSlugCache } from "@/lib/link-cache";
import {
  normalizeHttpDestination,
  updateLinkSchema,
} from "@/lib/link-validation";
import { requireWorkspaceRole } from "@/lib/rbac";
import { isLinkSlugAvailable, normalizeSlug } from "@/lib/slug";

interface LinkDetailRouteContext {
  params: Promise<{ workspaceId: string; linkId: string }>;
}

export async function GET(
  _request: Request,
  { params }: LinkDetailRouteContext,
): Promise<NextResponse> {
  const { workspaceId, linkId } = await params;

  try {
    const { workspace } = await requireWorkspaceRole(workspaceId, "MEMBER");

    const [link] = await db
      .select()
      .from(links)
      .where(
        and(eq(links.id, linkId), eq(links.workspaceId, workspace.id)),
      )
      .limit(1);

    if (!link) {
      return jsonError("Link not found.", 404);
    }

    return NextResponse.json({ link });
  } catch (error) {
    return routeErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: LinkDetailRouteContext,
): Promise<NextResponse> {
  const { workspaceId, linkId } = await params;

  try {
    const { workspace } = await requireWorkspaceRole(workspaceId, "MEMBER");

    const [existing] = await db
      .select()
      .from(links)
      .where(
        and(eq(links.id, linkId), eq(links.workspaceId, workspace.id)),
      )
      .limit(1);

    if (!existing) {
      return jsonError("Link not found.", 404);
    }

    const parsedBody = await readJsonBody(request);

    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const parsed = updateLinkSchema.safeParse(parsedBody.body);

    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const data = parsed.data;
    const updates: Partial<typeof links.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (data.destinationUrl !== undefined) {
      const destinationUrl = normalizeHttpDestination(data.destinationUrl);

      if (!destinationUrl) {
        return jsonError("Destination must be a valid http(s) URL.", 400);
      }

      updates.destinationUrl = destinationUrl;
    }

    if (data.title !== undefined) {
      updates.title = data.title ?? null;
    }

    if (data.description !== undefined) {
      updates.description = data.description ?? null;
    }

    if (data.tags !== undefined) {
      updates.tags = [
        ...new Set(data.tags.map((tag) => tag.trim()).filter(Boolean)),
      ];
    }

    if (data.utmSource !== undefined) {
      updates.utmSource = data.utmSource ?? null;
    }

    if (data.utmMedium !== undefined) {
      updates.utmMedium = data.utmMedium ?? null;
    }

    if (data.utmCampaign !== undefined) {
      updates.utmCampaign = data.utmCampaign ?? null;
    }

    if (data.expiresAt !== undefined) {
      updates.expiresAt = data.expiresAt ? new Date(data.expiresAt) : null;
    }

    if (data.isActive !== undefined) {
      updates.isActive = data.isActive;
    }

    let previousSlug: string | null = null;

    if (data.slug !== undefined) {
      const normalized = normalizeSlug(data.slug);

      if (!normalized) {
        return jsonError("Slug is invalid or reserved.", 400);
      }

      if (normalized !== existing.slug) {
        if (!(await isLinkSlugAvailable(normalized))) {
          return jsonError("Link slug is already taken.", 409);
        }

        previousSlug = existing.slug;
        updates.slug = normalized;
      }
    }

    const [updated] = await db
      .update(links)
      .set(updates)
      .where(
        and(eq(links.id, linkId), eq(links.workspaceId, workspace.id)),
      )
      .returning();

    if (!updated) {
      return jsonError("Link not found.", 404);
    }

    if (previousSlug) {
      invalidateSlugCache(previousSlug);
    }

    if (updated.slug !== existing.slug) {
      invalidateSlugCache(updated.slug);
    }

    return NextResponse.json({ link: updated });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return jsonError("Link slug is already taken.", 409);
    }

    return routeErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: LinkDetailRouteContext,
): Promise<NextResponse> {
  const { workspaceId, linkId } = await params;

  try {
    const { workspace } = await requireWorkspaceRole(workspaceId, "MEMBER");

    const [deleted] = await db
      .delete(links)
      .where(
        and(eq(links.id, linkId), eq(links.workspaceId, workspace.id)),
      )
      .returning({ id: links.id, slug: links.slug });

    if (!deleted) {
      return jsonError("Link not found.", 404);
    }

    invalidateSlugCache(deleted.slug);

    return NextResponse.json({ deleted: true, id: deleted.id });
  } catch (error) {
    return routeErrorResponse(error);
  }
}
