import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";
import { recordPageViewSafe, shouldTrackPageView } from "@/lib/analytics/page-views";

export function proxy(request: NextRequest, event: NextFetchEvent) {
  if (
    shouldTrackPageView({
      method: request.method,
      pathname: request.nextUrl.pathname,
      headers: request.headers,
    })
  ) {
    event.waitUntil(recordPageViewSafe(request.nextUrl.pathname));
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    {
      source:
        "/((?!api(?:/|$)|admin(?:/|$)|_next/static|_next/image|favicon\\.ico|sitemap\\.xml|robots\\.txt|manifest\\.json|sw\\.js).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "next-router-segment-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
        { type: "header", key: "sec-purpose", value: "prefetch" },
      ],
    },
  ],
};
