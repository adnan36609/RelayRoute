import { NextResponse } from "next/server";
import { ZodError } from "zod";

import { ApiKeyAuthError } from "@/lib/api-keys";
import { WorkspaceAccessError } from "@/lib/rbac";

export function jsonError(
  message: string,
  status: number,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json(
    { ...extra, error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export function validationError(error: ZodError): NextResponse {
  return NextResponse.json(
    {
      error: "Validation failed",
      issues: error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    },
    { status: 400, headers: { "Cache-Control": "no-store" } },
  );
}

export function routeErrorResponse(error: unknown): NextResponse {
  if (error instanceof WorkspaceAccessError) {
    return jsonError(error.message, error.status, { code: error.code });
  }

  if (error instanceof ApiKeyAuthError) {
    return jsonError(error.message, error.status, { code: error.code });
  }

  if (error instanceof ZodError) {
    return validationError(error);
  }

  console.error("Unhandled API error", error);

  return jsonError("Internal server error", 500);
}

export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

export type JsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; response: NextResponse };

export async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  try {
    return { ok: true, body: await request.json() };
  } catch {
    return {
      ok: false,
      response: jsonError("Request body must be valid JSON.", 400),
    };
  }
}

export function getBaseUrl(request: Request): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();

  if (configured) {
    return configured.replace(/\/+$/, "");
  }

  const url = new URL(request.url);

  return `${url.protocol}//${url.host}`;
}
