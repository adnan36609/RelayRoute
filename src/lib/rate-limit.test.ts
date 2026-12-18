import { beforeEach, describe, expect, it } from "vitest";

import {
  checkRateLimit,
  clearRateLimits,
  rateLimitResponse,
} from "@/lib/rate-limit";

const BASE_TIME = new Date("2026-01-15T10:00:00.000Z").getTime();

beforeEach(() => {
  clearRateLimits();
});

describe("checkRateLimit", () => {
  it("allows requests up to the limit and reports remaining capacity", async () => {
    const key = "workspace:links:create";

    const first = await checkRateLimit({
      key,
      limit: 3,
      windowMs: 60_000,
      nowMs: BASE_TIME,
    });
    const second = await checkRateLimit({
      key,
      limit: 3,
      windowMs: 60_000,
      nowMs: BASE_TIME + 1_000,
    });
    const third = await checkRateLimit({
      key,
      limit: 3,
      windowMs: 60_000,
      nowMs: BASE_TIME + 2_000,
    });

    expect(first).toMatchObject({ allowed: true, remaining: 2 });
    expect(second).toMatchObject({ allowed: true, remaining: 1 });
    expect(third).toMatchObject({ allowed: true, remaining: 0 });
    expect(first.resetAtMs).toBe(BASE_TIME + 60_000);
  });

  it("denies requests beyond the limit with retry-after details", async () => {
    const key = "workspace:links:create";
    const first = await checkRateLimit({
      key,
      limit: 1,
      windowMs: 30_000,
      nowMs: BASE_TIME,
    });
    const second = await checkRateLimit({
      key,
      limit: 1,
      windowMs: 30_000,
      nowMs: BASE_TIME + 10_000,
    });

    expect(first.allowed).toBe(true);
    expect(second).toEqual({
      allowed: false,
      remaining: 0,
      resetAtMs: BASE_TIME + 30_000,
      retryAfterSeconds: 20,
    });
  });

  it("resets the window once it has elapsed", async () => {
    const key = "workspace:links:create";

    await checkRateLimit({
      key,
      limit: 1,
      windowMs: 10_000,
      nowMs: BASE_TIME,
    });
    const denied = await checkRateLimit({
      key,
      limit: 1,
      windowMs: 10_000,
      nowMs: BASE_TIME + 5_000,
    });
    const afterReset = await checkRateLimit({
      key,
      limit: 1,
      windowMs: 10_000,
      nowMs: BASE_TIME + 10_000,
    });

    expect(denied.allowed).toBe(false);
    expect(afterReset).toMatchObject({
      allowed: true,
      remaining: 0,
      resetAtMs: BASE_TIME + 20_000,
    });
  });

  it("tracks separate buckets per key", async () => {
    const first = await checkRateLimit({
      key: "user:a",
      limit: 1,
      windowMs: 60_000,
      nowMs: BASE_TIME,
    });
    const second = await checkRateLimit({
      key: "user:b",
      limit: 1,
      windowMs: 60_000,
      nowMs: BASE_TIME,
    });

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
  });

  it("never reports a retry-after below one second", async () => {
    await checkRateLimit({
      key: "k",
      limit: 1,
      windowMs: 60_000,
      nowMs: BASE_TIME,
    });
    const denied = await checkRateLimit({
      key: "k",
      limit: 1,
      windowMs: 60_000,
      nowMs: BASE_TIME + 59_999,
    });

    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSeconds).toBe(1);
  });
});

describe("rateLimitResponse", () => {
  it("returns a 429 with Retry-After and rate-limit headers", async () => {
    await checkRateLimit({
      key: "k",
      limit: 1,
      windowMs: 60_000,
      nowMs: BASE_TIME,
    });
    const denied = await checkRateLimit({
      key: "k",
      limit: 1,
      windowMs: 60_000,
      nowMs: BASE_TIME + 15_000,
    });

    const response = rateLimitResponse(denied);

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("45");
    expect(response.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(response.headers.get("X-RateLimit-Reset")).toBe(
      String(Math.ceil((BASE_TIME + 60_000) / 1_000)),
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");

    const body = (await response.json()) as {
      error: string;
      retryAfterSeconds: number;
    };

    expect(body.error).toBe("Too many requests");
    expect(body.retryAfterSeconds).toBe(45);
  });
});
