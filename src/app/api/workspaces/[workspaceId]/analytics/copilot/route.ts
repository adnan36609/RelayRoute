import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/db";
import { links } from "@/db/schema";
import {
  CopilotPromptSchema,
  interpretAnalyticsQuery,
} from "@/lib/analytics-copilot";
import {
  readJsonBody,
  routeErrorResponse,
  validationError,
} from "@/lib/api-utils";
import { enforceRateLimit } from "@/lib/rate-limit-rules";
import { requireWorkspaceRole } from "@/lib/rbac";

interface CopilotRouteContext {
  params: Promise<{ workspaceId: string }>;
}

export async function POST(
  request: Request,
  { params }: CopilotRouteContext,
): Promise<NextResponse> {
  try {
    const { workspaceId } = await params;
    const { user, workspace } = await requireWorkspaceRole(
      workspaceId,
      "MEMBER",
    );

    const limited = await enforceRateLimit("analyticsCopilot", [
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

    const parsed = CopilotPromptSchema.safeParse(parsedBody.body);

    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const availableLinks = await db
      .select({
        id: links.id,
        slug: links.slug,
        title: links.title,
      })
      .from(links)
      .where(eq(links.workspaceId, workspace.id))
      .orderBy(desc(links.createdAt))
      .limit(200);

    const result = await interpretAnalyticsQuery(
      parsed.data.prompt,
      availableLinks,
    );

    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return routeErrorResponse(error);
  }
}
