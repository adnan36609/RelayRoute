import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { NextResponse } from "next/server";

export interface RateLimitOptions {
  key: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

interface UpstashConfig {
  url: string;
  token: string;
}

const buckets = new Map<string, RateLimitBucket>();
const limiters = new Map<string, Ratelimit>();

let redisClient: Redis | null = null;
let redisConfigKey: string | null = null;

function readUpstashConfig(): UpstashConfig | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

  if (!url || !token) {
    return null;
  }

  return { url, token };
}

function getRedisClient(): Redis | null {
  const config = readUpstashConfig();

  if (!config) {
    if (redisClient || redisConfigKey) {
      redisClient = null;
      redisConfigKey = null;
      limiters.clear();
    }

    return null;
  }

  const configKey = `${config.url}:${config.token}`;

  if (!redisClient || redisConfigKey !== configKey) {
    redisClient = new Redis({ url: config.url, token: config.token });
    redisConfigKey = configKey;
    limiters.clear();
  }

  return redisClient;
}

/**
 * Returns the cached Upstash limiter for a limit/window pair, or `null` when
 * Upstash is not configured. Instances are reused because the Upstash SDK
 * documents creating them outside request handlers to preserve its cache.
 */
export function getDistributedRateLimiter(
  limit: number,
  windowMs: number,
): Ratelimit | null {
  const redis = getRedisClient();

  if (!redis) {
    return null;
  }

  const normalizedLimit = Math.max(0, Math.floor(limit));
  const normalizedWindowMs = Math.max(1, Math.floor(windowMs));
  const cacheKey = `${normalizedLimit}:${normalizedWindowMs}`;
  const cached = limiters.get(cacheKey);

  if (cached) {
    return cached;
  }

  const limiter = new Ratelimit({
    redis,
    limiter: Ratelimit.fixedWindow(
      normalizedLimit,
      `${normalizedWindowMs} ms`,
    ),
    analytics: false,
  });

  limiters.set(cacheKey, limiter);
  return limiter;
}

function checkLocalRateLimit({
  key,
  limit,
  windowMs,
  nowMs,
}: RateLimitOptions): RateLimitResult {
  const now = nowMs ?? Date.now();
  const normalizedWindowMs = Math.max(1, Math.floor(windowMs));
  const normalizedLimit = Math.max(0, Math.floor(limit));

  let bucket = buckets.get(key);

  if (!bucket || now >= bucket.resetAtMs) {
    bucket = { count: 0, resetAtMs: now + normalizedWindowMs };
    buckets.set(key, bucket);
  }

  if (bucket.count >= normalizedLimit) {
    return {
      allowed: false,
      remaining: 0,
      resetAtMs: bucket.resetAtMs,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((bucket.resetAtMs - now) / 1000),
      ),
    };
  }

  bucket.count += 1;

  return {
    allowed: true,
    remaining: Math.max(0, normalizedLimit - bucket.count),
    resetAtMs: bucket.resetAtMs,
    retryAfterSeconds: 0,
  };
}

function toRateLimitResult(
  response: {
    success: boolean;
    remaining: number;
    reset: number;
  },
  nowMs: number,
): RateLimitResult {
  return {
    allowed: response.success,
    remaining: Math.max(0, response.remaining),
    resetAtMs: response.reset,
    retryAfterSeconds: response.success
      ? 0
      : Math.max(1, Math.ceil((response.reset - nowMs) / 1000)),
  };
}

/**
 * Clears one in-memory rate-limit bucket, or every bucket when no key is
 * provided. Useful for tests and focused operational resets; distributed
 * Upstash windows are intentionally not flushed.
 */
export function clearRateLimits(key?: string): void {
  if (key === undefined) {
    buckets.clear();
    return;
  }

  buckets.delete(key);
}

/**
 * Fixed-window rate limiter. Uses Upstash when it is configured and falls
 * back to an in-memory store for local development and tests. A distributed
 * failure also falls back locally rather than failing the request open.
 */
export async function checkRateLimit({
  key,
  limit,
  windowMs,
  nowMs,
}: RateLimitOptions): Promise<RateLimitResult> {
  const now = nowMs ?? Date.now();
  const limiter = getDistributedRateLimiter(limit, windowMs);

  if (!limiter) {
    return checkLocalRateLimit({ key, limit, windowMs, nowMs });
  }

  try {
    const response = await limiter.limit(key);
    return toRateLimitResult(response, now);
  } catch (error) {
    console.error("Distributed rate limit check failed; using local fallback", {
      error,
    });

    return checkLocalRateLimit({ key, limit, windowMs, nowMs });
  }
}

/**
 * Builds the standard 429 response for a denied rate-limit result.
 */
export function rateLimitResponse(result: RateLimitResult): NextResponse {
  return NextResponse.json(
    {
      error: "Too many requests",
      retryAfterSeconds: result.retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(result.retryAfterSeconds),
        "X-RateLimit-Remaining": String(result.remaining),
        "X-RateLimit-Reset": String(Math.ceil(result.resetAtMs / 1_000)),
        "Cache-Control": "no-store",
      },
    },
  );
}
