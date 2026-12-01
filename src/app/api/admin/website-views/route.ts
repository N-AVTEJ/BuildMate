import { NextResponse } from "next/server";
import { AuthError, requireAuth } from "@/lib/auth/guards";
import { authorize } from "@/lib/authorization";
import {
  getWebsiteViewsAnalytics,
  normalizePagePath,
} from "@/lib/analytics/page-views";

export async function GET(req: Request) {
  try {
    const auth = await requireAuth();
    authorize(auth, "ADMIN_VIEW_WEBSITE_VIEWS");

    const url = new URL(req.url);
    const rawDays = url.searchParams.get("days");
    let rangeDays = 30;

    if (rawDays !== null && rawDays !== "") {
      const trimmedDays = rawDays.trim();
      if (!/^-?\d+$/.test(trimmedDays)) {
        return NextResponse.json(
          { error: "Invalid 'days' parameter. Must be an integer." },
          { status: 400 }
        );
      }
      const parsedDays = Number.parseInt(trimmedDays, 10);
      if (!Number.isSafeInteger(parsedDays)) {
        return NextResponse.json(
          { error: "Invalid 'days' parameter. Must be an integer." },
          { status: 400 }
        );
      }
      rangeDays = Math.min(Math.max(parsedDays, 1), 365);
    }

    const rawPath = url.searchParams.get("path");
    let pathFilter: string | undefined;

    if (rawPath !== null && rawPath.trim() !== "") {
      if (rawPath.length > 255 || /[\r\n\0]/.test(rawPath)) {
        return NextResponse.json(
          { error: "Invalid 'path' filter." },
          { status: 400 }
        );
      }
      pathFilter = normalizePagePath(rawPath);
    }

    const analytics = await getWebsiteViewsAnalytics({
      days: rangeDays,
      path: pathFilter,
    });

    return NextResponse.json({
      success: true,
      ...analytics,
    });
  } catch (error: unknown) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("[Admin/WebsiteViews/GET] Unexpected error:", error);
    return NextResponse.json(
      { error: "Failed to fetch website views." },
      { status: 500 }
    );
  }
}
