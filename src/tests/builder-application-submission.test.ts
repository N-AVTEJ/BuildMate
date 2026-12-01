import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import { POST as submitApplicationRoute } from "@/app/api/builder-applications/route";
import { GET as getAdminApplicationsRoute } from "@/app/api/admin/builder-applications/route";
import { GET as getResumeRoute } from "@/app/api/admin/builder-applications/[id]/resume/route";
import { GET as downloadFileRoute } from "@/app/api/files/download/route";
import { getDownloadUrl, storageProvider } from "@/lib/storage";
import { db } from "@/db";
import { users, userRoles, builderApplications, notifications, sessions } from "@/db/schema";
import { createSession, testRequestContext } from "@/lib/auth/session";
import { eq, inArray } from "drizzle-orm";

describe("Phase 16 — Builder Application Flow & Admin Verification", () => {
  let adminUserId: string;
  let adminToken: string;
  const createdAppIds: string[] = [];

  beforeAll(async () => {
    // Create an admin user for testing notifications and admin endpoints
    const [adminUser] = await db
      .insert(users)
      .values({
        name: "Test Admin P16",
        email: `admin_p16_${Date.now()}@example.com`,
        passwordHash: "hash",
        emailVerified: true,
      })
      .returning();
    adminUserId = adminUser.id;

    await db.insert(userRoles).values({
      userId: adminUserId,
      role: "ADMIN",
    });

    const session = await createSession(adminUserId);
    adminToken = session.rawToken;
  });

  afterAll(async () => {
    if (createdAppIds.length > 0) {
      await db.delete(builderApplications).where(inArray(builderApplications.id, createdAppIds));
    }
    if (adminUserId) {
      await db.delete(notifications).where(eq(notifications.userId, adminUserId));
      await db.delete(sessions).where(eq(sessions.userId, adminUserId));
      await db.delete(userRoles).where(eq(userRoles.userId, adminUserId));
      await db.delete(users).where(eq(users.id, adminUserId));
    }
  });

  it("1. Applicant can successfully submit application with PDF resume (mimicking user screenshot)", async () => {
    // Construct valid PDF buffer with %PDF- header
    const validPdfBuffer = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.from("1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF"),
    ]);

    const formData = new FormData();
    formData.append("name", "Atharva Sanpurkar");
    formData.append("email", `atharva_${Date.now()}@example.com`);
    formData.append("message", "Full-stack engineer with React & Node.js experience.");
    formData.append("githubUrl", "https://github.com/atharva");
    formData.append(
      "resume",
      new Blob([validPdfBuffer], { type: "application/pdf" }),
      "SE LR 2 OG.pdf"
    );

    const req = new Request("http://localhost:3000/api/builder-applications", {
      method: "POST",
      body: formData,
    });

    const res = await submitApplicationRoute(req);
    expect(res.status).toBe(201);

    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.id).toBeDefined();
    createdAppIds.push(data.id);

    // Verify record in database
    const [saved] = await db
      .select()
      .from(builderApplications)
      .where(eq(builderApplications.id, data.id));

    expect(saved).toBeDefined();
    expect(saved.name).toBe("Atharva Sanpurkar");
    expect(saved.status).toBe("PENDING");
    expect(saved.resumeUrl).toBeDefined();

    // Verify admin in-app notification was dispatched
    const adminNotifs = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, adminUserId));

    const relevantNotif = adminNotifs.find((n) => n.message.includes("Atharva Sanpurkar"));
    expect(relevantNotif).toBeDefined();
  });

  it("stores a durable resume reference when a configured R2 upload falls back to local storage", async () => {
    const r2EnvNames = [
      "R2_ACCOUNT_ID",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET_NAME",
      "R2_ENDPOINT",
    ] as const;
    const previousR2Env = Object.fromEntries(
      r2EnvNames.map((name) => [name, process.env[name]])
    );

    for (const name of r2EnvNames) {
      process.env[name] = `test-${name.toLowerCase()}`;
    }
    process.env.R2_ENDPOINT = "https://test.r2.cloudflarestorage.com";

    const pdfBuffer = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.from("1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF"),
    ]);

    vi.spyOn(S3Client.prototype, "send").mockImplementation(
      (async () => {
        throw new Error("simulated R2 outage");
      }) as unknown as typeof S3Client.prototype.send
    );
    vi.spyOn(storageProvider, "upload").mockResolvedValue({
      storageKey: "local-fallback.pdf",
      fileUrl: "/api/files/local-fallback.pdf",
      backend: "local",
    });

    try {
      const formData = new FormData();
      formData.append("name", "R2 Fallback Applicant");
      formData.append("email", `r2_fallback_${Date.now()}@example.com`);
      formData.append("githubUrl", "https://github.com/r2-fallback-applicant");
      formData.append("resume", new Blob([pdfBuffer], { type: "application/pdf" }), "resume.pdf");

      const res = await submitApplicationRoute(
        new Request("http://localhost:3000/api/builder-applications", {
          method: "POST",
          body: formData,
        })
      );
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      createdAppIds.push(id);

      const [saved] = await db
        .select()
        .from(builderApplications)
        .where(eq(builderApplications.id, id));
      expect(saved.resumeUrl).toMatch(/^data:application\/pdf;base64,/);

      const inlineReq = new Request(
        `http://localhost:3000/api/admin/builder-applications/${id}/resume?redirect=true&disposition=inline`
      );
      const inlineRes = await testRequestContext.run(
        { cookie: `buildmate_session=${adminToken}` },
        () => getResumeRoute(inlineReq, { params: Promise.resolve({ id }) })
      );
      expect(inlineRes.status).toBe(200);
      expect(inlineRes.headers.get("content-disposition")).toContain("inline;");
      expect(Buffer.from(await inlineRes.arrayBuffer())).toEqual(pdfBuffer);
    } finally {
      vi.restoreAllMocks();
      for (const name of r2EnvNames) {
        const previousValue = previousR2Env[name];
        if (previousValue === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = previousValue;
        }
      }
    }
  });

  it("rejects missing and non-GitHub profile URLs", async () => {
    for (const githubUrl of [undefined, "http://github.com/applicant", "https://github.com.attacker.test/applicant"]) {
      const body = {
        name: "Invalid Profile Applicant",
        email: `invalid_profile_${Date.now()}@example.com`,
        resumeUrl: "resumes/already-stored.pdf",
        githubUrl,
      };
      const res = await submitApplicationRoute(
        new Request("http://localhost:3000/api/builder-applications", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      );
      expect(res.status).toBe(400);
    }
  });

  it("2. Admin can view applications queue with limit and filter", async () => {
    const req = new Request("http://localhost:3000/api/admin/builder-applications?limit=20&offset=0", {
      method: "GET",
    });

    const res = await testRequestContext.run(
      { cookie: `buildmate_session=${adminToken}` },
      () => getAdminApplicationsRoute(req)
    );

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(Array.isArray(data.applications)).toBe(true);
    expect(data.applications.length).toBeGreaterThan(0);

    const found = data.applications.find((a: any) => a.id === createdAppIds[0]);
    expect(found).toBeDefined();
    expect(found.name).toBe("Atharva Sanpurkar");
  });

  it("3. Admin can retrieve and download applicant resume without crashing", async () => {
    const appId = createdAppIds[0];
    const req = new Request(`http://localhost:3000/api/admin/builder-applications/${appId}/resume`, {
      method: "GET",
    });

    const res = await testRequestContext.run(
      { cookie: `buildmate_session=${adminToken}` },
      () => getResumeRoute(req, { params: Promise.resolve({ id: appId }) })
    );

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.available).toBe(true);
    expect(data.viewUrl).toBeDefined();
    expect(data.downloadUrl).toBeDefined();

    // Test inline viewing and attachment downloading through the admin resume endpoint
    if (data.downloadUrl.startsWith("/api/admin/builder-applications/")) {
      const viewReq = new Request(`http://localhost:3000${data.viewUrl}`, { method: "GET" });
      const viewRes = await testRequestContext.run(
        { cookie: `buildmate_session=${adminToken}` },
        () => getResumeRoute(viewReq, { params: Promise.resolve({ id: appId }) })
      );
      expect(viewRes.status).toBe(200);
      expect(viewRes.headers.get("content-type")).toBe("application/pdf");
      expect(viewRes.headers.get("content-disposition")).toContain("inline;");

      const downloadReq = new Request(`http://localhost:3000${data.downloadUrl}`, { method: "GET" });
      const downloadRes = await testRequestContext.run(
        { cookie: `buildmate_session=${adminToken}` },
        () => getResumeRoute(downloadReq, { params: Promise.resolve({ id: appId }) })
      );
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers.get("content-type")).toBe("application/pdf");
      expect(downloadRes.headers.get("content-disposition")).toContain("attachment;");
      const downloadedArrayBuffer = await downloadRes.arrayBuffer();
      expect(downloadedArrayBuffer.byteLength).toBeGreaterThan(0);
    } else {
      const downloadReq = new Request(`http://localhost:3000${data.downloadUrl}`, {
        method: "GET",
      });
      const downloadRes = await downloadFileRoute(downloadReq);
      expect(downloadRes.status).toBe(200);
      expect(downloadRes.headers.get("content-type")).toBe("application/pdf");
      const downloadedArrayBuffer = await downloadRes.arrayBuffer();
      expect(downloadedArrayBuffer.byteLength).toBeGreaterThan(0);
    }
  });

  it("4. Download route rejects tampered or invalid signatures with 403", async () => {
    const signedLocalUrl = await getDownloadUrl("/api/files/resumes/test.pdf", 300);
    expect(signedLocalUrl).toContain("sig=");

    // Tamper with the signature
    const tamperedUrl = signedLocalUrl.replace(
      /sig=[a-f0-9]{64}/,
      "sig=0000000000000000000000000000000000000000000000000000000000000000"
    );
    const downloadReq = new Request(`http://localhost:3000${tamperedUrl}`, {
      method: "GET",
    });

    const downloadRes = await downloadFileRoute(downloadReq);
    expect(downloadRes.status).toBe(403);
    const errJson = await downloadRes.json();
    expect(errJson.error).toBe("Invalid signature.");
  });

  it("5. Download route rejects expired signatures with 410", async () => {
    // Generate URL with expired timestamp
    const expiredTimestamp = Date.now() - 10000; // 10s in the past
    const expiredReq = new Request(
      `http://localhost:3000/api/files/download?key=test.pdf&sig=irrelevant&expires=${expiredTimestamp}`,
      { method: "GET" }
    );

    const downloadRes = await downloadFileRoute(expiredReq);
    expect(downloadRes.status).toBe(410);
    const errJson = await downloadRes.json();
    expect(errJson.error).toBe("Download link has expired.");
  });

  it("6. Applicant can submit application with valid DOCX resume", async () => {
    // Construct minimal valid DOCX buffer (PK zip header + Content_Types + word/)
    const docxBuffer = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from("[Content_Types].xml"),
      Buffer.from("word/document.xml"),
    ]);

    const formData = new FormData();
    formData.append("name", "Docx Applicant");
    formData.append("email", `docx_${Date.now()}@example.com`);
    formData.append("message", "Full-stack engineer submitting DOCX format.");
    formData.append("githubUrl", "https://github.com/docxapplicant");
    formData.append(
      "resume",
      new Blob([docxBuffer], {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
      "resume_sample.docx"
    );

    const req = new Request("http://localhost:3000/api/builder-applications", {
      method: "POST",
      body: formData,
    });

    const res = await submitApplicationRoute(req);
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.success).toBe(true);
    createdAppIds.push(data.id);
  });
});
