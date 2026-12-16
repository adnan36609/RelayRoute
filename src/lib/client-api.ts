import type { ApiErrorPayload, ApiIssue } from "@/lib/dashboard-types";

export class ClientApiError extends Error {
  readonly status: number;
  readonly issues: ApiIssue[];

  constructor(message: string, status: number, issues: ApiIssue[] = []) {
    super(message);
    this.name = "ClientApiError";
    this.status = status;
    this.issues = issues;
  }
}

/**
 * Small typed wrapper around `fetch` for browser components. Parses the
 * service's `{ error, issues }` payload and throws a descriptive error.
 */
export async function apiRequest<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
  });
  const payload = (await response.json().catch(() => null)) as
    | (T & ApiErrorPayload)
    | null;

  if (!response.ok) {
    throw new ClientApiError(
      payload?.error ?? `Request failed with status ${response.status}.`,
      response.status,
      payload?.issues ?? [],
    );
  }

  return payload as T;
}

export function jsonBody(value: unknown): Pick<RequestInit, "body" | "headers"> {
  return {
    body: JSON.stringify(value),
    headers: { "Content-Type": "application/json" },
  };
}

export function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }

  return fallback;
}
