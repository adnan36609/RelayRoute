import { NextResponse } from "next/server";

import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";

export interface RateLimitRuleConfig {
  limit: number;
  windowMs: number;
}

/**
 * Fixed-window budgets for state-changing, AI-backed, and public redirect
 * traffic.
 *
 * These limits are intentionally generous for normal use while still
 * protecting the database and Gemini spend from accidental loops or abuse.
 * Writes use the distributed Upstash limiter when configured; otherwise the
 * in-memory fallback keeps local development deterministic.
 */
export const RATE_LIMIT_RULES = {
  workspaceCreate: { limit: 10, windowMs: 60 * 60 * 1_000 },
  linkCreate: { limit: 60, windowMs: 60 * 1_000 },
  apiKeyCreate: { limit: 10, windowMs: 60 * 60 * 1_000 },
  analyticsCopilot: { limit: 20, windowMs: 60 * 1_000 },
  redirectByIp: { limit: 1_000, windowMs: 60 * 1_000 },
} as const satisfies Record<string, RateLimitRuleConfig>;

export type RateLimitRuleName = keyof typeof RATE_LIMIT_RULES;
export type RateLimitScopePart = string | null | undefined;

/**
 * Builds a stable, inspectable bucket key from a rule name and tenant/user
 * identifiers. Empty identifiers collapse to `anonymous` so a missing value
 * can never share a bucket with a real one accidentally.
 */
export function buildRateLimitKey(
  rule: RateLimitRuleName,
  parts: readonly RateLimitScopePart[],
): string {
  const scope = parts
    .map((part) => part?.trim() ?? "")
    .filter((part) => part.length > 0)
    .join(":");

  return `relayroute:rate-limit:${rule}:${scope || "anonymous"}`;
}

/**
 * Consumes one unit for the scoped bucket. Returns a ready-to-return `429`
 * response when the caller is over budget, otherwise `null`.
 */
export async function enforceRateLimit(
  rule: RateLimitRuleName,
  parts: readonly RateLimitScopePart[],
): Promise<NextResponse | null> {
  const { limit, windowMs } = RATE_LIMIT_RULES[rule];
  const result = await checkRateLimit({
    key: buildRateLimitKey(rule, parts),
    limit,
    windowMs,
  });

  return result.allowed ? null : rateLimitResponse(result);
}
