import { eq, lt, or, sql } from "drizzle-orm";
import type { Database } from "@db/client";
import { appRateLimit, rateLimit } from "@db/schema";

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Read-only check against the dedicated D1 fixed-window limiter. Useful when
 * only failed attempts should consume quota, without doing expensive work
 * while a key is already throttled.
 */
export async function checkRateLimit(
  db: Database,
  key: string,
  limit: number,
  windowMs: number
): Promise<RateLimitDecision> {
  const now = Date.now();
  const storedKey = `app:${key}`;
  const [row] = await db
    .select({
      count: appRateLimit.count,
      lastRequest: appRateLimit.lastRequest,
    })
    .from(appRateLimit)
    .where(eq(appRateLimit.key, storedKey))
    .limit(1);
  if (!row || now - row.lastRequest >= windowMs || row.count < limit) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  return {
    allowed: false,
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((row.lastRequest + windowMs - now) / 1_000)
    ),
  };
}

/**
 * Fixed-window limiter stored in a dedicated D1 table (`app_rate_limit`) so
 * counts are shared across Worker isolates and isolated from Better Auth's
 * 60-second `rate_limit` table pruner. The upsert is one atomic statement.
 */
export async function consumeRateLimit(
  db: Database,
  key: string,
  limit: number,
  windowMs: number
): Promise<RateLimitDecision> {
  const now = Date.now();
  const expiresAt = now + windowMs;
  const storedKey = `app:${key}`;
  const rows = await db
    .insert(appRateLimit)
    .values({
      id: crypto.randomUUID(),
      key: storedKey,
      count: 1,
      lastRequest: now,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: appRateLimit.key,
      set: {
        count: sql`case
          when ${now} - app_rate_limit.last_request >= ${windowMs} then 1
          else app_rate_limit.count + 1
        end`,
        lastRequest: sql`case
          when ${now} - app_rate_limit.last_request >= ${windowMs} then ${now}
          else app_rate_limit.last_request
        end`,
        expiresAt: sql`case
          when ${now} - app_rate_limit.last_request >= ${windowMs} then ${expiresAt}
          else app_rate_limit.expires_at
        end`,
      },
    })
    .returning({
      count: appRateLimit.count,
      lastRequest: appRateLimit.lastRequest,
    });
  const row = rows[0];
  if (!row || row.count <= limit) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  return {
    allowed: false,
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((row.lastRequest + windowMs - now) / 1_000)
    ),
  };
}

/** Removes expired rate-limit buckets so D1 tables stay bounded. */
export async function pruneRateLimits(
  db: Database,
  maxAgeMs = 24 * 60 * 60 * 1_000
): Promise<void> {
  const now = Date.now();
  const cutoff = now - maxAgeMs;
  await Promise.all([
    db
      .delete(appRateLimit)
      .where(
        or(
          lt(appRateLimit.expiresAt, now),
          lt(appRateLimit.lastRequest, cutoff)
        )
      ),
    db.delete(rateLimit).where(lt(rateLimit.lastRequest, cutoff)),
  ]);
}
