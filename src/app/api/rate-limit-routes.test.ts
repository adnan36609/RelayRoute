import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSessionUser: vi.fn(),
  requireWorkspaceRole: vi.fn(),
  insert: vi.fn(),
  select: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getSessionUser: mocks.getSessionUser,
}));

vi.mock("@/lib/rbac", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rbac")>();

  return {
    ...actual,
    requireWorkspaceRole: mocks.requireWorkspaceRole,
  };
});

vi.mock("@/db", () => ({
  db: {
    insert: mocks.insert,
    select: mocks.select,
    update: mocks.update,
    delete: mocks.remove,
  },
}));

import { POST as askCopilot } from "@/app/api/workspaces/[workspaceId]/analytics/copilot/route";
import { POST as createApiKey } from "@/app/api/workspaces/[workspaceId]/api-keys/route";
import { POST as createLink } from "@/app/api/workspaces/[workspaceId]/links/route";
import { POST as createWorkspace } from "@/app/api/workspaces/route";
import { checkRateLimit, clearRateLimits } from "@/lib/rate-limit";
import {
  buildRateLimitKey,
  RATE_LIMIT_RULES,
  type RateLimitRuleName,
} from "@/lib/rate-limit-rules";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const WORKSPACE_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

const user = {
  id: USER_ID,
  name: "Ada Lovelace",
  email: "ada@example.com",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

const workspace = {
  id: WORKSPACE_ID,
  name: "Acme",
  slug: "acme",
  plan: "FREE",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
};

function jsonRequest(path: string, body: unknown): Request {
  return new Request(`https://relayroute.test${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function workspaceParams(): { params: Promise<{ workspaceId: string }> } {
  return { params: Promise.resolve({ workspaceId: WORKSPACE_ID }) };
}

async function exhaust(
  rule: RateLimitRuleName,
  parts: readonly string[],
): Promise<void> {
  const { limit, windowMs } = RATE_LIMIT_RULES[rule];
  const key = buildRateLimitKey(rule, parts);

  for (let index = 0; index < limit; index += 1) {
    await checkRateLimit({ key, limit, windowMs });
  }
}

async function expectRateLimited(response: Response): Promise<void> {
  expect(response.status).toBe(429);

  const retryAfter = Number(response.headers.get("Retry-After"));

  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThan(0);
  expect(response.headers.get("Cache-Control")).toBe("no-store");

  const body = (await response.json()) as {
    error: string;
    retryAfterSeconds: number;
  };

  expect(body.error).toBe("Too many requests");
  expect(body.retryAfterSeconds).toBe(retryAfter);
}

beforeEach(() => {
  vi.resetAllMocks();
  clearRateLimits();
  mocks.getSessionUser.mockResolvedValue(user);
  mocks.requireWorkspaceRole.mockResolvedValue({
    user,
    workspace,
    member: { workspaceId: WORKSPACE_ID, userId: USER_ID, role: "MEMBER" },
  });
});

describe("write route rate limiting", () => {
  it("allows workspace creation under the limit", async () => {
    const response = await createWorkspace(
      jsonRequest("/api/workspaces", { name: "x" }),
    );

    expect(response.status).toBe(400);
  });

  it("returns 429 for workspace creation once the user budget is spent", async () => {
    await exhaust("workspaceCreate", [USER_ID]);

    const response = await createWorkspace(
      jsonRequest("/api/workspaces", { name: "Another workspace" }),
    );

    await expectRateLimited(response);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("allows link creation under the limit", async () => {
    const response = await createLink(
      jsonRequest(`/api/workspaces/${WORKSPACE_ID}/links`, {}),
      workspaceParams(),
    );

    expect(response.status).toBe(400);
  });

  it("returns 429 for link creation once the workspace/user budget is spent", async () => {
    await exhaust("linkCreate", [WORKSPACE_ID, USER_ID]);

    const response = await createLink(
      jsonRequest(`/api/workspaces/${WORKSPACE_ID}/links`, {
        destinationUrl: "https://example.com",
      }),
      workspaceParams(),
    );

    await expectRateLimited(response);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("allows API key creation under the limit", async () => {
    const response = await createApiKey(
      jsonRequest(`/api/workspaces/${WORKSPACE_ID}/api-keys`, {}),
      workspaceParams(),
    );

    expect(response.status).toBe(400);
  });

  it("returns 429 for API key creation once the workspace/user budget is spent", async () => {
    await exhaust("apiKeyCreate", [WORKSPACE_ID, USER_ID]);

    const response = await createApiKey(
      jsonRequest(`/api/workspaces/${WORKSPACE_ID}/api-keys`, {
        name: "CI key",
      }),
      workspaceParams(),
    );

    await expectRateLimited(response);
    expect(mocks.insert).not.toHaveBeenCalled();
  });
});

describe("copilot rate limiting", () => {
  it("allows copilot prompts under the limit", async () => {
    const response = await askCopilot(
      jsonRequest(`/api/workspaces/${WORKSPACE_ID}/analytics/copilot`, {}),
      workspaceParams(),
    );

    expect(response.status).toBe(400);
  });

  it("returns 429 for copilot prompts once the workspace/user budget is spent", async () => {
    await exhaust("analyticsCopilot", [WORKSPACE_ID, USER_ID]);

    const response = await askCopilot(
      jsonRequest(`/api/workspaces/${WORKSPACE_ID}/analytics/copilot`, {
        prompt: "mobile clicks in the US for the last 7 days",
      }),
      workspaceParams(),
    );

    await expectRateLimited(response);
    expect(mocks.select).not.toHaveBeenCalled();
  });
});
