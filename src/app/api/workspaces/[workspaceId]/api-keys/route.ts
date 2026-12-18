import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";

import { db } from "@/db";
import { apiKeys } from "@/db/schema";
import {
  jsonError,
  readJsonBody,
  routeErrorResponse,
  validationError,
} from "@/lib/api-utils";
import {
  API_KEY_SCOPES,
  generateApiKeyToken,
  type ApiKeyScope,
} from "@/lib/api-keys";
import { enforceRateLimit } from "@/lib/rate-limit-rules";
import { requireWorkspaceRole } from "@/lib/rbac";

interface ApiKeysRouteContext {
  params: Promise<{ workspaceId: string }>;
}

const createApiKeySchema = z.object({
  name: z.string().trim().min(2).max(100),
  scopes: z
    .array(z.enum(API_KEY_SCOPES))
    .min(1)
    .max(API_KEY_SCOPES.length)
    .refine((scopes) => new Set(scopes).size === scopes.length, {
      message: "Scopes must be unique.",
    })
    .optional(),
  expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
});

export async function GET(
  _request: Request,
  { params }: ApiKeysRouteContext,
): Promise<NextResponse> {
  const { workspaceId } = await params;

  try {
    const { workspace } = await requireWorkspaceRole(workspaceId, "MEMBER");

    const rows = await db
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.workspaceId, workspace.id))
      .orderBy(desc(apiKeys.createdAt));

    return NextResponse.json({ apiKeys: rows });
  } catch (error) {
    return routeErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  { params }: ApiKeysRouteContext,
): Promise<NextResponse> {
  const { workspaceId } = await params;

  try {
    const { user, workspace } = await requireWorkspaceRole(
      workspaceId,
      "ADMIN",
    );

    const limited = await enforceRateLimit("apiKeyCreate", [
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

    const parsed = createApiKeySchema.safeParse(parsedBody.body);

    if (!parsed.success) {
      return validationError(parsed.error);
    }

    const data = parsed.data;
    const scopes: ApiKeyScope[] = data.scopes ?? [...API_KEY_SCOPES];
    const expiresAt = data.expiresAt ? new Date(data.expiresAt) : null;

    if (expiresAt && expiresAt.getTime() <= Date.now()) {
      return jsonError("Expiration must be in the future.", 400);
    }

    const token = generateApiKeyToken();

    const [created] = await db
      .insert(apiKeys)
      .values({
        workspaceId: workspace.id,
        name: data.name,
        keyPrefix: token.keyPrefix,
        keyHash: token.keyHash,
        scopes,
        expiresAt,
      })
      .returning({
        id: apiKeys.id,
        name: apiKeys.name,
        keyPrefix: apiKeys.keyPrefix,
        scopes: apiKeys.scopes,
        lastUsedAt: apiKeys.lastUsedAt,
        expiresAt: apiKeys.expiresAt,
        createdAt: apiKeys.createdAt,
      });

    return NextResponse.json(
      {
        apiKey: created,
        // The raw key is returned exactly once and never stored.
        rawKey: token.rawKey,
      },
      { status: 201 },
    );
  } catch (error) {
    return routeErrorResponse(error);
  }
}
