import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  redisConstructor: vi.fn(),
  ratelimitConstructor: vi.fn(),
  fixedWindow: vi.fn((limit: number, window: string) => ({
    limit,
    window,
  })),
  limit: vi.fn(),
}));

vi.mock("@upstash/redis", () => ({
  Redis: class {
    constructor(config: unknown) {
      mocks.redisConstructor(config);
    }
  },
}));

vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    static fixedWindow = mocks.fixedWindow;
    limit = mocks.limit;

    constructor(config: unknown) {
      mocks.ratelimitConstructor(config);
    }
  }

  return { Ratelimit };
});

const NOW = new Date("2026-01-15T10:00:00.000Z").getTime();

async function loadRateLimitModule() {
  vi.resetModules();
  return import("@/lib/rate-limit");
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("distributed rate limiting", () => {
  it("stays on the in-memory fallback when Upstash is not configured", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");

    const { checkRateLimit, getDistributedRateLimiter } =
      await loadRateLimitModule();

    expect(getDistributedRateLimiter(2, 1_000)).toBeNull();

    const first = await checkRateLimit({
      key: "fallback",
      limit: 1,
      windowMs: 60_000,
      nowMs: NOW,
    });
    const second = await checkRateLimit({
      key: "fallback",
      limit: 1,
      windowMs: 60_000,
      nowMs: NOW + 1_000,
    });

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(false);
    expect(mocks.redisConstructor).not.toHaveBeenCalled();
    expect(mocks.ratelimitConstructor).not.toHaveBeenCalled();
  });

  it("caches one Ratelimit instance per limit and window", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");

    const { getDistributedRateLimiter } = await loadRateLimitModule();

    const first = getDistributedRateLimiter(5, 1_000);
    const second = getDistributedRateLimiter(5, 1_000);
    const otherWindow = getDistributedRateLimiter(5, 2_000);
    const otherLimit = getDistributedRateLimiter(10, 1_000);

    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(otherWindow).not.toBe(first);
    expect(otherLimit).not.toBe(first);
    expect(mocks.redisConstructor).toHaveBeenCalledTimes(1);
    expect(mocks.ratelimitConstructor).toHaveBeenCalledTimes(3);
    expect(mocks.fixedWindow).toHaveBeenCalledWith(5, "1000 ms");
    expect(mocks.fixedWindow).toHaveBeenCalledWith(5, "2000 ms");
    expect(mocks.fixedWindow).toHaveBeenCalledWith(10, "1000 ms");
  });

  it("maps Upstash results into the existing rate-limit result shape", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");

    const { checkRateLimit } = await loadRateLimitModule();

    mocks.limit.mockResolvedValueOnce({
      success: false,
      limit: 5,
      remaining: 0,
      reset: NOW + 30_000,
      pending: Promise.resolve(),
    });

    const denied = await checkRateLimit({
      key: "ip:203.0.113.7",
      limit: 5,
      windowMs: 60_000,
      nowMs: NOW + 10_000,
    });

    expect(denied).toEqual({
      allowed: false,
      remaining: 0,
      resetAtMs: NOW + 30_000,
      retryAfterSeconds: 20,
    });

    mocks.limit.mockResolvedValueOnce({
      success: true,
      limit: 5,
      remaining: 4,
      reset: NOW + 30_000,
      pending: Promise.resolve(),
    });

    const allowed = await checkRateLimit({
      key: "ip:203.0.113.7",
      limit: 5,
      windowMs: 60_000,
      nowMs: NOW,
    });

    expect(allowed).toEqual({
      allowed: true,
      remaining: 4,
      resetAtMs: NOW + 30_000,
      retryAfterSeconds: 0,
    });
  });

  it("falls back locally and logs when the distributed check fails", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://example.upstash.io");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "token");
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    mocks.limit.mockRejectedValue(new Error("redis unavailable"));

    const { checkRateLimit } = await loadRateLimitModule();

    const first = await checkRateLimit({
      key: "fallback-error",
      limit: 1,
      windowMs: 60_000,
      nowMs: NOW,
    });
    const second = await checkRateLimit({
      key: "fallback-error",
      limit: 1,
      windowMs: 60_000,
      nowMs: NOW + 5_000,
    });

    expect(first).toMatchObject({ allowed: true, remaining: 0 });
    expect(second).toMatchObject({
      allowed: false,
      remaining: 0,
      retryAfterSeconds: 55,
    });
    expect(consoleError).toHaveBeenCalledWith(
      "Distributed rate limit check failed; using local fallback",
      expect.objectContaining({ error: expect.any(Error) }),
    );
  });
});
