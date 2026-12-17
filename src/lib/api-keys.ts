import { createHash, randomBytes } from "node:crypto";

import { eq } from "drizzle-orm";

import { db } from "@/db";
import { apiKeys, type ApiKey } from "@/db/schema";

export const API_KEY_SCOPES = [
  "links:read",
  "links:write",
  "analytics:read",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_PREFIX = "rr_live_";
const API_KEY_PREFIX_LENGTH = API_KEY_PREFIX.length + 8;

export interface GeneratedApiKeyToken {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
}

export interface AuthenticatedApiKey {
  apiKey: ApiKey;
  workspaceId: string;
}

export type ApiKeyAuthStatus = 401 | 403;

export class ApiKeyAuthError extends Error {
  readonly status: ApiKeyAuthStatus;
  readonly code: string;

  constructor(status: ApiKeyAuthStatus, code: string, message?: string) {
    super(message ?? code);
    this.name = "ApiKeyAuthError";
    this.status = status;
    this.code = code;
  }
}

/**
 * SHA-256 hex digest used to store API keys without retaining the raw secret.
 */
export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

/**
 * Creates a high-entropy API key. `keyPrefix` is safe to display and can be
 * used to locate candidate keys; `keyHash` is the only value persisted.
 */
export function generateApiKeyToken(): GeneratedApiKeyToken {
  const rawKey = `${API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;

  return {
    rawKey,
    keyPrefix: rawKey.slice(0, API_KEY_PREFIX_LENGTH),
    keyHash: hashApiKey(rawKey),
  };
}

export function hasApiKeyScope(
  grantedScopes: string[],
  requiredScope: ApiKeyScope,
): boolean {
  return grantedScopes.includes(requiredScope);
}

function extractApiKey(request: Request): string | null {
  const authorization = request.headers.get("authorization");

  if (authorization) {
    const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());

    if (match?.[1]) {
      return match[1].trim() || null;
    }
  }

  return request.headers.get("x-api-key")?.trim() || null;
}

/**
 * Authenticates an `Authorization: Bearer` or `x-api-key` credential, verifies
 * expiry and scope, records `lastUsedAt`, and returns the workspace context.
 */
export async function authenticateApiKey(
  request: Request,
  requiredScope?: ApiKeyScope,
): Promise<AuthenticatedApiKey> {
  const rawKey = extractApiKey(request);

  if (!rawKey) {
    throw new ApiKeyAuthError(
      401,
      "MISSING_API_KEY",
      "An API key is required.",
    );
  }

  const [record] = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, hashApiKey(rawKey)))
    .limit(1);

  if (!record) {
    throw new ApiKeyAuthError(401, "INVALID_API_KEY", "Invalid API key.");
  }

  if (record.expiresAt && record.expiresAt.getTime() <= Date.now()) {
    throw new ApiKeyAuthError(401, "API_KEY_EXPIRED", "This API key expired.");
  }

  if (
    requiredScope &&
    !hasApiKeyScope(record.scopes, requiredScope)
  ) {
    throw new ApiKeyAuthError(
      403,
      "INSUFFICIENT_SCOPE",
      `This API key is missing the ${requiredScope} scope.`,
    );
  }

  const lastUsedAt = new Date();

  await db
    .update(apiKeys)
    .set({ lastUsedAt })
    .where(eq(apiKeys.id, record.id));

  return {
    apiKey: { ...record, lastUsedAt },
    workspaceId: record.workspaceId,
  };
}
