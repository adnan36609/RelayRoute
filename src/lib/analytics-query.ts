import { and, desc, eq, gte, ilike, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import { db } from "@/db";
import { clickEvents, links } from "@/db/schema";

export const ANALYTICS_RANGES = ["7d", "30d", "90d"] as const;
export const ANALYTICS_DEVICES = [
  "Desktop",
  "Mobile",
  "Tablet",
  "Bot",
] as const;
export const ANALYTICS_GROUP_BYS = [
  "day",
  "device",
  "country",
  "referrer",
  "link",
] as const;

export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
export type AnalyticsDevice = (typeof ANALYTICS_DEVICES)[number];
export type AnalyticsGroupBy = (typeof ANALYTICS_GROUP_BYS)[number];

const RANGE_DAYS: Record<AnalyticsRange, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

const DAY_MS = 24 * 60 * 60 * 1_000;

function emptyToUndefined(value: unknown): unknown {
  if (value === null || value === undefined) {
    return undefined;
  }

  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }

  return value;
}

function optionalText(maxLength: number) {
  return z.preprocess(
    emptyToUndefined,
    z.string().trim().max(maxLength).optional(),
  );
}

const includeBotsSchema = z.preprocess((value) => {
  const normalized = emptyToUndefined(value);

  if (typeof normalized === "string") {
    const lower = normalized.toLowerCase();

    if (lower === "true" || lower === "1" || lower === "yes") {
      return true;
    }

    if (lower === "false" || lower === "0" || lower === "no") {
      return false;
    }
  }

  return normalized;
}, z.boolean().default(false));

/**
 * Query-string friendly analytics filters. Empty values are treated as absent
 * so unused filter controls can be submitted without changing the query.
 */
export const AnalyticsFilterSchema = z.object({
  range: z.enum(ANALYTICS_RANGES).default("30d"),
  linkId: z.preprocess(emptyToUndefined, z.uuid().optional()),
  country: optionalText(100),
  device: z.preprocess(
    emptyToUndefined,
    z.enum(ANALYTICS_DEVICES).optional(),
  ),
  browser: optionalText(100),
  referrer: optionalText(200),
  includeBots: includeBotsSchema,
  groupBy: z.enum(ANALYTICS_GROUP_BYS).default("day"),
});

export type AnalyticsFilters = z.infer<typeof AnalyticsFilterSchema>;

export interface SeriesBucket {
  bucket: string;
  clicks: number;
}

export interface LinkBreakdownRow {
  linkId: string;
  slug: string;
  title: string | null;
  clicks: number;
}

export interface LabeledBreakdownRow {
  label: string;
  clicks: number;
}

export interface AnalyticsSummary {
  totalClicks: number;
  botClicks: number;
  uniqueLinks: number;
  uniqueCountries: number;
}

export interface AnalyticsBreakdowns {
  topLinks: LinkBreakdownRow[];
  byDevice: LabeledBreakdownRow[];
  byCountry: LabeledBreakdownRow[];
  byReferrer: LabeledBreakdownRow[];
}

export interface WorkspaceAnalytics {
  filters: AnalyticsFilters;
  summary: AnalyticsSummary;
  /** Series for `filters.groupBy`; daily buckets when groupBy is `"day"`. */
  series: SeriesBucket[];
  /** Always-present daily time series, used for the trend chart. */
  dailySeries: SeriesBucket[];
  breakdowns: AnalyticsBreakdowns;
}

export function parseAnalyticsFilters(rawFilters: unknown): AnalyticsFilters {
  return AnalyticsFilterSchema.parse(rawFilters ?? {});
}

export function getAnalyticsRangeStart(
  range: AnalyticsRange,
  nowMs: number = Date.now(),
): Date {
  return new Date(nowMs - RANGE_DAYS[range] * DAY_MS);
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function requireWhereClause(clause: SQL | undefined): SQL {
  if (!clause) {
    throw new Error("Analytics query requires at least one predicate.");
  }

  return clause;
}

/**
 * Builds a fully parameterized Drizzle predicate. Values are always bound as
 * parameters; LIKE patterns only escape wildcards, never interpolate SQL.
 */
export function buildClickEventsWhereClause(
  workspaceId: string,
  filters: AnalyticsFilters,
  nowMs: number = Date.now(),
): SQL {
  const conditions: Array<SQL | undefined> = [
    eq(clickEvents.workspaceId, workspaceId),
    gte(clickEvents.clickedAt, getAnalyticsRangeStart(filters.range, nowMs)),
  ];

  if (!filters.includeBots) {
    conditions.push(eq(clickEvents.isBot, false));
  }

  if (filters.linkId) {
    conditions.push(eq(clickEvents.linkId, filters.linkId));
  }

  if (filters.country) {
    conditions.push(
      ilike(clickEvents.country, `%${escapeLikePattern(filters.country)}%`),
    );
  }

  if (filters.device) {
    conditions.push(eq(clickEvents.device, filters.device));
  }

  if (filters.browser) {
    conditions.push(
      ilike(clickEvents.browser, `%${escapeLikePattern(filters.browser)}%`),
    );
  }

  if (filters.referrer) {
    conditions.push(
      ilike(clickEvents.referrer, `%${escapeLikePattern(filters.referrer)}%`),
    );
  }

  return requireWhereClause(and(...conditions));
}

function fillDailySeries(
  rows: SeriesBucket[],
  startMs: number,
  nowMs: number,
): SeriesBucket[] {
  const counts = new Map(rows.map((row) => [row.bucket, row.clicks]));
  const start = new Date(startMs);
  const end = new Date(nowMs);

  start.setUTCHours(0, 0, 0, 0);
  end.setUTCHours(0, 0, 0, 0);

  const series: SeriesBucket[] = [];
  const lastMs = end.getTime();

  for (
    let cursor = start.getTime();
    cursor <= lastMs && series.length < 400;
    cursor += DAY_MS
  ) {
    const bucket = new Date(cursor).toISOString().slice(0, 10);

    series.push({ bucket, clicks: counts.get(bucket) ?? 0 });
  }

  return series;
}

function toLabeledSeries(
  rows: LabeledBreakdownRow[],
): SeriesBucket[] {
  return rows.map((row) => ({
    bucket: row.label,
    clicks: row.clicks,
  }));
}

/**
 * Adds the actively filtered link to a top-links row set when it fell outside
 * the top 10. The breakdown remains a top-links list, while the `link`
 * group-by series always contains the selected link.
 */
export function includeSelectedLink(
  rows: LinkBreakdownRow[],
  selected: LinkBreakdownRow | null,
): LinkBreakdownRow[] {
  if (!selected || rows.some((row) => row.linkId === selected.linkId)) {
    return rows;
  }

  return [...rows, selected];
}

/**
 * Runs summary, daily trend, and breakdown queries for a workspace. The
 * predicate always starts with workspace + clickedAt so Postgres can use the
 * `(workspace_id, clicked_at)` and `(workspace_id, link_id, clicked_at)`
 * indexes.
 */
export async function getWorkspaceAnalytics(
  workspaceId: string,
  rawFilters?: unknown,
): Promise<WorkspaceAnalytics> {
  const filters = parseAnalyticsFilters(rawFilters);
  const nowMs = Date.now();
  const rangeStartMs = getAnalyticsRangeStart(filters.range, nowMs).getTime();
  const where = buildClickEventsWhereClause(workspaceId, filters, nowMs);
  const whereIncludingBots = buildClickEventsWhereClause(
    workspaceId,
    { ...filters, includeBots: true },
    nowMs,
  );
  const botWhere = requireWhereClause(
    and(whereIncludingBots, eq(clickEvents.isBot, true)),
  );

  const dayBucket = sql<string>`to_char(date_trunc('day', ${clickEvents.clickedAt} AT TIME ZONE 'UTC'), 'YYYY-MM-DD')`;
  const clickCount = sql<number>`count(*)::int`;

  const [
    summaryRows,
    botRows,
    dailyRows,
    topLinkRows,
    deviceRows,
    countryRows,
    referrerRows,
  ] = await Promise.all([
    db
      .select({
        totalClicks: clickCount,
        uniqueLinks: sql<number>`count(distinct ${clickEvents.linkId})::int`,
        uniqueCountries: sql<number>`count(distinct ${clickEvents.country})::int`,
      })
      .from(clickEvents)
      .where(where),
    db
      .select({ botClicks: clickCount })
      .from(clickEvents)
      .where(botWhere),
    db
      .select({ bucket: dayBucket, clicks: clickCount })
      .from(clickEvents)
      .where(where)
      .groupBy(dayBucket)
      .orderBy(dayBucket),
    db
      .select({
        linkId: clickEvents.linkId,
        slug: links.slug,
        title: links.title,
        clicks: clickCount,
      })
      .from(clickEvents)
      .innerJoin(links, eq(links.id, clickEvents.linkId))
      .where(where)
      .groupBy(clickEvents.linkId, links.slug, links.title)
      .orderBy(desc(clickCount))
      .limit(10),
    db
      .select({ label: clickEvents.device, clicks: clickCount })
      .from(clickEvents)
      .where(where)
      .groupBy(clickEvents.device)
      .orderBy(desc(clickCount))
      .limit(10),
    db
      .select({ label: clickEvents.country, clicks: clickCount })
      .from(clickEvents)
      .where(where)
      .groupBy(clickEvents.country)
      .orderBy(desc(clickCount))
      .limit(10),
    db
      .select({ label: clickEvents.referrer, clicks: clickCount })
      .from(clickEvents)
      .where(where)
      .groupBy(clickEvents.referrer)
      .orderBy(desc(clickCount))
      .limit(10),
  ]);

  const summaryRow = summaryRows[0];
  const summary: AnalyticsSummary = {
    totalClicks: Number(summaryRow?.totalClicks ?? 0),
    botClicks: Number(botRows[0]?.botClicks ?? 0),
    uniqueLinks: Number(summaryRow?.uniqueLinks ?? 0),
    uniqueCountries: Number(summaryRow?.uniqueCountries ?? 0),
  };

  const dailySeries = fillDailySeries(
    dailyRows.map((row) => ({
      bucket: row.bucket,
      clicks: Number(row.clicks),
    })),
    rangeStartMs,
    nowMs,
  );

  const breakdowns: AnalyticsBreakdowns = {
    topLinks: topLinkRows.map((row) => ({
      linkId: row.linkId,
      slug: row.slug,
      title: row.title,
      clicks: Number(row.clicks),
    })),
    byDevice: deviceRows.map((row) => ({
      label: row.label,
      clicks: Number(row.clicks),
    })),
    byCountry: countryRows.map((row) => ({
      label: row.label,
      clicks: Number(row.clicks),
    })),
    byReferrer: referrerRows.map((row) => ({
      label: row.label,
      clicks: Number(row.clicks),
    })),
  };

  let linkRowsForSeries = breakdowns.topLinks;

  if (
    filters.groupBy === "link" &&
    filters.linkId &&
    !linkRowsForSeries.some((row) => row.linkId === filters.linkId)
  ) {
    const [selectedLinkRow] = await db
      .select({
        linkId: clickEvents.linkId,
        slug: links.slug,
        title: links.title,
        clicks: clickCount,
      })
      .from(clickEvents)
      .innerJoin(links, eq(links.id, clickEvents.linkId))
      .where(where)
      .groupBy(clickEvents.linkId, links.slug, links.title)
      .limit(1);

    if (selectedLinkRow) {
      linkRowsForSeries = includeSelectedLink(linkRowsForSeries, {
        linkId: selectedLinkRow.linkId,
        slug: selectedLinkRow.slug,
        title: selectedLinkRow.title,
        clicks: Number(selectedLinkRow.clicks),
      });
    }
  }

  let series: SeriesBucket[];

  switch (filters.groupBy) {
    case "device":
      series = toLabeledSeries(breakdowns.byDevice);
      break;
    case "country":
      series = toLabeledSeries(breakdowns.byCountry);
      break;
    case "referrer":
      series = toLabeledSeries(breakdowns.byReferrer);
      break;
    case "link":
      series = linkRowsForSeries.map((row) => ({
        bucket: row.slug,
        clicks: row.clicks,
      }));
      break;
    case "day":
    default:
      series = dailySeries;
      break;
  }

  return { filters, summary, series, dailySeries, breakdowns };
}
