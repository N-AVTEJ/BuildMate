import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import fs from "fs/promises";
import os from "os";
import path from "path";
import crypto from "crypto";
import { S3Client, HeadObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { builderApplications, sessions, userRoles, users } from "@/db/schema";
import { createSession, testRequestContext } from "@/lib/auth/session";
import { resolveUploadedFile } from "@/lib/storage/file-resolver";
import { GET as getResumeRoute } from "@/app/api/admin/builder-applications/[id]/resume/route";

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

describe("Admin Builder Resume Viewing, Downloading & File Resolution", () => {
  const originalEnv = { ...process.env };
  const createdAppIds: string[] = [];
  const createdUserIds: string[] = [];
  let adminToken = "";
  let clientToken = "";
  let tempDocxKey = "";
  let tempDocxFullPath = "";

  const samplePdfBytes = Buffer.from(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF"
  );
  const sampleDocxBytes = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from("[Content_Types].xml"),
    Buffer.from("word/document.xml"),
  ]);

  async function insertApplication(name: string, resumeUrl: string): Promise<string> {
    const [app] = await db
      .insert(builderApplications)
      .values({
        name,
        email: `resume_test_${crypto.randomUUID()}@example.com`,
        resumeUrl,
        status: "PENDING",
      })
      .returning({ id: builderApplications.id });
    createdAppIds.push(app.id);
    return app.id;
  }

  async function callResumeRoute(appId: string, query = "", token?: string): Promise<Response> {
    const url = `http://localhost:3000/api/admin/builder-applications/${appId}/resume${query}`;
    const req = new Request(url, { method: "GET" });
    if (token) {
      return testRequestContext.run({ token }, () =>
        getResumeRoute(req, { params: Promise.resolve({ id: appId }) })
      );
    }
    return getResumeRoute(req, { params: Promise.resolve({ id: appId }) });
  }

  beforeAll(async () => {
    const [adminUser] = await db
      .insert(users)
      .values({
        name: "Resume Test Admin",
        email: `resume_admin_${Date.now()}@example.com`,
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
        name: "Resume Test Client",
        email: `resume_client_${Date.now()}@example.com`,
        passwordHash: "hash",
        emailVerified: true,
      })
      .returning();
    createdUserIds.push(clientUser.id);
    await db.insert(userRoles).values({ userId: clientUser.id, role: "CLIENT" });
    clientToken = (await createSession(clientUser.id)).rawToken;

    const uploadsDir = path.join(os.tmpdir(), "buildmate-uploads");
    await fs.mkdir(uploadsDir, { recursive: true });
    tempDocxKey = `test-resume-${crypto.randomUUID()}.docx`;
    tempDocxFullPath = path.join(uploadsDir, tempDocxKey);
    await fs.writeFile(tempDocxFullPath, sampleDocxBytes);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterAll(async () => {
    if (tempDocxFullPath) {
      await fs.unlink(tempDocxFullPath).catch(() => {});
    }
    if (createdAppIds.length > 0) {
      await db.delete(builderApplications).where(inArray(builderApplications.id, createdAppIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(sessions).where(inArray(sessions.userId, createdUserIds));
      await db.delete(userRoles).where(inArray(userRoles.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  });

  it("resolves existing file on disk and blocks path traversal", async () => {
    const resolved = await resolveUploadedFile("02597375-a926-40c3-8ab2-420911077a20.pdf");
    expect(resolved).not.toBeNull();
    expect(resolved?.contentType).toBe("application/pdf");
    expect(resolved?.buffer.byteLength).toBeGreaterThan(0);

    expect(await resolveUploadedFile("../../etc/passwd.pdf")).toBeNull();
    expect(await resolveUploadedFile("%2e%2e%2fsecret.pdf")).toBeNull();
    expect(await resolveUploadedFile("bad\0key.pdf")).toBeNull();
    expect(await resolveUploadedFile("%E0%A4%A")).toBeNull();
  });

  it("enforces authentication (401) and ADMIN role (403)", async () => {
    const appId = await insertApplication(
      "Auth Test User",
      `data:application/pdf;base64,${samplePdfBytes.toString("base64")}`
    );

    const unauthRes = await callResumeRoute(appId);
    expect(unauthRes.status).toBe(401);

    const clientRes = await callResumeRoute(appId, "", clientToken);
    expect(clientRes.status).toBe(403);
  });

  it("serves DB data: URI PDF in metadata, inline view, and attachment download modes", async () => {
    const appId = await insertApplication(
      "Atharva Sanpurkar",
      `data:application/pdf;base64,${samplePdfBytes.toString("base64")}`
    );

    // Metadata mode
    const metaRes = await callResumeRoute(appId, "", adminToken);
    expect(metaRes.status).toBe(200);
    expect(metaRes.headers.get("content-type")).toContain("application/json");
    const meta = await metaRes.json();
    expect(meta.success).toBe(true);
    expect(meta.available).toBe(true);
    expect(meta.contentType).toBe("application/pdf");
    expect(meta.filename).toBe("resume_atharva_sanpurkar.pdf");
    expect(meta.viewUrl).toContain("disposition=inline");
    expect(meta.downloadUrl).toContain("disposition=attachment");

    // Inline view mode
    const inlineRes = await callResumeRoute(appId, "?redirect=true&disposition=inline", adminToken);
    expect(inlineRes.status).toBe(200);
    expect(inlineRes.headers.get("content-type")).toBe("application/pdf");
    expect(inlineRes.headers.get("content-disposition")).toBe(
      'inline; filename="resume_atharva_sanpurkar.pdf"'
    );
    expect(inlineRes.headers.get("x-content-type-options")).toBe("nosniff");
    const inlineBuf = Buffer.from(await inlineRes.arrayBuffer());
    expect(inlineBuf.equals(samplePdfBytes)).toBe(true);

    // Attachment download mode
    const downloadRes = await callResumeRoute(appId, "?disposition=attachment", adminToken);
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-type")).toBe("application/pdf");
    expect(downloadRes.headers.get("content-disposition")).toBe(
      'attachment; filename="resume_atharva_sanpurkar.pdf"'
    );
    const downloadBuf = Buffer.from(await downloadRes.arrayBuffer());
    expect(downloadBuf.equals(samplePdfBytes)).toBe(true);
  });

  it("serves DB data: URI DOCX in metadata and attachment download modes", async () => {
    const appId = await insertApplication(
      "Docx Builder",
      `data:${DOCX_MIME};base64,${sampleDocxBytes.toString("base64")}`
    );

    const metaRes = await callResumeRoute(appId, "", adminToken);
    expect(metaRes.status).toBe(200);
    const meta = await metaRes.json();
    expect(meta.available).toBe(true);
    expect(meta.contentType).toBe(DOCX_MIME);
    expect(meta.filename).toBe("resume_docx_builder.docx");

    const downloadRes = await callResumeRoute(appId, "?download=true", adminToken);
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-type")).toBe(DOCX_MIME);
    expect(downloadRes.headers.get("content-disposition")).toBe(
      'attachment; filename="resume_docx_builder.docx"'
    );
    const downloadBuf = Buffer.from(await downloadRes.arrayBuffer());
    expect(downloadBuf.equals(sampleDocxBytes)).toBe(true);
  });

  it("serves local disk PDF and DOCX with explicit inline and attachment dispositions", async () => {
    const pdfAppId = await insertApplication(
      "Disk Pdf Applicant",
      "02597375-a926-40c3-8ab2-420911077a20.pdf"
    );
    const docxAppId = await insertApplication("Disk Docx Applicant", `resumes/${tempDocxKey}`);

    // Disk PDF metadata
    const pdfMetaRes = await callResumeRoute(pdfAppId, "", adminToken);
    expect(pdfMetaRes.status).toBe(200);
    const pdfMeta = await pdfMetaRes.json();
    expect(pdfMeta.available).toBe(true);
    expect(pdfMeta.contentType).toBe("application/pdf");

    // Disk PDF inline
    const pdfInlineRes = await callResumeRoute(pdfAppId, "?redirect=true&disposition=inline", adminToken);
    expect(pdfInlineRes.status).toBe(200);
    expect(pdfInlineRes.headers.get("content-type")).toBe("application/pdf");
    expect(pdfInlineRes.headers.get("content-disposition")).toMatch(/^inline; filename="/);
    const pdfText = Buffer.from(await pdfInlineRes.arrayBuffer()).toString("utf-8", 0, 5);
    expect(pdfText).toBe("%PDF-");

    // Disk PDF attachment (must honor explicit attachment even for .pdf)
    const pdfAttachRes = await callResumeRoute(pdfAppId, "?redirect=true&disposition=attachment", adminToken);
    expect(pdfAttachRes.status).toBe(200);
    expect(pdfAttachRes.headers.get("content-disposition")).toMatch(/^attachment; filename="/);

    // Disk DOCX attachment
    const docxAttachRes = await callResumeRoute(docxAppId, "?download=true", adminToken);
    expect(docxAttachRes.status).toBe(200);
    expect(docxAttachRes.headers.get("content-type")).toBe(DOCX_MIME);
    expect(docxAttachRes.headers.get("content-disposition")).toMatch(/^attachment; filename="/);
    const docxBuf = Buffer.from(await docxAttachRes.arrayBuffer());
    expect(docxBuf.equals(sampleDocxBytes)).toBe(true);
  });

  it("handles Cloudflare R2 configured storage (available, missing 404, and service error 503)", async () => {
    process.env.R2_ACCOUNT_ID = "mock-r2-account";
    process.env.R2_ACCESS_KEY_ID = "mock-r2-key";
    process.env.R2_SECRET_ACCESS_KEY = "mock-r2-secret";
    process.env.R2_BUCKET_NAME = "mock-r2-bucket";

    const appId = await insertApplication("R2 Builder", "resumes/r2-resume-123.pdf");

    // 1. Available R2 object
    const sendImpl = async (command: unknown) => {
      if (command instanceof HeadObjectCommand) {
        return {
          ContentType: "application/pdf",
          ContentLength: samplePdfBytes.length,
        };
      }
      if (command instanceof GetObjectCommand) {
        return {
          ContentType: "application/pdf",
          Body: {
            transformToByteArray: async () => new Uint8Array(samplePdfBytes),
          },
        };
      }
      throw new Error("Unexpected S3 command");
    };
    const sendSpy = vi
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(sendImpl as unknown as typeof S3Client.prototype.send);

    const metaRes = await callResumeRoute(appId, "", adminToken);
    expect(metaRes.status).toBe(200);
    const meta = await metaRes.json();
    expect(meta.available).toBe(true);
    expect(meta.contentType).toBe("application/pdf");

    const inlineRes = await callResumeRoute(appId, "?redirect=true&disposition=inline", adminToken);
    expect(inlineRes.status).toBe(200);
    expect(inlineRes.headers.get("content-disposition")).toBe('inline; filename="resume_r2_builder.pdf"');
    expect(Buffer.from(await inlineRes.arrayBuffer()).equals(samplePdfBytes)).toBe(true);

    const attachRes = await callResumeRoute(appId, "?redirect=true&disposition=attachment", adminToken);
    expect(attachRes.status).toBe(200);
    expect(attachRes.headers.get("content-disposition")).toBe('attachment; filename="resume_r2_builder.pdf"');

    // 2. Missing R2 object (NoSuchKey / 404)
    sendSpy.mockRejectedValue(Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" }));

    const missingMetaRes = await callResumeRoute(appId, "", adminToken);
    expect(missingMetaRes.status).toBe(404);
    expect(missingMetaRes.headers.get("content-type")).toContain("application/json");

    const missingStreamRes = await callResumeRoute(appId, "?redirect=true&disposition=inline", adminToken);
    expect(missingStreamRes.status).toBe(404);
    expect(missingStreamRes.headers.get("content-type")).toContain("application/json");
    const missingBody = await missingStreamRes.text();
    expect(missingBody).not.toContain("ADMINISTRATOR NOTICE");
    expect(missingBody).not.toContain("%PDF-");
    expect(JSON.parse(missingBody).unavailable).toBe(true);

    // 3. R2 outage / network error (503)
    sendSpy.mockRejectedValue(new Error("R2 connection timeout"));
    const errRes = await callResumeRoute(appId, "?redirect=true", adminToken);
    expect(errRes.status).toBe(503);
    expect(errRes.headers.get("content-type")).toContain("application/json");
    const errBody = await errRes.json();
    expect(errBody.unavailable).toBe(true);
  });

  it("returns explicit non-200 JSON errors for missing files, malformed data URIs, and invalid inputs without dossier PDFs", async () => {
    delete process.env.R2_ACCOUNT_ID;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    delete process.env.R2_BUCKET_NAME;

    const missingKeyAppId = await insertApplication("Missing File User", "resumes/does-not-exist-99999.pdf");
    const malformedDataAppId = await insertApplication("Corrupt Data User", "data:application/pdf;base64,!!!invalid!!!");
    const emptyUrlAppId = await insertApplication("Empty Url User", "");

    // Missing file on disk (metadata and stream)
    for (const query of ["", "?redirect=true", "?disposition=inline", "?disposition=attachment"]) {
      const res = await callResumeRoute(missingKeyAppId, query, adminToken);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      const text = await res.text();
      expect(text).not.toContain("ADMINISTRATOR NOTICE");
      expect(text).not.toContain("%PDF-");
      const parsed = JSON.parse(text);
      expect(parsed.unavailable).toBe(true);
      expect(typeof parsed.error).toBe("string");
    }

    // Malformed data: URI
    const corruptRes = await callResumeRoute(malformedDataAppId, "?redirect=true", adminToken);
    expect(corruptRes.status).toBe(422);
    expect(corruptRes.headers.get("content-type")).toContain("application/json");
    const corruptText = await corruptRes.text();
    expect(corruptText).not.toContain("ADMINISTRATOR NOTICE");
    expect(corruptText).not.toContain("%PDF-");

    // Empty resumeUrl
    const emptyRes = await callResumeRoute(emptyUrlAppId, "", adminToken);
    expect(emptyRes.status).toBe(404);
    expect(emptyRes.headers.get("content-type")).toContain("application/json");

    // Unknown UUID & invalid UUID
    const unknownRes = await callResumeRoute(crypto.randomUUID(), "", adminToken);
    expect(unknownRes.status).toBe(404);

    const invalidUuidRes = await callResumeRoute("not-a-uuid", "", adminToken);
    expect(invalidUuidRes.status).toBe(404);

    // Invalid disposition query param
    const validAppId = await insertApplication(
      "Disposition Check",
      `data:application/pdf;base64,${samplePdfBytes.toString("base64")}`
    );
    const badDispRes = await callResumeRoute(validAppId, "?disposition=invalid_mode", adminToken);
    expect(badDispRes.status).toBe(400);
  });
});
