import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db";
import { workspaceMembers, workspaces } from "@/db/schema";
import {
  isUniqueViolation,
  jsonError,
  readJsonBody,
  routeErrorResponse,
  validationError,
} from "@/lib/api-utils";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit-rules";
import { generateUniqueWorkspaceSlug, normalizeSlug } from "@/lib/slug";

const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z.string().trim().min(2).max(64).optional(),
});

export async function GET(): Promise<NextResponse> {
  const user = await getSessionUser();

  if (!user) {
    return jsonError("Authentication required.", 401);
  }

  try {
    const rows = await db
      .select({
        workspace: workspaces,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(
        workspaces,
        eq(workspaceMembers.workspaceId, workspaces.id),
      )
      .where(eq(workspaceMembers.userId, user.id))
      .orderBy(desc(workspaces.createdAt));

    return NextResponse.json({
      workspaces: rows.map(({ workspace, role }) => ({
        ...workspace,
        role,
      })),
    });
  } catch (error) {
    return routeErrorResponse(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const user = await getSessionUser();

  if (!user) {
    return jsonError("Authentication required.", 401);
  }

  const limited = await enforceRateLimit("workspaceCreate", [user.id]);

  if (limited) {
    return limited;
  }

  const parsedBody = await readJsonBody(request);

  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const parsed = createWorkspaceSchema.safeParse(parsedBody.body);

  if (!parsed.success) {
    return validationError(parsed.error);
  }

  const { name } = parsed.data;
  let slug: string;

  if (parsed.data.slug) {
    const normalized = normalizeSlug(parsed.data.slug);

    if (!normalized) {
      return jsonError("Workspace slug is invalid or reserved.", 400);
    }

    const [existing] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.slug, normalized))
      .limit(1);

    if (existing) {
      return jsonError("Workspace slug is already taken.", 409);
    }

    slug = normalized;
  } else {
    slug = await generateUniqueWorkspaceSlug(name);
  }

  try {
    const [workspace] = await db
      .insert(workspaces)
      .values({ name, slug })
      .returning();

    try {
      await db.insert(workspaceMembers).values({
        workspaceId: workspace.id,
        userId: user.id,
        role: "OWNER",
      });
    } catch (membershipError) {
      await db
        .delete(workspaces)
        .where(eq(workspaces.id, workspace.id))
        .catch((cleanupError: unknown) => {
          console.error("Failed to roll back workspace creation", cleanupError);
        });

      throw membershipError;
    }

    return NextResponse.json(
      { workspace, role: "OWNER" },
      { status: 201 },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      return jsonError("Workspace slug is already taken.", 409);
    }

    return routeErrorResponse(error);
  }
}
