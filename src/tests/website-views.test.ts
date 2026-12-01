import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import crypto from "crypto";
import { NextRequest, type NextFetchEvent } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { pageViewDaily, sessions, userRoles, users } from "@/db/schema";
import { createSession, testRequestContext, validateSession } from "@/lib/auth/session";
import { can } from "@/lib/authorization";
import {
  formatUtcDate,
  getWebsiteViewsAnalytics,
  normalizePagePath,
  recordPageView,
  shouldTrackPageView,
  type WebsiteViewsAnalytics,
} from "@/lib/analytics/page-views";
import { proxy, config as proxyConfig } from "@/proxy";
import { GET as getWebsiteViewsRoute } from "@/app/api/admin/website-views/route";
import { WebsiteViewsDashboard } from "@/components/admin/website-views-dashboard";
import AdminDashboardPage from "@/app/admin/page";
import AdminWebsiteViewsPage from "@/app/admin/website-views/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => "/admin/website-views",
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));

describe("Website Views Tracking & Dedicated Admin Sub-Page", () => {
  const testRunId = `${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const isolatedTestDates = ["2099-01-14", "2099-01-15", "2099-01-16"];
  const createdProbePaths: string[] = [];
  const createdUserIds: string[] = [];

  let adminToken = "";
  let clientToken = "";
  let builderToken = "";

  function makeProbePath(suffix: string): string {
    const p = `/projects/views-probe-${testRunId}-${suffix}`;
    createdProbePaths.push(p);
    return p;
  }

  async function callWebsiteViewsApi(query = "", token?: string): Promise<Response> {
    const req = new Request(
      `http://localhost:3000/api/admin/website-views${query}`,
      { method: "GET" }
    );
    if (token) {
      return testRequestContext.run({ token }, () => getWebsiteViewsRoute(req));
    }
    return getWebsiteViewsRoute(req);
  }

  beforeAll(async () => {
    const [adminUser] = await db
      .insert(users)
      .values({
        name: "Views Test Admin",
        email: `views_admin_${testRunId}@example.com`,
        passwordHash: "hash",
        emailVerified: true,
      })
      .returning();
    createdUserIds.push(adminUser.id);
    await db.insert(userRoles).values({ userId: adminUser.id, role: "ADMIN" });
    adminToken = (await createSession(adminUser.id)).rawToken;

    const [clientUser] = await db
      .insert(users)
      .values({
        name: "Views Test Client",
        email: `views_client_${testRunId}@example.com`,
        passwordHash: "hash",
        emailVerified: true,
      })
      .returning();
    createdUserIds.push(clientUser.id);
    await db.insert(userRoles).values({ userId: clientUser.id, role: "CLIENT" });
    clientToken = (await createSession(clientUser.id)).rawToken;

    const [builderUser] = await db
      .insert(users)
      .values({
        name: "Views Test Builder",
        email: `views_builder_${testRunId}@example.com`,
        passwordHash: "hash",
        emailVerified: true,
      })
      .returning();
    createdUserIds.push(builderUser.id);
    await db.insert(userRoles).values({ userId: builderUser.id, role: "BUILDER" });
    builderToken = (await createSession(builderUser.id)).rawToken;
  });

  afterAll(async () => {
    if (isolatedTestDates.length > 0) {
      await db
        .delete(pageViewDaily)
        .where(inArray(pageViewDaily.viewDate, isolatedTestDates));
    }
    if (createdProbePaths.length > 0) {
      await db
        .delete(pageViewDaily)
        .where(inArray(pageViewDaily.path, createdProbePaths));
    }
    if (createdUserIds.length > 0) {
      await db.delete(sessions).where(inArray(sessions.userId, createdUserIds));
      await db.delete(userRoles).where(inArray(userRoles.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  });

  describe("Path normalization & tracking filter rules", () => {
    it("normalizes query strings, hashes, repeated slashes, percent-encoding, dot-segments, and trailing slashes", () => {
      expect(normalizePagePath("/")).toBe("/");
      expect(normalizePagePath("///")).toBe("/");
      expect(normalizePagePath("/start/")).toBe("/start");
      expect(normalizePagePath("dashboard")).toBe("/dashboard");
      expect(normalizePagePath("/projects/123?tab=files#section")).toBe("/projects/123");
      expect(normalizePagePath("/projects/%61bc")).toBe("/projects/abc");
      expect(normalizePagePath("/dashboard%3Ffoo%3Dbar")).toBe("/dashboard");
      expect(normalizePagePath("/%61dmin/website-views")).toBe("/admin/website-views");
      expect(normalizePagePath("/admin%2fwebsite-views")).toBe("/admin/website-views");
      expect(normalizePagePath("/admin%5cwebsite-views")).toBe("/admin/website-views");
      expect(normalizePagePath("/api%5chealth")).toBe("/api/health");
      expect(normalizePagePath("/..%2fadmin")).toBe("/admin");
      expect(normalizePagePath("/..%5cadmin")).toBe("/admin");
      expect(normalizePagePath("/%2eenv")).toBe("/.env");
      const longPath = `/${"a".repeat(300)}`;
      expect(normalizePagePath(longPath).length).toBe(255);
    });

    it("tracks GET requests for public and user-facing portal pages", () => {
      const trackableRoutes = [
        "/",
        "/start",
        "/login",
        "/register",
        "/contact",
        "/builder/apply",
        "/dashboard",
        "/dashboard%3Ffoo%3Dbar",
        "/admin-guide",
        "/api-docs",
        "/projects",
        "/projects/abc-123",
        "/projects/%61bc",
        "/projects/abc",
        "/builder",
        "/notifications",
      ];

      for (const route of trackableRoutes) {
        expect(
          shouldTrackPageView({ method: "GET", pathname: route }),
          `Expected ${route} to be tracked`
        ).toBe(true);
      }
    });

    it("excludes /admin, /api, /_next, encoded bypasses, malformed encodings, static assets, dotfiles, non-GET, and prefetches", () => {
      const excludedRoutes = [
        "/admin",
        "/admin/website-views",
        "/admin/payments",
        "/ADMIN/disputes",
        "/%61dmin",
        "/%61dmin/website-views",
        "/admin%2fwebsite-views",
        "/admin%5cwebsite-views",
        "/%2561dmin",
        "/%252561dmin",
        "/%25252561dmin",
        "/%25252561dmin/website-views",
        "/%2525252561dmin",
        "/%61dmin%3Ffoo=1",
        "/..%2fadmin",
        "/..%5cadmin",
        "/projects/..%2fadmin",
        "/api",
        "/api/projects",
        "/api/admin/website-views",
        "/API/health",
        "/%61pi/health",
        "/%25252561pi/health",
        "/api%5chealth",
        "/_next",
        "/_next/static/chunks/app.js",
        "/_next/data/build-id/projects.json",
        "/favicon.ico",
        "/manifest.json",
        "/site.webmanifest",
        "/sw.js",
        "/robots.txt",
        "/sitemap.xml",
        "/.env",
        "/%2eenv",
        "/%2525252eenv",
        "/projects/.git/config",
        "/images/payment-qr.svg",
        "/file.png",
        "/%ZZ",
        "/projects/%ZZ",
      ];

      for (const route of excludedRoutes) {
        expect(
          shouldTrackPageView({ method: "GET", pathname: route }),
          `Expected ${route} to be excluded`
        ).toBe(false);
      }

      for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
        expect(shouldTrackPageView({ method, pathname: "/dashboard" })).toBe(false);
      }

      const prefetchHeaderSets = [
        new Headers({ "next-router-prefetch": "1" }),
        new Headers({ "next-router-segment-prefetch": "/_tree" }),
        new Headers({ "x-middleware-prefetch": "1" }),
        new Headers({ purpose: "prefetch" }),
        new Headers({ "sec-purpose": "prefetch;prerender" }),
      ];

      for (const headers of prefetchHeaderSets) {
        expect(
          shouldTrackPageView({ method: "GET", pathname: "/projects", headers })
        ).toBe(false);
      }
    });
  });

  describe("Database recording & analytics aggregation", () => {
    it("records and increments daily page views across dates while rejecting /admin and /api", async () => {
      const jan15 = new Date("2099-01-15T12:00:00.000Z");
      const jan14 = new Date("2099-01-14T12:00:00.000Z");

      expect(await recordPageView("/", jan15)).toBe(true);
      expect(await recordPageView("/", jan15)).toBe(true);
      expect(await recordPageView("/start/", jan15)).toBe(true);
      expect(await recordPageView("/", jan14)).toBe(true);

      expect(await recordPageView("/admin", jan15)).toBe(false);
      expect(await recordPageView("/admin/website-views", jan15)).toBe(false);
      expect(await recordPageView("/api/admin/website-views", jan15)).toBe(false);

      const jan15Rows = await db
        .select()
        .from(pageViewDaily)
        .where(eq(pageViewDaily.viewDate, "2099-01-15"));
      expect(jan15Rows.find((r) => r.path === "/")?.views).toBe(2);
      expect(jan15Rows.find((r) => r.path === "/start")?.views).toBe(1);
      expect(jan15Rows.some((r) => r.path.startsWith("/admin"))).toBe(false);
      expect(jan15Rows.some((r) => r.path.startsWith("/api"))).toBe(false);

      const analytics = await getWebsiteViewsAnalytics({
        days: 7,
        now: new Date("2099-01-15T18:00:00.000Z"),
      });

      expect(analytics.rangeDays).toBe(7);
      expect(analytics.startDate).toBe("2099-01-09");
      expect(analytics.endDate).toBe("2099-01-15");
      expect(analytics.rangeTotalViews).toBe(4);
      expect(analytics.uniquePages).toBe(2);
      expect(analytics.dailyTotals).toHaveLength(7);
      expect(analytics.dailyTotals.find((d) => d.date === "2099-01-14")?.views).toBe(1);
      expect(analytics.dailyTotals.find((d) => d.date === "2099-01-15")?.views).toBe(3);

      expect(analytics.perPage[0]).toEqual({
        path: "/",
        totalViews: 3,
        daily: [
          { date: "2099-01-14", views: 1 },
          { date: "2099-01-15", views: 2 },
        ],
      });
      expect(analytics.perPage[1]).toEqual({
        path: "/start",
        totalViews: 1,
        daily: [{ date: "2099-01-15", views: 1 }],
      });
    });

    it("persists valid encoded/hyphenated routes while rejecting over-encoded and backslash bypasses", async () => {
      const jan16 = new Date("2099-01-16T12:00:00.000Z");

      expect(await recordPageView("/dashboard%3Ffoo%3Dbar", jan16)).toBe(true);
      expect(await recordPageView("/admin-guide", jan16)).toBe(true);
      expect(await recordPageView("/api-docs", jan16)).toBe(true);

      const rejectedBypassPaths = [
        "/%25252561dmin",
        "/%25252561dmin/website-views",
        "/%25252561pi/health",
        "/%2525252eenv",
        "/%2525252561dmin",
        "/admin%5cwebsite-views",
        "/api%5chealth",
        "/..%5cadmin",
      ];

      for (const path of rejectedBypassPaths) {
        expect(
          await recordPageView(path, jan16),
          `Expected recordPageView(${path}) to return false`
        ).toBe(false);
      }

      const jan16Rows = await db
        .select()
        .from(pageViewDaily)
        .where(eq(pageViewDaily.viewDate, "2099-01-16"));

      expect(jan16Rows.map((r) => r.path).sort()).toEqual([
        "/admin-guide",
        "/api-docs",
        "/dashboard",
      ]);
    });
  });

  describe("Next.js 16 proxy integration", () => {
    it("records trackable GET views via event.waitUntil and skips excluded/prefetch/encoded-bypass requests", async () => {
      const probePath = makeProbePath("proxy");
      const encodedProbeNormalized = makeProbePath("encoded-abc");
      const encodedProbeRaw = encodedProbeNormalized.replace(/abc$/, "%61bc");
      const todayUtc = formatUtcDate(new Date());

      expect(proxyConfig.matcher[0]?.missing).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "header",
            key: "next-router-segment-prefetch",
          }),
        ])
      );

      const waitUntilPromises: Promise<unknown>[] = [];
      const mockEvent = {
        waitUntil: (promise: Promise<unknown>) => {
          waitUntilPromises.push(promise);
        },
      } as unknown as NextFetchEvent;

      const req1 = new NextRequest(`http://localhost:3000${probePath}`, {
        method: "GET",
      });
      const res1 = proxy(req1, mockEvent);
      expect(res1.status).toBe(200);
      expect(res1.headers.get("x-middleware-next")).toBe("1");
      expect(waitUntilPromises).toHaveLength(1);

      const req2 = new NextRequest(`http://localhost:3000${probePath}`, {
        method: "GET",
      });
      proxy(req2, mockEvent);
      expect(waitUntilPromises).toHaveLength(2);

      // Valid percent-encoded segment normalizes to canonical path without fragmenting keys
      proxy(
        new NextRequest(`http://localhost:3000${encodedProbeRaw}`, {
          method: "GET",
        }),
        mockEvent
      );
      expect(waitUntilPromises).toHaveLength(3);

      // Excluded requests (including encoded bypasses, over-encoded paths, backslash paths, malformed paths, assets, prefetches) must NOT queue waitUntil
      const excludedProxyUrls = [
        "http://localhost:3000/admin/website-views",
        "http://localhost:3000/api/admin/website-views",
        "http://localhost:3000/%61dmin",
        "http://localhost:3000/%61dmin/website-views",
        "http://localhost:3000/%61pi/health",
        "http://localhost:3000/admin%2fwebsite-views",
        "http://localhost:3000/%2eenv",
        "http://localhost:3000/..%2fadmin",
        "http://localhost:3000/%25252561dmin",
        "http://localhost:3000/%25252561dmin/website-views",
        "http://localhost:3000/%25252561pi/health",
        "http://localhost:3000/%2525252eenv",
        "http://localhost:3000/%2525252561dmin",
        "http://localhost:3000/admin%5cwebsite-views",
        "http://localhost:3000/api%5chealth",
        "http://localhost:3000/..%5cadmin",
        "http://localhost:3000/%ZZ",
        "http://localhost:3000/site.webmanifest",
      ];

      for (const url of excludedProxyUrls) {
        const beforeCount = waitUntilPromises.length;
        proxy(new NextRequest(url, { method: "GET" }), mockEvent);
        expect(
          waitUntilPromises.length,
          `Expected proxy(${url}) not to queue waitUntil`
        ).toBe(beforeCount);
      }

      proxy(
        new NextRequest(`http://localhost:3000${probePath}`, { method: "POST" }),
        mockEvent
      );
      proxy(
        new NextRequest(`http://localhost:3000${probePath}`, {
          method: "GET",
          headers: { purpose: "prefetch" },
        }),
        mockEvent
      );
      proxy(
        new NextRequest(`http://localhost:3000${probePath}`, {
          method: "GET",
          headers: { "next-router-segment-prefetch": "/_tree" },
        }),
        mockEvent
      );

      expect(waitUntilPromises).toHaveLength(3);
      await Promise.all(waitUntilPromises);

      const rows = await db
        .select()
        .from(pageViewDaily)
        .where(eq(pageViewDaily.path, probePath));

      expect(rows).toHaveLength(1);
      expect(rows[0].viewDate).toBe(todayUtc);
      expect(rows[0].views).toBe(2);

      const encodedRows = await db
        .select()
        .from(pageViewDaily)
        .where(eq(pageViewDaily.path, encodedProbeNormalized));
      expect(encodedRows).toHaveLength(1);
      expect(encodedRows[0].views).toBe(1);

      const bypassedRows = await db
        .select()
        .from(pageViewDaily)
        .where(
          inArray(pageViewDaily.path, [
            "/%25252561dmin",
            "/%252561dmin",
            "/%2561dmin",
            "/%61dmin",
            "/admin",
            "/%61dmin/website-views",
            "/admin/website-views",
            "/%61pi/health",
            "/api/health",
            "/admin%2fwebsite-views",
            "/admin\\website-views",
            "/api\\health",
            "/..%5cadmin",
            "/%2eenv",
            "/.env",
            "/%ZZ",
            "/site.webmanifest",
          ])
        );
      expect(bypassedRows).toHaveLength(0);
    });
  });

  describe("Authorization & GET /api/admin/website-views", () => {
    it("enforces ADMIN_VIEW_WEBSITE_VIEWS in authorization matrix", async () => {
      const adminAuth = await validateSession(adminToken);
      const clientAuth = await validateSession(clientToken);
      const builderAuth = await validateSession(builderToken);

      expect(can(null, "ADMIN_VIEW_WEBSITE_VIEWS").allowed).toBe(false);
      expect(can(clientAuth, "ADMIN_VIEW_WEBSITE_VIEWS").allowed).toBe(false);
      expect(can(builderAuth, "ADMIN_VIEW_WEBSITE_VIEWS").allowed).toBe(false);
      expect(can(adminAuth, "ADMIN_VIEW_WEBSITE_VIEWS").allowed).toBe(true);
    });

    it("rejects unauthenticated (401), non-admin (403), and malformed queries (400)", async () => {
      const unauthRes = await callWebsiteViewsApi();
      expect(unauthRes.status).toBe(401);

      const clientRes = await callWebsiteViewsApi("", clientToken);
      expect(clientRes.status).toBe(403);

      const builderRes = await callWebsiteViewsApi("", builderToken);
      expect(builderRes.status).toBe(403);

      const badDaysRes = await callWebsiteViewsApi("?days=abc", adminToken);
      expect(badDaysRes.status).toBe(400);

      const floatDaysRes = await callWebsiteViewsApi("?days=7.5", adminToken);
      expect(floatDaysRes.status).toBe(400);

      const longPathRes = await callWebsiteViewsApi(
        `?path=/${"x".repeat(260)}`,
        adminToken
      );
      expect(longPathRes.status).toBe(400);
    });

    it("returns accurate totals, daily series, and per-page counts for ADMIN", async () => {
      const probePath = makeProbePath("api");
      await recordPageView(probePath, new Date());
      await recordPageView(probePath, new Date());
      await recordPageView(probePath, new Date());

      const filteredRes = await callWebsiteViewsApi(
        `?days=7&path=${encodeURIComponent(probePath)}`,
        adminToken
      );
      expect(filteredRes.status).toBe(200);
      const filteredBody = (await filteredRes.json()) as WebsiteViewsAnalytics & {
        success: boolean;
      };

      expect(filteredBody.success).toBe(true);
      expect(filteredBody.rangeDays).toBe(7);
      expect(filteredBody.pathFilter).toBe(probePath);
      expect(filteredBody.totalViews).toBe(3);
      expect(filteredBody.rangeTotalViews).toBe(3);
      expect(filteredBody.uniquePages).toBe(1);
      expect(filteredBody.dailyTotals).toHaveLength(7);
      expect(filteredBody.perPage).toEqual([
        {
          path: probePath,
          totalViews: 3,
          daily: [{ date: formatUtcDate(new Date()), views: 3 }],
        },
      ]);

      const unfilteredRes = await callWebsiteViewsApi("?days=30", adminToken);
      expect(unfilteredRes.status).toBe(200);
      const unfilteredBody = (await unfilteredRes.json()) as WebsiteViewsAnalytics & {
        success: boolean;
      };

      expect(unfilteredBody.success).toBe(true);
      expect(unfilteredBody.totalViews).toBeGreaterThanOrEqual(3);
      expect(unfilteredBody.perPage.some((p) => p.path === probePath && p.totalViews === 3)).toBe(
        true
      );
    });
  });

  describe("Admin UI rendering & dashboard navigation", () => {
    it("renders WebsiteViewsDashboard with metrics, per-page breakdown, and empty state", () => {
      const sampleData: WebsiteViewsAnalytics = {
        rangeDays: 30,
        pathFilter: null,
        startDate: "2026-11-02",
        endDate: "2026-12-01",
        totalViews: 142,
        rangeTotalViews: 95,
        uniquePages: 2,
        dailyTotals: [
          { date: "2026-11-30", views: 40 },
          { date: "2026-12-01", views: 55 },
        ],
        perPage: [
          {
            path: "/projects",
            totalViews: 60,
            daily: [
              { date: "2026-11-30", views: 25 },
              { date: "2026-12-01", views: 35 },
            ],
          },
          {
            path: "/",
            totalViews: 35,
            daily: [
              { date: "2026-11-30", views: 15 },
              { date: "2026-12-01", views: 20 },
            ],
          },
        ],
      };

      const html = renderToStaticMarkup(
        React.createElement(WebsiteViewsDashboard, { initialData: sampleData })
      );
      expect(html).toContain("All-Time Total Views");
      expect(html).toContain("142");
      expect(html).toContain("Views in Selected Range");
      expect(html).toContain("95");
      expect(html).toContain("Daily Views Over Time");
      expect(html).toContain("Per-Page View Counts Over Time");
      expect(html).toContain("/projects");
      expect(html).toContain("7D");
      expect(html).toContain("30D");
      expect(html).toContain("90D");
      expect(html).toContain("365D");

      const emptyHtml = renderToStaticMarkup(
        React.createElement(WebsiteViewsDashboard, {
          initialData: {
            ...sampleData,
            totalViews: 0,
            rangeTotalViews: 0,
            uniquePages: 0,
            dailyTotals: [{ date: "2026-12-01", views: 0 }],
            perPage: [],
          },
        })
      );
      expect(emptyHtml).toContain("No page views recorded yet");
    });

    it("links /admin/website-views from AdminDashboardPage and enforces access on AdminWebsiteViewsPage", async () => {
      const adminDashboardElement = await testRequestContext.run(
        { token: adminToken },
        () => AdminDashboardPage()
      );
      const adminDashboardHtml = renderToStaticMarkup(adminDashboardElement);
      expect(adminDashboardHtml).toContain('href="/admin/website-views"');
      expect(adminDashboardHtml).toContain("Website Views");

      const adminViewsElement = await testRequestContext.run(
        { token: adminToken },
        () => AdminWebsiteViewsPage()
      );
      const adminViewsHtml = renderToStaticMarkup(adminViewsElement);
      expect(adminViewsHtml).toContain("Website Views Analytics");
      expect(adminViewsHtml).toContain('href="/admin"');

      const clientViewsElement = await testRequestContext.run(
        { token: clientToken },
        () => AdminWebsiteViewsPage()
      );
      const clientViewsHtml = renderToStaticMarkup(clientViewsElement);
      expect(clientViewsHtml).toContain("Access Denied");
    });
  });
});
