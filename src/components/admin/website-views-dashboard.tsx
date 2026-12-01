"use client";

import { Fragment, useState } from "react";
import type { WebsiteViewsAnalytics } from "@/lib/analytics/page-views";

const RANGE_OPTIONS = [7, 30, 90, 365] as const;

interface WebsiteViewsDashboardProps {
  initialData: WebsiteViewsAnalytics;
}

export function WebsiteViewsDashboard({ initialData }: WebsiteViewsDashboardProps) {
  const [data, setData] = useState<WebsiteViewsAnalytics>(initialData);
  const [selectedDays, setSelectedDays] = useState<number>(initialData.rangeDays);
  const [pathInput, setPathInput] = useState<string>(initialData.pathFilter ?? "");
  const [activePathFilter, setActivePathFilter] = useState<string>(
    initialData.pathFilter ?? ""
  );
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>({});
  const [showAllDays, setShowAllDays] = useState<boolean>(false);

  async function fetchAnalytics(days: number, pathFilterValue: string) {
    setIsLoading(true);
    setErrorMessage(null);

    try {
      const params = new URLSearchParams();
      params.set("days", String(days));
      const trimmed = pathFilterValue.trim();
      if (trimmed) {
        params.set("path", trimmed);
      }

      const response = await fetch(`/api/admin/website-views?${params.toString()}`, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });

      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          typeof payload === "object" &&
          payload !== null &&
          "error" in payload &&
          typeof (payload as { error: unknown }).error === "string"
            ? (payload as { error: string }).error
            : `Failed to load website views (HTTP ${response.status}).`;
        setErrorMessage(message);
        return;
      }

      if (
        typeof payload === "object" &&
        payload !== null &&
        "dailyTotals" in payload &&
        "perPage" in payload
      ) {
        const nextData = payload as WebsiteViewsAnalytics;
        setData(nextData);
        setSelectedDays(nextData.rangeDays);
        setActivePathFilter(nextData.pathFilter ?? "");
        setPathInput(nextData.pathFilter ?? "");
      } else {
        setErrorMessage("Unexpected response format from website views API.");
      }
    } catch (error: unknown) {
      console.error("[WebsiteViewsDashboard] Fetch error:", error);
      setErrorMessage("Network error while refreshing website views.");
    } finally {
      setIsLoading(false);
    }
  }

  function handleRangeChange(days: number) {
    setSelectedDays(days);
    void fetchAnalytics(days, activePathFilter);
  }

  function handlePathSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void fetchAnalytics(selectedDays, pathInput);
  }

  function handleClearPath() {
    setPathInput("");
    setActivePathFilter("");
    void fetchAnalytics(selectedDays, "");
  }

  function toggleExpandPath(path: string) {
    setExpandedPaths((prev) => ({
      ...prev,
      [path]: !prev[path],
    }));
  }

  const todayViews = data.dailyTotals[data.dailyTotals.length - 1]?.views ?? 0;
  const maxDailyViews = data.dailyTotals.reduce(
    (max, item) => (item.views > max ? item.views : max),
    0
  );
  const nonZeroDays = data.dailyTotals.filter((d) => d.views > 0);
  const visibleDailyRows = showAllDays
    ? [...data.dailyTotals].reverse()
    : [...nonZeroDays].reverse().slice(0, 14);

  return (
    <div className="space-y-6">
      {/* Controls Toolbar */}
      <div className="bg-white rounded-2xl border-2 border-black p-4 sm:p-5 neo-shadow flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-heading font-black uppercase tracking-wider text-black/70 mr-1">
            Window:
          </span>
          {RANGE_OPTIONS.map((days) => (
            <button
              key={days}
              type="button"
              disabled={isLoading}
              onClick={() => handleRangeChange(days)}
              className={`neo-btn px-3.5 py-1.5 text-xs font-heading font-black uppercase tracking-wider rounded-xl transition disabled:opacity-50 ${
                selectedDays === days
                  ? "bg-black text-[#ffe17c] border-2 border-black"
                  : "bg-white text-black hover:bg-black/5 border-2 border-black"
              }`}
            >
              {days}D
            </button>
          ))}
        </div>

        <form
          onSubmit={handlePathSubmit}
          className="flex flex-wrap items-center gap-2"
        >
          <input
            type="text"
            value={pathInput}
            onChange={(event) => setPathInput(event.target.value)}
            placeholder="Filter by path (e.g. / or /projects)"
            aria-label="Filter by page path"
            className="border-2 border-black bg-white rounded-xl px-3 py-1.5 text-xs font-mono font-bold text-black placeholder:text-black/40 w-full sm:w-64 focus:outline-none focus:ring-2 focus:ring-black"
          />
          <button
            type="submit"
            disabled={isLoading}
            className="neo-btn px-3.5 py-1.5 text-xs font-heading font-black uppercase tracking-wider rounded-xl bg-[#ffe17c] hover:bg-black hover:text-[#ffe17c] text-black border-2 border-black disabled:opacity-50"
          >
            Filter
          </button>
          {(activePathFilter || pathInput.trim()) && (
            <button
              type="button"
              disabled={isLoading}
              onClick={handleClearPath}
              className="neo-btn px-3.5 py-1.5 text-xs font-heading font-black uppercase tracking-wider rounded-xl bg-white hover:bg-rose-100 text-black border-2 border-black disabled:opacity-50"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            disabled={isLoading}
            aria-busy={isLoading}
            onClick={() => void fetchAnalytics(selectedDays, activePathFilter)}
            className="neo-btn px-3.5 py-1.5 text-xs font-heading font-black uppercase tracking-wider rounded-xl bg-[#b7c6c2] hover:bg-[#ffe17c] text-black border-2 border-black disabled:opacity-50"
          >
            {isLoading ? "Refreshing..." : "Refresh"}
          </button>
        </form>
      </div>

      {/* Inline Error Banner */}
      {errorMessage && (
        <div
          role="alert"
          className="bg-rose-100 text-rose-950 border-2 border-black neo-shadow-sm rounded-xl p-4 text-xs font-bold"
        >
          {errorMessage}
        </div>
      )}

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#ffe17c] p-5 rounded-2xl border-2 border-black neo-shadow">
          <span className="text-[11px] font-heading font-black uppercase tracking-wider text-black/80 block">
            {data.pathFilter ? "All-Time Views (Filtered)" : "All-Time Total Views"}
          </span>
          <div className="text-3xl font-heading font-black text-black mt-1">
            {data.totalViews.toLocaleString()}
          </div>
          <span className="text-xs font-semibold text-black/70 mt-1 block">
            Cumulative tracked views
          </span>
        </div>

        <div className="bg-white p-5 rounded-2xl border-2 border-black neo-shadow">
          <span className="text-[11px] font-heading font-black uppercase tracking-wider text-black/70 block">
            Views in Selected Range
          </span>
          <div className="text-3xl font-heading font-black text-black mt-1">
            {data.rangeTotalViews.toLocaleString()}
          </div>
          <span className="text-xs font-semibold text-black/60 mt-1 block">
            {data.rangeDays}d UTC window
          </span>
        </div>

        <div className="bg-[#b7c6c2] p-5 rounded-2xl border-2 border-black neo-shadow">
          <span className="text-[11px] font-heading font-black uppercase tracking-wider text-black/80 block">
            Unique Pages Viewed
          </span>
          <div className="text-3xl font-heading font-black text-black mt-1">
            {data.uniquePages.toLocaleString()}
          </div>
          <span className="text-xs font-semibold text-black/70 mt-1 block">
            Public &amp; portal routes
          </span>
        </div>

        <div className="bg-emerald-100 p-5 rounded-2xl border-2 border-black neo-shadow">
          <span className="text-[11px] font-heading font-black uppercase tracking-wider text-emerald-950 block">
            Today&apos;s Views (UTC)
          </span>
          <div className="text-3xl font-heading font-black text-emerald-950 mt-1">
            {todayViews.toLocaleString()}
          </div>
          <span className="text-xs font-semibold text-emerald-900 mt-1 block">
            {data.endDate}
          </span>
        </div>
      </div>

      {/* Daily Views Over Time */}
      <section className="bg-white rounded-2xl border-2 border-black neo-shadow-lg overflow-hidden">
        <div className="bg-[#fffdf0] border-b-2 border-black p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-lg font-heading font-black text-black uppercase tracking-wide">
              Daily Views Over Time
            </h2>
            <p className="text-xs font-semibold text-black/70 mt-0.5">
              UTC daily totals from{" "}
              <span className="font-mono font-bold text-black">{data.startDate}</span>{" "}
              to{" "}
              <span className="font-mono font-bold text-black">{data.endDate}</span>
              {data.pathFilter ? (
                <>
                  {" "}
                  for{" "}
                  <span className="font-mono font-bold text-black bg-[#ffe17c] px-1.5 py-0.5 border border-black rounded">
                    {data.pathFilter}
                  </span>
                </>
              ) : null}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono font-bold bg-[#ffe17c] border-2 border-black px-2.5 py-1 rounded-xl">
              Peak: {maxDailyViews.toLocaleString()} / day
            </span>
          </div>
        </div>

        <div className="p-5 space-y-5">
          {data.rangeTotalViews === 0 ? (
            <div className="border-2 border-dashed border-black/30 rounded-xl p-8 text-center text-xs font-bold text-black/60">
              No views recorded during this {data.rangeDays}-day window.
            </div>
          ) : (
            <div className="overflow-x-auto pb-2">
              <div
                className="flex items-end gap-1.5 h-44 pt-4 px-2 border-b-2 border-black"
                style={{
                  minWidth:
                    data.dailyTotals.length > 35
                      ? `${data.dailyTotals.length * 16}px`
                      : "100%",
                }}
              >
                {data.dailyTotals.map((day) => {
                  const pct =
                    maxDailyViews > 0
                      ? Math.round((day.views / maxDailyViews) * 100)
                      : 0;
                  const heightPct = day.views > 0 ? Math.max(pct, 6) : 2;
                  return (
                    <div
                      key={day.date}
                      title={`${day.date}: ${day.views.toLocaleString()} views`}
                      className="flex-1 min-w-[8px] h-full flex flex-col justify-end items-center group"
                    >
                      <div
                        style={{ height: `${heightPct}%` }}
                        className={`w-full rounded-t transition-colors ${
                          day.views > 0
                            ? "bg-[#ffe17c] group-hover:bg-black border-2 border-black border-b-0"
                            : "bg-black/10"
                        }`}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono font-bold text-black/60 mt-2 px-1">
                <span>{data.startDate}</span>
                <span>{data.endDate}</span>
              </div>
            </div>
          )}

          {/* Compact Daily Totals Breakdown */}
          <div className="border-t-2 border-black/10 pt-4">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-xs font-heading font-black uppercase tracking-wider text-black">
                Daily Breakdown ({showAllDays ? data.dailyTotals.length : visibleDailyRows.length} days shown)
              </h3>
              <button
                type="button"
                onClick={() => setShowAllDays((prev) => !prev)}
                className="neo-btn px-3 py-1 text-[11px] font-heading font-black uppercase tracking-wider rounded-lg bg-white hover:bg-[#ffe17c] text-black border border-black"
              >
                {showAllDays ? "Show Active Days" : `Show All ${data.rangeDays} Days`}
              </button>
            </div>
            {visibleDailyRows.length === 0 ? (
              <p className="text-xs font-medium text-black/60">
                No active days with views in this range yet.
              </p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 max-h-56 overflow-y-auto pr-1">
                {visibleDailyRows.map((day) => (
                  <div
                    key={day.date}
                    className={`border-2 border-black rounded-xl px-2.5 py-2 text-xs ${
                      day.views > 0 ? "bg-[#fffdf0]" : "bg-black/5 opacity-70"
                    }`}
                  >
                    <div className="font-mono font-bold text-[11px] text-black/70">
                      {day.date}
                    </div>
                    <div className="font-heading font-black text-sm text-black mt-0.5">
                      {day.views.toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Per-Page View Counts Over Time */}
      {data.perPage.length === 0 ? (
        <div className="bg-white rounded-2xl border-2 border-black p-12 text-center neo-shadow-lg">
          <div className="w-16 h-16 rounded-2xl bg-[#ffe17c] border-2 border-black text-black flex items-center justify-center text-3xl mx-auto mb-4 neo-shadow-sm">
            📊
          </div>
          <h3 className="text-xl font-heading font-black text-black">
            {data.pathFilter
              ? `No views match path filter "${data.pathFilter}"`
              : "No page views recorded yet"}
          </h3>
          <p className="mt-2 text-sm text-black/70 font-medium max-w-md mx-auto leading-relaxed">
            {data.pathFilter
              ? "Try clearing the path filter or selecting a wider date range."
              : "Visits to public and user-facing portal pages are recorded automatically (excluding /admin and /api routes)."}
          </p>
          {data.pathFilter && (
            <button
              type="button"
              onClick={handleClearPath}
              className="neo-btn mt-5 inline-flex items-center gap-2 px-4 py-2 text-xs font-heading font-black uppercase tracking-wider bg-[#ffe17c] hover:bg-black hover:text-[#ffe17c] text-black border-2 border-black rounded-xl"
            >
              Clear Path Filter
            </button>
          )}
        </div>
      ) : (
        <section className="bg-white rounded-2xl border-2 border-black neo-shadow-lg overflow-hidden">
          <div className="bg-[#fffdf0] border-b-2 border-black p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <h2 className="text-lg font-heading font-black text-black uppercase tracking-wide">
                Per-Page View Counts Over Time
              </h2>
              <p className="text-xs font-semibold text-black/70 mt-0.5">
                Ranked by views within the selected {data.rangeDays}-day window. Expand any route for daily history.
              </p>
            </div>
            <span className="text-xs font-mono font-bold bg-[#b7c6c2] border-2 border-black px-2.5 py-1 rounded-xl">
              {data.perPage.length} {data.perPage.length === 1 ? "route" : "routes"}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y-2 divide-black text-left text-sm">
              <thead className="bg-black text-[#ffe17c] text-xs font-heading font-black uppercase tracking-wider">
                <tr>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">
                    Page Path
                  </th>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">
                    Views ({data.rangeDays}d)
                  </th>
                  <th scope="col" className="px-6 py-4 border-r-2 border-black/20">
                    Share
                  </th>
                  <th scope="col" className="px-6 py-4">
                    Daily Trend &amp; Breakdown
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y-2 divide-black/10 bg-white">
                {data.perPage.map((page) => {
                  const sharePct =
                    data.rangeTotalViews > 0
                      ? Math.round((page.totalViews / data.rangeTotalViews) * 1000) /
                        10
                      : 0;
                  const isExpanded = Boolean(expandedPaths[page.path]);
                  const pageMaxDay = page.daily.reduce(
                    (max, d) => (d.views > max ? d.views : max),
                    0
                  );

                  return (
                    <Fragment key={page.path}>
                      <tr className="hover:bg-[#ffe17c]/10 transition-colors">
                        <td className="px-6 py-4 border-r-2 border-black/10 whitespace-nowrap">
                          <button
                            type="button"
                            disabled={isLoading}
                            onClick={() => {
                              setPathInput(page.path);
                              void fetchAnalytics(selectedDays, page.path);
                            }}
                            title={`Filter by ${page.path}`}
                            className="font-mono text-xs font-bold text-black bg-[#ffe17c]/50 hover:bg-[#ffe17c] border border-black px-2 py-1 rounded transition disabled:opacity-50"
                          >
                            {page.path}
                          </button>
                        </td>

                        <td className="px-6 py-4 border-r-2 border-black/10 whitespace-nowrap font-heading font-black text-base text-black">
                          {page.totalViews.toLocaleString()}
                        </td>

                        <td className="px-6 py-4 border-r-2 border-black/10 whitespace-nowrap min-w-[140px]">
                          <div className="flex items-center gap-2">
                            <div className="w-20 h-3 bg-black/10 border border-black rounded overflow-hidden">
                              <div
                                className="h-full bg-[#ffe17c]"
                                style={{ width: `${Math.min(sharePct, 100)}%` }}
                              />
                            </div>
                            <span className="font-mono text-xs font-bold text-black">
                              {sharePct.toFixed(1)}%
                            </span>
                          </div>
                        </td>

                        <td className="px-6 py-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-end gap-1 h-7">
                              {page.daily.slice(-14).map((d) => {
                                const h =
                                  pageMaxDay > 0
                                    ? Math.max(
                                        Math.round((d.views / pageMaxDay) * 100),
                                        20
                                      )
                                    : 20;
                                return (
                                  <span
                                    key={d.date}
                                    title={`${d.date}: ${d.views} views`}
                                    style={{ height: `${h}%` }}
                                    className="w-2 bg-black rounded-t-sm inline-block"
                                  />
                                );
                              })}
                            </div>

                            <div className="flex items-center gap-2">
                              <span className="text-xs font-mono font-semibold text-black/70">
                                {page.daily.length}{" "}
                                {page.daily.length === 1 ? "active day" : "active days"}
                              </span>
                              <button
                                type="button"
                                onClick={() => toggleExpandPath(page.path)}
                                className="neo-btn px-2.5 py-1 text-[11px] font-heading font-black uppercase tracking-wider bg-white hover:bg-[#ffe17c] text-black border border-black rounded-lg"
                              >
                                {isExpanded ? "Hide Days" : "Daily History"}
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-[#fffdf0]">
                          <td colSpan={4} className="px-6 py-4">
                            <div className="text-xs font-heading font-black uppercase tracking-wider text-black/70 mb-2">
                              Daily Counts for {page.path}
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
                              {[...page.daily].reverse().map((d) => (
                                <div
                                  key={d.date}
                                  className="bg-white border-2 border-black rounded-xl px-3 py-2 flex items-center justify-between"
                                >
                                  <span className="font-mono text-[11px] font-bold text-black/70">
                                    {d.date}
                                  </span>
                                  <span className="font-heading font-black text-xs text-black">
                                    {d.views.toLocaleString()}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
