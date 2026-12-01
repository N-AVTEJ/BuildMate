import path from "path";
import fs from "fs/promises";
import os from "os";

export interface ResolvedFile {
  foundPath: string;
  buffer: Buffer;
  contentType: string;
  safeKey: string;
}

/**
 * Returns candidate directories where files may be stored locally,
 * accounting for varying working directories (root repo vs nested package)
 * and serverless ephemeral temp folders.
 */
export function getStorageCandidateDirs(): string[] {
  const customDir = process.env.STORAGE_UPLOADS_DIR;
  const candidates: string[] = [];

  if (customDir) {
    candidates.push(customDir);
  }

  // Next.js cwd might be root PROJECTS/BuildMate or nested PROJECTS/BuildMate/BuildMate
  const cwd = process.cwd();
  candidates.push(path.join(cwd, "storage", "uploads"));
  candidates.push(path.join(cwd, "BuildMate", "storage", "uploads"));
  candidates.push(path.resolve(cwd, "..", "storage", "uploads"));
  candidates.push(path.resolve(cwd, "..", "BuildMate", "storage", "uploads"));
  candidates.push(path.join(os.tmpdir(), "buildmate-uploads"));

  // De-duplicate while preserving order
  return Array.from(new Set(candidates));
}

/**
 * Searches across all candidate storage locations for a given key or filename.
 * Supports keys with or without prefixes (e.g. "resumes/...", "/api/files/...").
 */
export async function resolveUploadedFile(rawKey: string): Promise<ResolvedFile | null> {
  if (!rawKey || typeof rawKey !== "string" || rawKey.includes("\0")) return null;

  // Clean the key from URL prefixes, query strings, or URI encoding
  let decodedKey: string;
  try {
    decodedKey = decodeURIComponent(rawKey.split("?")[0]);
  } catch {
    return null;
  }

  const cleanKey = decodedKey.replace(/^\/?api\/files\//, "").trim();
  if (
    !cleanKey ||
    cleanKey.includes("..") ||
    cleanKey.includes("\0") ||
    cleanKey.startsWith("/") ||
    cleanKey.startsWith("\\") ||
    path.isAbsolute(cleanKey)
  ) {
    return null;
  }

  const safeKey = path.basename(cleanKey);
  if (!safeKey || safeKey === "." || safeKey === "..") {
    return null;
  }

  const candidateDirs = getStorageCandidateDirs();
  const subPathVariations = [
    safeKey,
    cleanKey,
    path.join("resumes", safeKey),
    path.join("uploads", safeKey),
    path.join("proofs", safeKey),
  ];

  for (const dir of candidateDirs) {
    const resolvedDir = path.resolve(dir);
    for (const subPath of subPathVariations) {
      const fullPath = path.resolve(resolvedDir, subPath);
      if (!fullPath.startsWith(resolvedDir + path.sep)) {
        continue;
      }
      try {
        const buffer = await fs.readFile(fullPath);
        const ext = path.extname(safeKey).toLowerCase();
        let contentType = "application/octet-stream";
        if (ext === ".pdf") contentType = "application/pdf";
        else if (ext === ".png") contentType = "image/png";
        else if (ext === ".jpg" || ext === ".jpeg") contentType = "image/jpeg";
        else if (ext === ".webp") contentType = "image/webp";
        else if (ext === ".docx") {
          contentType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        }

        return {
          foundPath: fullPath,
          buffer,
          contentType,
          safeKey,
        };
      } catch {
        // Continue searching candidate paths
      }
    }
  }

  return null;
}
