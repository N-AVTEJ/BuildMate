import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import path from "path";
import { db } from "@/db";
import { builderApplications } from "@/db/schema";
import { requireRole } from "@/lib/auth/guards";
import { getR2Object, headR2Object, isR2Configured } from "@/lib/storage";
import { resolveUploadedFile } from "@/lib/storage/file-resolver";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function buildSafeApplicantSlug(name: string | null | undefined): string {
  return (
    (name || "applicant")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "applicant"
  );
}

function inferResumeFileMeta(
  applicantName: string | null | undefined,
  keyOrPath: string,
  explicitMime?: string
): { filename: string; contentType: string } {
  const normalizedMime = explicitMime?.trim().toLowerCase() || "";
  const lowerKey = keyOrPath.split("?")[0].toLowerCase();
  const extFromPath = path.posix.extname(lowerKey.replace(/\\/g, "/"));

  let ext = "";
  let contentType = "application/octet-stream";

  if (normalizedMime.includes("pdf") || extFromPath === ".pdf") {
    ext = ".pdf";
    contentType = "application/pdf";
  } else if (
    normalizedMime.includes("wordprocessingml") ||
    normalizedMime.includes("msword") ||
    extFromPath === ".docx"
  ) {
    ext = ".docx";
    contentType = DOCX_MIME;
  } else if (normalizedMime && normalizedMime !== "application/octet-stream") {
    contentType = normalizedMime;
    ext = extFromPath;
  } else if (extFromPath) {
    ext = extFromPath;
  }

  const slug = buildSafeApplicantSlug(applicantName);
  return {
    filename: `resume_${slug}${ext}`,
    contentType,
  };
}

function buildBinaryResumeResponse(
  buffer: Buffer,
  contentType: string,
  disposition: "inline" | "attachment",
  filename: string
): NextResponse {
  const safeFilename = filename.replace(/["\r\n]/g, "_");
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `${disposition}; filename="${safeFilename}"`,
      "Content-Length": String(buffer.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
}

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

    if (!UUID_REGEX.test(applicationId)) {
      return NextResponse.json(
        { error: "Resume not found for application.", unavailable: true },
        { status: 404 }
      );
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

    const rawResumeUrl = app?.resumeUrl?.trim() || "";
    if (!app || !rawResumeUrl) {
      return NextResponse.json(
        { error: "Resume not found for application.", unavailable: true },
        { status: 404 }
      );
    }

    const url = new URL(req.url);
    const redirectParam = url.searchParams.get("redirect")?.toLowerCase() ?? null;
    const downloadParam = url.searchParams.get("download")?.toLowerCase() ?? null;
    const dispositionParam = url.searchParams.get("disposition")?.toLowerCase() ?? null;
    const modeParam = url.searchParams.get("mode")?.toLowerCase() ?? null;

    if (
      dispositionParam !== null &&
      dispositionParam !== "inline" &&
      dispositionParam !== "attachment"
    ) {
      return NextResponse.json(
        { error: "Invalid disposition parameter. Must be 'inline' or 'attachment'." },
        { status: 400 }
      );
    }

    const wantsDownload =
      downloadParam === "true" ||
      downloadParam === "1" ||
      dispositionParam === "attachment" ||
      modeParam === "download";
    const wantsInline = dispositionParam === "inline" || modeParam === "view";
    const isStreamMode = redirectParam === "true" || wantsDownload || wantsInline;
    const disposition: "inline" | "attachment" = wantsDownload ? "attachment" : "inline";

    const baseResumeApiUrl = `/api/admin/builder-applications/${app.id}/resume`;
    const viewUrl = `${baseResumeApiUrl}?redirect=true&disposition=inline`;
    const downloadUrl = `${baseResumeApiUrl}?redirect=true&disposition=attachment`;

    // 2. Handle base64 Data URLs directly (embedded DB fallback storage)
    if (rawResumeUrl.startsWith("data:")) {
      const match = rawResumeUrl.match(/^data:([^;,]+);base64,([\s\S]+)$/);
      if (!match) {
        return NextResponse.json(
          { error: "Stored resume data is invalid or unavailable.", unavailable: true },
          { status: 422 }
        );
      }

      const mime = match[1].trim().toLowerCase();
      const base64Payload = match[2].replace(/\s+/g, "");
      if (!base64Payload || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Payload)) {
        return NextResponse.json(
          { error: "Stored resume data is invalid or unavailable.", unavailable: true },
          { status: 422 }
        );
      }

      const buffer = Buffer.from(base64Payload, "base64");
      if (buffer.length === 0) {
        return NextResponse.json(
          { error: "Stored resume file is empty or unavailable.", unavailable: true },
          { status: 422 }
        );
      }

      const { filename, contentType } = inferResumeFileMeta(app.name, "", mime);

      if (!isStreamMode) {
        return NextResponse.json({
          success: true,
          available: true,
          viewUrl,
          downloadUrl,
          filename,
          contentType,
        });
      }

      return buildBinaryResumeResponse(buffer, contentType, disposition, filename);
    }

    // 3. Handle external http(s):// URLs
    if (rawResumeUrl.startsWith("http://") || rawResumeUrl.startsWith("https://")) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawResumeUrl);
      } catch {
        return NextResponse.json(
          { error: "Resume URL is invalid.", unavailable: true },
          { status: 422 }
        );
      }

      const { filename, contentType } = inferResumeFileMeta(app.name, parsedUrl.pathname);

      if (!isStreamMode) {
        return NextResponse.json({
          success: true,
          available: true,
          viewUrl: parsedUrl.toString(),
          downloadUrl: parsedUrl.toString(),
          filename,
          contentType,
        });
      }

      return NextResponse.redirect(parsedUrl.toString());
    }

    // 4. Local / temp disk storage fallback
    const localFile = await resolveUploadedFile(rawResumeUrl);
    if (localFile) {
      if (localFile.buffer.length === 0) {
        return NextResponse.json(
          { error: "Stored resume file is empty or unavailable.", unavailable: true },
          { status: 422 }
        );
      }

      const { filename, contentType } = inferResumeFileMeta(
        app.name,
        localFile.safeKey,
        localFile.contentType
      );

      if (!isStreamMode) {
        return NextResponse.json({
          success: true,
          available: true,
          viewUrl,
          downloadUrl,
          filename,
          contentType,
        });
      }

      return buildBinaryResumeResponse(localFile.buffer, contentType, disposition, filename);
    }

    // 5. Cloudflare R2 cloud storage when configured
    if (isR2Configured()) {
      try {
        if (!isStreamMode) {
          const r2Meta = await headR2Object(rawResumeUrl);
          if (!r2Meta) {
            return NextResponse.json(
              { error: "Resume file is unavailable or missing from storage.", unavailable: true },
              { status: 404 }
            );
          }

          const { filename, contentType } = inferResumeFileMeta(
            app.name,
            r2Meta.key || rawResumeUrl,
            r2Meta.contentType
          );

          return NextResponse.json({
            success: true,
            available: true,
            viewUrl,
            downloadUrl,
            filename,
            contentType,
          });
        }

        const r2File = await getR2Object(rawResumeUrl);
        if (!r2File) {
          return NextResponse.json(
            { error: "Resume file is unavailable or missing from storage.", unavailable: true },
            { status: 404 }
          );
        }

        if (r2File.buffer.length === 0) {
          return NextResponse.json(
            { error: "Stored resume file is empty or unavailable.", unavailable: true },
            { status: 422 }
          );
        }

        const { filename, contentType } = inferResumeFileMeta(
          app.name,
          r2File.key || rawResumeUrl,
          r2File.contentType
        );

        return buildBinaryResumeResponse(r2File.buffer, contentType, disposition, filename);
      } catch (storageErr) {
        console.error("[Admin/BuilderApplications/Resume] R2 storage error:", storageErr);
        return NextResponse.json(
          { error: "Resume storage service is temporarily unavailable.", unavailable: true },
          { status: 503 }
        );
      }
    }

    // 6. Terminal unavailable response (no fallback dossier PDF)
    return NextResponse.json(
      { error: "Resume file is unavailable or missing from storage.", unavailable: true },
      { status: 404 }
    );
  } catch (error: unknown) {
    const authErr = error as { status?: number; message?: string };
    if (authErr?.status === 401 || authErr?.status === 403) {
      return NextResponse.json(
        { error: authErr.message || "Unauthorized." },
        { status: authErr.status }
      );
    }
    console.error("[Admin/BuilderApplications/Resume] Unexpected error:", error);
    return NextResponse.json({ error: "Failed to retrieve resume." }, { status: 500 });
  }
}
