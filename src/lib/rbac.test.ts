import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@/lib/auth", () => ({
  getSessionUser: vi.fn(),
}));

vi.mock("@/db", () => ({
  db: {
    select: vi.fn(),
  },
}));

import { db } from "@/db";
import { getSessionUser, type SessionUser } from "@/lib/auth";
import {
  hasRequiredRole,
  requireWorkspaceRole,
  WorkspaceAccessError,
  type WorkspaceRole,
} from "@/lib/rbac";

const getSessionUserMock = vi.mocked(getSessionUser);
const selectMock = db.select as unknown as Mock;

const userId = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const workspaceId = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const membershipId = "9b2f8c1a-2d3e-4f56-8a9b-0c1d2e3f4a5b";
const now = new Date("2026-01-15T10:00:00.000Z");

const user: SessionUser = {
  id: userId,
  name: "Ada Lovelace",
  email: "ada@example.com",
  createdAt: now,
};

const workspace = {
  id: workspaceId,
  name: "Acme",
  slug: "acme",
  plan: "FREE",
  createdAt: now,
};

function member(role: WorkspaceRole) {
  return {
    id: membershipId,
    workspaceId,
    userId,
    role,
    createdAt: now,
  };
}

/**
 * Mocks the fluent Drizzle select chain. Each call to `db.select()` consumes
 * the next row array, mirroring `.select().from().where().limit(1)`.
 */
function mockSelectResults(results: unknown[][]): void {
  let callIndex = 0;

  selectMock.mockImplementation(() => {
    const rows = results[callIndex] ?? [];
    callIndex += 1;

    const limit = vi.fn().mockResolvedValue(rows);
    const where = vi.fn().mockReturnValue({ limit });
    const from = vi.fn().mockReturnValue({ where });

    return { from };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getSessionUserMock.mockResolvedValue(user);
});

describe("hasRequiredRole", () => {
  it.each<[WorkspaceRole, WorkspaceRole, boolean]>([
    ["MEMBER", "MEMBER", true],
    ["ADMIN", "MEMBER", true],
    ["OWNER", "MEMBER", true],
    ["ADMIN", "ADMIN", true],
    ["OWNER", "ADMIN", true],
    ["OWNER", "OWNER", true],
    ["MEMBER", "ADMIN", false],
    ["MEMBER", "OWNER", false],
    ["ADMIN", "OWNER", false],
  ])(
    "actual role %s / minimum role %s -> %s",
    (actualRole, minRole, expected) => {
      expect(hasRequiredRole(actualRole, minRole)).toBe(expected);
    },
  );
});

describe("requireWorkspaceRole", () => {
  it("rejects unauthenticated requests with 401", async () => {
    getSessionUserMock.mockResolvedValue(null);
    mockSelectResults([]);

    await expect(requireWorkspaceRole("acme", "MEMBER")).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });

    expect(selectMock).not.toHaveBeenCalled();
  });

  it("rejects a non-member cross-tenant request with 403", async () => {
    mockSelectResults([[workspace], []]);

    await expect(requireWorkspaceRole("acme", "MEMBER")).rejects.toMatchObject({
      status: 403,
      code: "NOT_A_MEMBER",
    });
  });

  it("rejects a MEMBER calling an ADMIN-only action with 403", async () => {
    mockSelectResults([[workspace], [member("MEMBER")]]);

    await expect(requireWorkspaceRole("acme", "ADMIN")).rejects.toMatchObject({
      status: 403,
      code: "INSUFFICIENT_ROLE",
    });
  });

  it("returns access for an OWNER meeting an ADMIN requirement", async () => {
    const owner = member("OWNER");
    mockSelectResults([[workspace], [owner]]);

    const result = await requireWorkspaceRole("acme", "ADMIN");

    expect(result).toEqual({ user, workspace, member: owner });
  });

  it("returns access for an ADMIN meeting an ADMIN requirement", async () => {
    const admin = member("ADMIN");
    mockSelectResults([[workspace], [admin]]);

    const result = await requireWorkspaceRole("acme", "ADMIN");

    expect(result).toEqual({ user, workspace, member: admin });
  });

  it("resolves a workspace by UUID as well as by slug", async () => {
    const owner = member("OWNER");
    mockSelectResults([[workspace], [owner]]);

    const result = await requireWorkspaceRole(workspaceId, "OWNER");

    expect(result.workspace).toEqual(workspace);
  });

  it("rejects a missing workspace with 404", async () => {
    mockSelectResults([[]]);

    await expect(
      requireWorkspaceRole("does-not-exist", "MEMBER"),
    ).rejects.toMatchObject({
      status: 404,
      code: "WORKSPACE_NOT_FOUND",
    });

    expect(selectMock).toHaveBeenCalledTimes(1);
  });

  it("throws WorkspaceAccessError instances with the expected shape", async () => {
    getSessionUserMock.mockResolvedValue(null);

    await expect(
      requireWorkspaceRole("acme", "MEMBER"),
    ).rejects.toBeInstanceOf(WorkspaceAccessError);
  });
});
