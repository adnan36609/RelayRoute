import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";
import { links } from "@/db/schema";
import {
  getBaseUrl,
  isUniqueViolation,
  jsonError,
  readJsonBody,
  routeErrorResponse,
  validationError,
} from "@/lib/api-utils";
import {
  createLinkSchema,
  normalizeHttpDestination,
} from "@/lib/link-validation";
import { generateQrSvg } from "@/lib/qr";
import { enforceRateLimit } from "@/lib/rate-limit-rules";
import { requireWorkspaceRole } from "@/lib/rbac";
import {
  generateUniqueLinkSlug,
  isLinkSlugAvailable,
  normalizeSlug,
} from "@/lib/slug";

interface LinkRouteContext {
  params: Promise<{ workspaceId: string }>;
}

function parseInteger(
  value: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number(value);

  if (!Number.isInteger(parsed)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, parsed));
}

function parseBooleanFilter(value: string | null): boolean | undefined {
  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  return undefined;
}

export async function GET(
  request: Request,
  { params }: LinkRouteContext,
): Promise<NextResponse> {
  const { workspaceId } = await params;

  try {
    const { workspace } = await requireWorkspaceRole(workspaceId, "MEMBER");
    const url = new URL(request.url);
    const page = parseInteger(url.searchParams.get("page"), 1, 1, 100_000);
    const limit = parseInteger(url.searchParams.get("limit"), 20, 1, 100);
    const search = url.searchParams.get("q")?.trim().slice(0, 100) ?? "";
    const active = parseBooleanFilter(url.searchParams.get("isActive"));
    const tag = url.searchParams.get("tag")?.trim().slice(0, 40) ?? "";

    const conditions = [eq(links.workspaceId, workspace.id)];

    if (search) {
      const pattern = `%${search}%`;
      const searchCondition = or(
        ilike(links.slug, pattern),
        ilike(links.title, pattern),
        ilike(links.destinationUrl, pattern),
      );

      if (searchCondition) {
        conditions.push(searchCondition);
      }
    }

    if (active !== undefined) {
      conditions.push(eq(links.isActive, active));
    }

    if (tag) {
      conditions.push(
        sql`${links.tags} @> ${JSON.stringify([tag])}::jsonb`,
      );
    }

    const where = and(...conditions);

    const [countRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(links)
      .where(where);

    const rows = await db
      .select()
      .from(links)
      .where(where)
      .orderBy(desc(links.createdAt))
      .limit(limit)
      .offset((page - 1) * limit);

    const total = Number(countRow?.count ?? 0);

    return NextResponse.json({
      links: rows,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    return routeErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  { params }: LinkRouteContext,
): Promise<NextResponse> {
  const { workspaceId } = await params;

  try {
    const { user, workspace } = await requireWorkspaceRole(
      workspaceId,
      "MEMBER",
    );

    const limited = await enforceRateLimit("linkCreate", [
      workspace.id,
      user.id,
    ]);

    if (limited) {
      return limited;
    }

    const parsedBody = await readJsonBody(request);

    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const parsed = createLinkSchema.safeParse(parsedBody.body);

    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const data = parsed.data;
    const destinationUrl = normalizeHttpDestination(data.destinationUrl);

    if (!destinationUrl) {
      return jsonError("Destination must be a valid http(s) URL.", 400);
    }

    let slug: string;

    if (data.slug) {
      const normalized = normalizeSlug(data.slug);

      if (!normalized) {
        return jsonError("Slug is invalid or reserved.", 400);
      }

      if (!(await isLinkSlugAvailable(normalized))) {
        return jsonError("Link slug is already taken.", 409);
      }

      slug = normalized;
    } else {
      const seed =
        data.title?.trim() ||
        new URL(destinationUrl).hostname.replace(/^www\./, "") ||
        "link";

      slug = await generateUniqueLinkSlug(seed);
    }

    const tags = data.tags
      ? [...new Set(data.tags.map((tag) => tag.trim()).filter(Boolean))]
      : [];

    const [created] = await db
      .insert(links)
      .values({
        workspaceId: workspace.id,
        createdById: user.id,
        slug,
        destinationUrl,
        title: data.title ?? null,
        description: data.description ?? null,
        tags,
        utmSource: data.utmSource ?? null,
        utmMedium: data.utmMedium ?? null,
        utmCampaign: data.utmCampaign ?? null,
        expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
        isActive: data.isActive ?? true,
      })
      .returning();

    const shortUrl = `${getBaseUrl(request)}/${slug}`;
    const qrSvg = generateQrSvg(shortUrl);

    return NextResponse.json(
      { link: created, shortUrl, qrSvg },
      { status: 201 },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      return jsonError("Link slug is already taken.", 409);
    }

    return routeErrorResponse(error);
  }
}
