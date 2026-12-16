import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";
import { links } from "@/db/schema";
import { getBaseUrl, jsonError, routeErrorResponse } from "@/lib/api-utils";
import { generateQrSvg } from "@/lib/qr";
import { requireWorkspaceRole } from "@/lib/rbac";

interface LinkQrRouteContext {
  params: Promise<{ workspaceId: string; linkId: string }>;
}

export async function GET(
  request: Request,
  { params }: LinkQrRouteContext,
): Promise<NextResponse> {
  const { workspaceId, linkId } = await params;

  try {
    const { workspace } = await requireWorkspaceRole(workspaceId, "MEMBER");

    const [link] = await db
      .select({ slug: links.slug })
      .from(links)
      .where(
        and(eq(links.id, linkId), eq(links.workspaceId, workspace.id)),
      )
      .limit(1);

    if (!link) {
      return jsonError("Link not found.", 404);
    }

    const svg = generateQrSvg(`${getBaseUrl(request)}/${link.slug}`);

    return new NextResponse(svg, {
      headers: {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return routeErrorResponse(error);
  }
}
