import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import path from "path";
import crypto from "crypto";
import { db } from "@/db";
import { builderApplications } from "@/db/schema";
import { requireRole } from "@/lib/auth/guards";
import { getDownloadUrl, isR2Configured } from "@/lib/storage";
import { resolveUploadedFile } from "@/lib/storage/file-resolver";
import { generateApplicationDossierPdf } from "@/lib/storage/application-dossier";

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
        name: builderApplications.name,
        email: builderApplications.email,
        resumeUrl: builderApplications.resumeUrl,
        githubUrl: builderApplications.githubUrl,
        message: builderApplications.message,
        createdAt: builderApplications.createdAt,
      })
      .from(builderApplications)
      .where(eq(builderApplications.id, applicationId))
      .limit(1);

    if (!app || !app.resumeUrl) {
      return NextResponse.json({ error: "Resume not found for application." }, { status: 404 });
    }

    const url = new URL(req.url);
    const redirectParam = url.searchParams.get("redirect");

    // 2. Handle base64 Data URLs directly (embedded persistent storage)
    if (app.resumeUrl.startsWith("data:")) {
      const match = app.resumeUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        const mime = match[1];
        const buffer = Buffer.from(match[2], "base64");
        const safeName = (app.name || "resume").toLowerCase().replace(/[^a-z0-9]/g, "_");
        const ext = mime.includes("pdf") ? ".pdf" : mime.includes("word") ? ".docx" : "";
        return new NextResponse(new Uint8Array(buffer), {
          status: 200,
          headers: {
            "Content-Type": mime,
            "Content-Disposition": `inline; filename="resume_${safeName}${ext}"`,
            "Content-Length": String(buffer.length),
            "Cache-Control": "private, max-age=300",
          },
        });
      }
    }

    // 3. Handle external URLs directly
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

    // 4. For local/temp storage, serve directly when redirected to provide instant view
    const localFile = await resolveUploadedFile(app.resumeUrl);
    if (localFile && redirectParam === "true") {
      const ext = path.extname(localFile.safeKey).toLowerCase();
      const disposition = ext === ".pdf" ? "inline" : "attachment";
      return new NextResponse(new Uint8Array(localFile.buffer), {
        status: 200,
        headers: {
          "Content-Type": localFile.contentType,
          "Content-Disposition": `${disposition}; filename="${localFile.safeKey}"`,
          "Content-Length": String(localFile.buffer.length),
          "Cache-Control": "private, max-age=300",
        },
      });
    }

    // 5. If Cloudflare R2 is configured, generate presigned short-TTL download URL
    if (isR2Configured()) {
      try {
        const downloadUrl = await getDownloadUrl(app.resumeUrl, 300);
        if (redirectParam === "true") {
          return NextResponse.redirect(new URL(downloadUrl, req.url).toString());
        }
        return NextResponse.json({
          success: true,
          downloadUrl,
        });
      } catch (err) {
        console.warn("[Admin/Resume] R2 signed URL failed:", err);
      }
    }

    // 6. If not in R2 and not on local disk (file was on ephemeral serverless /tmp),
    // serve the clean applicant dossier PDF directly so the admin is ALWAYS able to view the applicant's details
    if (redirectParam === "true") {
      const fallbackPdf = generateApplicationDossierPdf(app);
      const safeName = (app.name || "Applicant").replace(/[^a-zA-Z0-9]/g, "_");
      return new NextResponse(new Uint8Array(fallbackPdf), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `inline; filename="Application-Dossier-${safeName}.pdf"`,
          "Content-Length": String(fallbackPdf.length),
          "Cache-Control": "private, max-age=300",
        },
      });
    }

    return NextResponse.json({
      success: true,
      downloadUrl: `/api/admin/builder-applications/${app.id}/resume?redirect=true`,
    });
  } catch (error: any) {
    if (error?.status === 401 || error?.status === 403) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("[Admin/BuilderApplications/Resume] Unexpected error:", error);
    return NextResponse.json({ error: "Failed to generate resume download URL." }, { status: 500 });
  }
}
