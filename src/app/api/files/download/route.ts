import { NextResponse } from "next/server";
import path from "path";
import crypto from "crypto";
import { resolveUploadedFile } from "@/lib/storage/file-resolver";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const key = url.searchParams.get("key");
    const sig = url.searchParams.get("sig");
    const expires = url.searchParams.get("expires");

    if (!key) {
      return NextResponse.json({ error: "Missing key parameter." }, { status: 400 });
    }

    const safeKey = path.basename(key);

    // Mandatory HMAC signature & expiration enforcement (prevent unauthorized access to uploaded files)
    if (!sig || !expires) {
      return NextResponse.json(
        { error: "Access denied. A valid cryptographic signature and expiration timestamp are required." },
        { status: 403 }
      );
    }

    const expiresNum = parseInt(expires, 10);
    if (!Number.isFinite(expiresNum) || Date.now() > expiresNum) {
      return NextResponse.json({ error: "Download link has expired." }, { status: 410 });
    }

    const secret = process.env.SESSION_SECRET || "dev-storage-secret";
    const expectedSigWithTime = crypto
      .createHmac("sha256", secret)
      .update(`${key}:${expiresNum}`)
      .digest("hex");

    const expectedSigSafeKeyWithTime = crypto
      .createHmac("sha256", secret)
      .update(`${safeKey}:${expiresNum}`)
      .digest("hex");

    const sigBuf = Buffer.from(sig, "hex");
    const isMatch = (expectedHex: string) => {
      const expBuf = Buffer.from(expectedHex, "hex");
      return (
        sigBuf.length > 0 &&
        sigBuf.length === expBuf.length &&
        crypto.timingSafeEqual(sigBuf, expBuf)
      );
    };

    if (!isMatch(expectedSigWithTime) && !isMatch(expectedSigSafeKeyWithTime)) {
      return NextResponse.json({ error: "Invalid signature." }, { status: 403 });
    }

    let fileBuffer: Buffer | null = null;
    let contentType = "application/octet-stream";

    // 1. Resolve from local/persistent/temp storage locations
    const localFile = await resolveUploadedFile(key);
    if (localFile) {
      fileBuffer = localFile.buffer;
      contentType = localFile.contentType;
    }

    if (!fileBuffer) {
      // Check Cloudflare R2 if configured
      const r2Account = process.env.R2_ACCOUNT_ID;
      const r2Key = process.env.R2_ACCESS_KEY_ID;
      const r2Secret = process.env.R2_SECRET_ACCESS_KEY;
      const r2Bucket = process.env.R2_BUCKET_NAME;

      if (r2Account && r2Key && r2Secret && r2Bucket) {
        try {
          const { S3Client, GetObjectCommand } = await import("@aws-sdk/client-s3");
          const s3 = new S3Client({
            region: "auto",
            endpoint: process.env.R2_ENDPOINT || `https://${r2Account}.r2.cloudflarestorage.com`,
            credentials: { accessKeyId: r2Key, secretAccessKey: r2Secret },
          });

          for (const testKey of [key, `resumes/${safeKey}`, safeKey]) {
            try {
              const res = await s3.send(new GetObjectCommand({ Bucket: r2Bucket, Key: testKey }));
              if (res.Body) {
                const bytes = await res.Body.transformToByteArray();
                fileBuffer = Buffer.from(bytes);
                break;
              }
            } catch {
              // Try next test key
            }
          }
        } catch (r2Err) {
          console.warn("[Files/Download] R2 retrieval attempt failed:", r2Err);
        }
      }
    }

    if (!fileBuffer) {
      return NextResponse.json({ error: "File not found." }, { status: 404 });
    }

    const ext = path.extname(safeKey).toLowerCase();
    if (ext === ".pdf") contentType = "application/pdf";
    else if (ext === ".png") contentType = "image/png";
    else if (ext === ".jpg" || ext === ".jpeg") contentType = "image/jpeg";
    else if (ext === ".webp") contentType = "image/webp";
    else if (ext === ".docx") {
      contentType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    }

    const dispositionParam = url.searchParams.get("disposition")?.toLowerCase();
    const downloadParam = url.searchParams.get("download")?.toLowerCase();
    const wantsAttachment =
      dispositionParam === "attachment" || downloadParam === "true" || downloadParam === "1";
    const disposition = wantsAttachment ? "attachment" : "inline";
    const safeFilename = safeKey.replace(/["\r\n]/g, "_");

    return new NextResponse(new Uint8Array(fileBuffer), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `${disposition}; filename="${safeFilename}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (error) {
    console.error("[Files/Download] Unexpected error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}
