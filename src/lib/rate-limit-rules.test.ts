import { beforeEach, describe, expect, it } from "vitest";

import { clearRateLimits } from "@/lib/rate-limit";
import {
  buildRateLimitKey,
  enforceRateLimit,
  RATE_LIMIT_RULES,
} from "@/lib/rate-limit-rules";

const WORKSPACE_A = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const WORKSPACE_B = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  clearRateLimits();
});

describe("RATE_LIMIT_RULES", () => {
  it("defines positive limits and windows for every protected route", () => {
    for (const rule of Object.values(RATE_LIMIT_RULES)) {
      expect(rule.limit).toBeGreaterThan(0);
      expect(rule.windowMs).toBeGreaterThan(0);
    }
  });

  it("gives the AI endpoint a tighter budget than link creation", () => {
    expect(RATE_LIMIT_RULES.analyticsCopilot.limit).toBeLessThan(
      RATE_LIMIT_RULES.linkCreate.limit,
    );
  });

  it("guards public redirects with a generous per-IP budget", () => {
    expect(RATE_LIMIT_RULES.redirectByIp).toEqual({
      limit: 1_000,
      windowMs: 60_000,
    });
  });
});

describe("buildRateLimitKey", () => {
  it("scopes the bucket by rule, workspace, and user", () => {
    expect(
      buildRateLimitKey("linkCreate", [WORKSPACE_A, USER_A]),
    ).toBe(`relayroute:rate-limit:linkCreate:${WORKSPACE_A}:${USER_A}`);
  });

  it("keeps tenants and users in separate buckets", () => {
    const first = buildRateLimitKey("linkCreate", [WORKSPACE_A, USER_A]);
    const otherUser = buildRateLimitKey("linkCreate", [WORKSPACE_A, USER_B]);
    const otherWorkspace = buildRateLimitKey("linkCreate", [
      WORKSPACE_B,
      USER_A,
    ]);
    const otherRule = buildRateLimitKey("apiKeyCreate", [
      WORKSPACE_A,
      USER_A,
    ]);

    expect(new Set([first, otherUser, otherWorkspace, otherRule]).size).toBe(
      4,
    );
  });

  it("trims identifiers and collapses missing scope to anonymous", () => {
    expect(buildRateLimitKey("workspaceCreate", ["  user-1  "])).toBe(
      "relayroute:rate-limit:workspaceCreate:user-1",
    );
    expect(buildRateLimitKey("workspaceCreate", [null, "  "])).toBe(
      "relayroute:rate-limit:workspaceCreate:anonymous",
    );
  });
});

describe("enforceRateLimit", () => {
  it("allows the configured number of requests, then returns a 429 response", async () => {
    const rule = "analyticsCopilot";
    const parts = [WORKSPACE_A, USER_A];
    const { limit } = RATE_LIMIT_RULES[rule];

    for (let index = 0; index < limit; index += 1) {
      expect(await enforceRateLimit(rule, parts)).toBeNull();
    }

    const denied = await enforceRateLimit(rule, parts);

    expect(denied).not.toBeNull();
    expect(denied?.status).toBe(429);
    expect(denied?.headers.get("Retry-After")).toBeTruthy();
    expect(denied?.headers.get("Cache-Control")).toBe("no-store");

    const body = (await denied?.json()) as {
      error: string;
      retryAfterSeconds: number;
    };

    expect(body.error).toBe("Too many requests");
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("does not consume another scope's budget", async () => {
    const { limit } = RATE_LIMIT_RULES.workspaceCreate;

    for (let index = 0; index < limit; index += 1) {
      await enforceRateLimit("workspaceCreate", [USER_A]);
    }

    expect(await enforceRateLimit("workspaceCreate", [USER_A])).not.toBeNull();
    expect(await enforceRateLimit("workspaceCreate", [USER_B])).toBeNull();
  });
});
