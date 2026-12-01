import Link from "next/link";
import { redirect } from "next/navigation";
import { getOptionalAuth } from "@/lib/auth/guards";
import { can } from "@/lib/authorization";
import { getWebsiteViewsAnalytics } from "@/lib/analytics/page-views";
import { PortalHeader } from "@/components/navigation/portal-header";
import { WebsiteViewsDashboard } from "@/components/admin/website-views-dashboard";

export const dynamic = "force-dynamic";

export default async function AdminWebsiteViewsPage() {
  // 1. Server-Side Authentication Guard
  const auth = await getOptionalAuth();
  if (!auth) {
    redirect("/login");
  }

  // 2. Centralized Authorization: ADMIN Role Verification
  const isAuthorized = can(auth, "ADMIN_VIEW_WEBSITE_VIEWS").allowed;
  if (!isAuthorized) {
    return (
      <main className="min-h-screen bg-[#fffdf0] neo-dots flex items-center justify-center p-4 font-body text-[#171e19]">
        <div className="max-w-md w-full bg-white rounded-2xl border-2 border-black neo-shadow-lg p-8 text-center">
          <div className="w-14 h-14 bg-rose-200 border-2 border-black rounded-xl text-black flex items-center justify-center mx-auto mb-4 font-black text-2xl neo-shadow-sm">
            !
          </div>
          <h1 className="font-heading font-black text-2xl text-black mb-2">
            Access Denied
          </h1>
          <p className="text-sm text-black/70 font-medium mb-6 leading-relaxed">
            Administrator privileges are required to view website views analytics.
          </p>
          <Link
            href="/"
            className="neo-btn inline-block px-5 py-2.5 bg-black text-white text-xs font-heading font-black uppercase tracking-wider rounded-xl"
          >
            Return Home
          </Link>
        </div>
      </main>
    );
  }

  // 3. Initial SSR Analytics Fetch (last 30 UTC days)
  const initialData = await getWebsiteViewsAnalytics({ days: 30 });

  return (
    <div className="min-h-screen bg-[#fffdf0] neo-dots flex flex-col font-body text-[#171e19] selection:bg-black selection:text-white">
      <PortalHeader
        user={auth.user}
        roles={auth.roles}
        currentPortalTitle="Website Views"
      />

      <main className="max-w-screen-2xl mx-auto py-8 px-4 sm:px-6 lg:px-8 flex-1 w-full">
        {/* Navigation Breadcrumb & Header */}
        <div className="mb-8">
          <div className="flex items-center gap-2 text-xs font-heading font-black uppercase tracking-wider text-black/60 mb-3">
            <Link href="/admin" className="hover:text-black hover:underline">
              Admin Dashboard
            </Link>
            <span>/</span>
            <span className="text-black bg-[#ffe17c] px-2 py-0.5 border border-black rounded">
              Website Views
            </span>
          </div>

          <div className="bg-white rounded-2xl border-2 border-black p-6 sm:p-8 neo-shadow flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-2xl sm:text-3xl font-heading font-black text-black tracking-tight">
                  Website Views Analytics
                </h1>
                <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-heading font-black uppercase tracking-wider bg-[#ffe17c] text-black border-2 border-black neo-shadow-sm">
                  {initialData.totalViews.toLocaleString()} Total Views
                </span>
              </div>
              <p className="text-sm text-black/70 font-semibold mt-1 max-w-2xl leading-relaxed">
                Database-backed traffic metrics across public and user-facing portal pages.
                Requests to{" "}
                <span className="font-mono text-xs font-bold text-black bg-[#ffe17c] px-1 py-0.5 border border-black rounded">
                  /admin
                </span>{" "}
                and{" "}
                <span className="font-mono text-xs font-bold text-black bg-[#ffe17c] px-1 py-0.5 border border-black rounded">
                  /api
                </span>{" "}
                routes are automatically excluded.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Link
                href="/admin"
                className="neo-btn inline-flex items-center gap-2 px-4 py-2.5 text-xs font-heading font-black uppercase tracking-wider text-black bg-[#b7c6c2] hover:bg-[#ffe17c] border-2 border-black rounded-xl shrink-0"
              >
                ← Admin Dashboard
              </Link>
            </div>
          </div>
        </div>

        <WebsiteViewsDashboard initialData={initialData} />
      </main>
    </div>
  );
}
