import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { pageViewDaily } from "@/db/schema";

const EXCLUDED_METADATA_PATHS = new Set([
  "/favicon.ico",
  "/manifest.json",
  "/sw.js",
  "/robots.txt",
  "/sitemap.xml",
]);

const STATIC_EXTENSION_REGEX = /\.[a-z0-9]{1,16}$/i;
const HIDDEN_SEGMENT_REGEX = /(?:^|\/)\.[^/]+/;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;
const MAX_DECODE_PASSES = 3;

export interface ShouldTrackPageViewInput {
  method: string;
  pathname: string;
  headers?: Pick<Headers, "get"> | null;
}

export interface DailyViewCount {
  date: string;
  views: number;
}

export interface PageViewBreakdown {
  path: string;
  totalViews: number;
  daily: DailyViewCount[];
}

export interface WebsiteViewsAnalytics {
  rangeDays: number;
  pathFilter: string | null;
  startDate: string;
  endDate: string;
  totalViews: number;
  rangeTotalViews: number;
  uniquePages: number;
  dailyTotals: DailyViewCount[];
  perPage: PageViewBreakdown[];
}

export interface GetWebsiteViewsAnalyticsOptions {
  days?: number;
  path?: string;
  now?: Date;
}

interface NormalizedPathResult {
  normalized: string;
  unclamped: string;
  validEncoding: boolean;
}

/**
 * Safely decodes percent-encoding (bounded iterative pass), strips query/hash,
 * resolves "." and ".." dot-segments, normalizes slashes, and returns both
 * unclamped and 255-char clamped paths along with encoding validity.
 */
function normalizeAndValidatePath(rawPath: string): NormalizedPathResult {
  let decoded = rawPath.split(/[?#]/)[0]?.trim() ?? "";
  let validEncoding = true;

  for (let pass = 0; pass < MAX_DECODE_PASSES; pass += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) {
        break;
      }
      decoded = next;
    } catch {
      validEncoding = false;
      break;
    }
  }

  if (validEncoding) {
    try {
      if (decodeURIComponent(decoded) !== decoded) {
        validEncoding = false;
      }
    } catch {
      validEncoding = false;
    }
  }

  const normalizedSlashes = decoded.replace(/\\+/g, "/");
  const withoutQueryOrHash = normalizedSlashes.split(/[?#]/)[0]?.trim() ?? "";
  const collapsed = withoutQueryOrHash.replace(/\/+/g, "/");

  const resolvedSegments: string[] = [];
  for (const segment of collapsed.split("/")) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      resolvedSegments.pop();
      continue;
    }
    resolvedSegments.push(segment);
  }

  const unclamped = `/${resolvedSegments.join("/")}`;
  let normalized = unclamped;
  if (normalized.length > 255) {
    normalized = normalized.slice(0, 255);
    if (normalized.length > 1 && normalized.endsWith("/")) {
      normalized = normalized.slice(0, -1);
    }
  }

  return {
    normalized: normalized || "/",
    unclamped: unclamped || "/",
    validEncoding,
  };
}

/**
 * Normalizes a URL path for consistent analytics aggregation:
 * - Strips query strings and hash fragments
 * - Safely decodes percent-encoded characters and resolves dot-segments
 * - Collapses repeated slashes
 * - Ensures leading slash and strips trailing slash (except root "/")
 * - Clamps to 255 characters to match page_view_daily.path varchar(255)
 */
export function normalizePagePath(rawPath: string): string {
  return normalizeAndValidatePath(rawPath).normalized;
}

/**
 * Determines whether a request represents a trackable public/portal page view.
 * Allows GET requests on public & user-facing portal pages while strictly excluding
 * malformed encodings, /admin, /api, /_next, metadata/static assets, dotfiles, and prefetch requests.
 */
export function shouldTrackPageView({
  method,
  pathname,
  headers,
}: ShouldTrackPageViewInput): boolean {
  if (method.toUpperCase() !== "GET") {
    return false;
  }

  const { unclamped, validEncoding } = normalizeAndValidatePath(pathname);
  if (!validEncoding || CONTROL_CHAR_REGEX.test(unclamped)) {
    return false;
  }

  const lower = unclamped.toLowerCase();

  if (lower === "/admin" || lower.startsWith("/admin/")) {
    return false;
  }
  if (lower === "/api" || lower.startsWith("/api/")) {
    return false;
  }
  if (lower === "/_next" || lower.startsWith("/_next/")) {
    return false;
  }
  if (EXCLUDED_METADATA_PATHS.has(lower)) {
    return false;
  }
  if (HIDDEN_SEGMENT_REGEX.test(lower)) {
    return false;
  }
  if (STATIC_EXTENSION_REGEX.test(unclamped)) {
    return false;
  }

  if (headers) {
    if (headers.get("next-router-prefetch")) {
      return false;
    }
    if (headers.get("next-router-segment-prefetch")) {
      return false;
    }
    if (headers.get("x-middleware-prefetch")) {
      return false;
    }
    if (headers.get("purpose")?.toLowerCase() === "prefetch") {
      return false;
    }
    if (headers.get("sec-purpose")?.toLowerCase().includes("prefetch")) {
      return false;
    }
  }

  return true;
}

/**
 * Formats a Date as a UTC calendar date string (YYYY-MM-DD).
 */
export function formatUtcDate(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Atomically records a single page view for a trackable path on the given UTC date.
 * Returns true if a view was recorded, false if skipped (e.g. build phase or excluded route).
 */
export async function recordPageView(
  pathname: string,
  now: Date = new Date()
): Promise<boolean> {
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return false;
  }

  if (!shouldTrackPageView({ method: "GET", pathname })) {
    return false;
  }

  const normalized = normalizePagePath(pathname);
  const viewDate = formatUtcDate(now);

  await db
    .insert(pageViewDaily)
    .values({
      path: normalized,
      viewDate,
      views: 1,
    })
    .onConflictDoUpdate({
      target: [pageViewDaily.path, pageViewDaily.viewDate],
      set: {
        views: sql`${pageViewDaily.views} + 1`,
        updatedAt: new Date(),
      },
    });

  return true;
}

/**
 * Non-throwing wrapper around recordPageView for request proxy execution.
 */
export async function recordPageViewSafe(
  pathname: string,
  now: Date = new Date()
): Promise<boolean> {
  try {
    return await recordPageView(pathname, now);
  } catch (error: unknown) {
    console.warn("[Analytics/PageViews] Failed to record page view:", error);
    return false;
  }
}

/**
 * Aggregates all-time total views, zero-filled daily time-series, and per-page
 * view counts over time for the admin Website Views dashboard & API.
 */
export async function getWebsiteViewsAnalytics(
  options: GetWebsiteViewsAnalyticsOptions = {}
): Promise<WebsiteViewsAnalytics> {
  const rawDays = typeof options.days === "number" && Number.isFinite(options.days)
    ? Math.trunc(options.days)
    : 30;
  const rangeDays = Math.min(Math.max(rawDays, 1), 365);

  const trimmedPath = options.path?.trim();
  const pathFilter = trimmedPath ? normalizePagePath(trimmedPath) : null;

  const now = options.now ?? new Date();
  const endUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  );
  const startUtc = new Date(endUtc.getTime());
  startUtc.setUTCDate(startUtc.getUTCDate() - (rangeDays - 1));

  const startDate = formatUtcDate(startUtc);
  const endDate = formatUtcDate(endUtc);

  const dateWindow: string[] = [];
  for (let i = 0; i < rangeDays; i += 1) {
    const cursor = new Date(startUtc.getTime());
    cursor.setUTCDate(startUtc.getUTCDate() + i);
    dateWindow.push(formatUtcDate(cursor));
  }

  const totalQuery = db
    .select({
      total: sql<string>`coalesce(sum(${pageViewDaily.views}), 0)`,
    })
    .from(pageViewDaily);

  const [totalRow] = pathFilter
    ? await totalQuery.where(eq(pageViewDaily.path, pathFilter))
    : await totalQuery;

  const totalViews = Number(totalRow?.total ?? 0);

  const rangeConditions = [
    gte(pageViewDaily.viewDate, startDate),
    lte(pageViewDaily.viewDate, endDate),
  ];
  if (pathFilter) {
    rangeConditions.push(eq(pageViewDaily.path, pathFilter));
  }

  const rows = await db
    .select({
      path: pageViewDaily.path,
      viewDate: pageViewDaily.viewDate,
      views: pageViewDaily.views,
    })
    .from(pageViewDaily)
    .where(and(...rangeConditions))
    .orderBy(asc(pageViewDaily.viewDate), asc(pageViewDaily.path));

  const dailyTotalMap = new Map<string, number>();
  for (const date of dateWindow) {
    dailyTotalMap.set(date, 0);
  }

  const perPageMap = new Map<
    string,
    { totalViews: number; daily: DailyViewCount[] }
  >();

  for (const row of rows) {
    dailyTotalMap.set(
      row.viewDate,
      (dailyTotalMap.get(row.viewDate) ?? 0) + row.views
    );

    let entry = perPageMap.get(row.path);
    if (!entry) {
      entry = { totalViews: 0, daily: [] };
      perPageMap.set(row.path, entry);
    }
    entry.totalViews += row.views;
    entry.daily.push({ date: row.viewDate, views: row.views });
  }

  const dailyTotals: DailyViewCount[] = dateWindow.map((date) => ({
    date,
    views: dailyTotalMap.get(date) ?? 0,
  }));

  const rangeTotalViews = dailyTotals.reduce((sum, item) => sum + item.views, 0);

  const perPage: PageViewBreakdown[] = Array.from(perPageMap.entries())
    .map(([path, stats]) => ({
      path,
      totalViews: stats.totalViews,
      daily: stats.daily,
    }))
    .sort((a, b) => b.totalViews - a.totalViews || a.path.localeCompare(b.path));

  return {
    rangeDays,
    pathFilter,
    startDate,
    endDate,
    totalViews,
    rangeTotalViews,
    uniquePages: perPage.length,
    dailyTotals,
    perPage,
  };
}
