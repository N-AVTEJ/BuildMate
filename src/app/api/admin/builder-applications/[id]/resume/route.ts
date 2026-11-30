import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import crypto from "crypto";
import { db } from "@/db";
import { builderApplications } from "@/db/schema";
import { requireRole } from "@/lib/auth/guards";
import { getDownloadUrl } from "@/lib/storage";
import { resolveUploadedFile } from "@/lib/storage/file-resolver";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // 1. Centralized Authorization: ADMIN only
    await requireRole(["ADMIN"]);

    const { id: applicationId } = await params;
    if (!applicationId) {
      return NextResponse.json({ error: "Application ID is required." }, { status: 400 });
    }

    const [app] = await db
      .select({
        id: builderApplications.id,
        resumeUrl: builderApplications.resumeUrl,
        name: builderApplications.name,
      })
      .from(builderApplications)
      .where(eq(builderApplications.id, applicationId))
      .limit(1);

    if (!app || !app.resumeUrl) {
      return NextResponse.json({ error: "Resume not found for application." }, { status: 404 });
    }

    const url = new URL(req.url);
    const redirectParam = url.searchParams.get("redirect");

    // 2. Handle external URLs directly
    const isExternalUrl = app.resumeUrl.startsWith("http://") || app.resumeUrl.startsWith("https://");
    if (isExternalUrl) {
      if (redirectParam === "true") {
        return NextResponse.redirect(app.resumeUrl);
      }
      return NextResponse.json({
        success: true,
        downloadUrl: app.resumeUrl,
      });
    }

    // 3. For local/temp storage, serve directly when redirected to provide instant view
    const localFile = await resolveUploadedFile(app.resumeUrl);
    if (localFile && redirectParam === "true") {
      return new NextResponse(new Uint8Array(localFile.buffer), {
        status: 200,
        headers: {
          "Content-Type": localFile.contentType,
          "Content-Disposition": `inline; filename="${localFile.safeKey}"`,
          "Cache-Control": "private, max-age=300",
        },
      });
    }

    // 4. Generate signed short-TTL download URL (300 seconds / 5 mins)
    let downloadUrl: string;
    try {
      downloadUrl = await getDownloadUrl(app.resumeUrl, 300);
    } catch {
      // Fallback for local / temp storage
      const safeKey = app.resumeUrl.replace(/^\/?api\/files\//, "");
      const expiresTimestamp = Date.now() + 300 * 1000;
      const hmac = crypto
        .createHmac("sha256", process.env.SESSION_SECRET || "dev-storage-secret")
        .update(`${safeKey}:${expiresTimestamp}`)
        .digest("hex");
      downloadUrl = `/api/files/download?key=${encodeURIComponent(safeKey)}&sig=${hmac}&expires=${expiresTimestamp}`;
    }

    if (redirectParam === "true") {
      return NextResponse.redirect(new URL(downloadUrl, req.url).toString());
    }

    return NextResponse.json({
      success: true,
      downloadUrl,
    });
  } catch (error: any) {
    if (error?.status === 401 || error?.status === 403) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("[Admin/BuilderApplications/Resume] Unexpected error:", error);
    return NextResponse.json({ error: "Failed to generate resume download URL." }, { status: 500 });
  }
}
