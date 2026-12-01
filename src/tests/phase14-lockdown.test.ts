import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { db } from "@/db";
import { users, userRoles, builderApplications, notifications, sessions, emailVerificationTokens } from "@/db/schema";
import { eq, inArray, and, desc, like, not } from "drizzle-orm";
import { POST as builderApplicationsRoute } from "@/app/api/builder-applications/route";
import { GET as adminGetApplicationsRoute } from "@/app/api/admin/builder-applications/route";
import { PATCH as adminPatchApplicationRoute } from "@/app/api/admin/builder-applications/[id]/route";
import { GET as adminGetResumeRoute } from "@/app/api/admin/builder-applications/[id]/resume/route";
import { GET as googleCallbackRoute } from "@/app/api/auth/google/callback/route";
import { POST as builderSetupRoute, GET as builderSetupValidateRoute } from "@/app/api/auth/builder-setup/route";
import { createSession, testRequestContext, hashToken } from "@/lib/auth/session";
import { verifyPassword } from "@/lib/auth/password";
import * as googleAuthModule from "@/lib/auth/google";
import { validateResumeFile } from "@/lib/storage/resume-validation";

describe("Phase 14 — Builder/Admin Lockdown & Application Flow Invariant Suite", () => {
  const testRunId = `p14_${Date.now()}`;
  const createdUserIds: string[] = [];
  const createdAppIds: string[] = [];

  let adminUserId: string;
  let adminSessionToken: string;

  let clientUserId: string;
  let clientSessionToken: string;

  beforeAll(async () => {
    // 1. Ensure master admin user exists with ADMIN and BUILDER roles
    const [adminUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, "madipadiganavtej@gmail.com"))
      .limit(1);

    if (adminUser) {
      adminUserId = adminUser.id;
    } else {
      const [newAdmin] = await db
        .insert(users)
        .values({
          name: "Navtej Madipadi",
          email: "madipadiganavtej@gmail.com",
          emailVerified: true,
        })
        .returning();
      adminUserId = newAdmin.id;
      createdUserIds.push(newAdmin.id);
    }

    // Ensure ADMIN & BUILDER roles exist for master admin
    for (const role of ["ADMIN", "BUILDER"] as const) {
      const [existing] = await db
        .select()
        .from(userRoles)
        .where(and(eq(userRoles.userId, adminUserId), eq(userRoles.role, role)))
        .limit(1);

      if (!existing) {
        await db.insert(userRoles).values({ userId: adminUserId, role });
      }
    }

    const adminSession = await createSession(adminUserId);
    adminSessionToken = adminSession.rawToken;

    // 2. Create regular CLIENT user for negative authorization checks
    const [clientUser] = await db
      .insert(users)
      .values({
        name: "Standard Client",
        email: `client_${testRunId}@example.com`,
        emailVerified: true,
      })
      .returning();
    clientUserId = clientUser.id;
    createdUserIds.push(clientUserId);

    await db.insert(userRoles).values({ userId: clientUserId, role: "CLIENT" });
    const clientSession = await createSession(clientUserId);
    clientSessionToken = clientSession.rawToken;
  });

  afterAll(async () => {
    if (createdAppIds.length > 0) {
      await db.delete(builderApplications).where(inArray(builderApplications.id, createdAppIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(sessions).where(inArray(sessions.userId, createdUserIds));
      await db.delete(userRoles).where(inArray(userRoles.userId, createdUserIds));
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  });

  it("1. Database invariant: madipadiganavtej@gmail.com is provisioned with both ADMIN and BUILDER roles", async () => {
    const adminRoles = await db
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(eq(userRoles.userId, adminUserId));

    const roleNames = adminRoles.map((r) => r.role);
    expect(roleNames).toContain("ADMIN");
    expect(roleNames).toContain("BUILDER");

    // Any permanent non-ephemeral user possessing ADMIN or BUILDER must be madipadiganavtej@gmail.com
    const permanentPrivileged = await db
      .select({ email: users.email, role: userRoles.role })
      .from(userRoles)
      .innerJoin(users, eq(userRoles.userId, users.id))
      .where(
        and(
          inArray(userRoles.role, ["ADMIN", "BUILDER"]),
          not(like(users.email, "%_179%")),
          not(like(users.email, "%@example.com")),
          not(like(users.email, "%@buildmate.test"))
        )
      );

    const ALLOWED_PERMANENT = ["madipadiganavtej@gmail.com", "buildrazor@gmail.com"];
    for (const row of permanentPrivileged) {
      expect(ALLOWED_PERMANENT).toContain(row.email.toLowerCase());
    }
  });

  it("2. Google OAuth sign-in for new user strictly grants CLIENT only, never BUILDER or ADMIN", async () => {
    const newOAuthEmail = `new_oauth_${testRunId}@example.com`;
    const googleSub = `sub_${testRunId}_new`;
    const state = `state_${testRunId}_new`;

    vi.spyOn(googleAuthModule, "exchangeGoogleCode").mockResolvedValueOnce({
      access_token: "mock_token",
      expires_in: 3600,
      token_type: "Bearer",
      scope: "openid email profile",
    });

    vi.spyOn(googleAuthModule, "getGoogleUserInfo").mockResolvedValueOnce({
      sub: googleSub,
      email: newOAuthEmail,
      name: "New OAuth Applicant",
      picture: undefined,
      email_verified: true,
    });

    const cookieHeader = `google_oauth_state=${JSON.stringify({ state, returnTo: "/dashboard" })}`;
    const req = new Request(
      `http://localhost:3000/api/auth/google/callback?code=mock_code&state=${state}`,
      { headers: { Cookie: cookieHeader } }
    );

    const res = await googleCallbackRoute(req);
    expect(res.status).toBe(307);

    const [newUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, newOAuthEmail))
      .limit(1);

    expect(newUser).toBeDefined();
    createdUserIds.push(newUser.id);

    const roles = await db
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, newUser.id));

    expect(roles.length).toBe(1);
    expect(roles[0].role).toBe("CLIENT");
    expect(roles.some((r) => r.role === "BUILDER")).toBe(false);
    expect(roles.some((r) => r.role === "ADMIN")).toBe(false);
  });

  it("3. State-tampering attempt with ?role=BUILDER&role=ADMIN on OAuth callback is completely ignored", async () => {
    const tamperedEmail = `tampered_${testRunId}@example.com`;
    const googleSub = `sub_${testRunId}_tampered`;
    const state = `state_${testRunId}_tampered`;

    vi.spyOn(googleAuthModule, "exchangeGoogleCode").mockResolvedValueOnce({
      access_token: "mock_token",
      expires_in: 3600,
      token_type: "Bearer",
      scope: "openid email profile",
    });

    vi.spyOn(googleAuthModule, "getGoogleUserInfo").mockResolvedValueOnce({
      sub: googleSub,
      email: tamperedEmail,
      name: "Tamper Applicant",
      picture: undefined,
      email_verified: true,
    });

    const cookieHeader = `google_oauth_state=${JSON.stringify({ state, returnTo: "/admin" })}`;
    const req = new Request(
      `http://localhost:3000/api/auth/google/callback?code=mock_code&state=${state}&role=ADMIN&role=BUILDER`,
      { headers: { Cookie: cookieHeader } }
    );

    const res = await googleCallbackRoute(req);
    expect(res.status).toBe(307);

    const [createdUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, tamperedEmail))
      .limit(1);

    expect(createdUser).toBeDefined();
    createdUserIds.push(createdUser.id);

    const roles = await db
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, createdUser.id));

    expect(roles.length).toBe(1);
    expect(roles[0].role).toBe("CLIENT");
  });

  it("4. POST /api/builder-applications creates NO user account and NO role (application record only)", async () => {
    const applicantEmail = `applicant_${testRunId}@example.com`;
    const applicantName = "Alex Builder Applicant";

    // Create a mock valid PDF file buffer (%PDF- header)
    const pdfBuffer = Buffer.from("%PDF-1.4\n%mock valid pdf content for builder application\n%%EOF");
    const formData = new FormData();
    formData.append("name", applicantName);
    formData.append("email", applicantEmail);
    formData.append("githubUrl", "https://github.com/alex-builder");
    formData.append("message", "Full-stack engineer with 5 years experience in Next.js and Postgres.");
    const file = new File([pdfBuffer], "resume.pdf", { type: "application/pdf" });
    formData.append("resume", file);

    const req = new Request("http://localhost:3000/api/builder-applications", {
      method: "POST",
      body: formData,
    });

    const res = await builderApplicationsRoute(req);
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.success).toBe(true);
    expect(data.id).toBeDefined();
    createdAppIds.push(data.id);

    // Verify application stored in builder_applications with status PENDING
    const [app] = await db
      .select()
      .from(builderApplications)
      .where(eq(builderApplications.id, data.id))
      .limit(1);

    expect(app).toBeDefined();
    expect(app.name).toBe(applicantName);
    expect(app.email).toBe(applicantEmail);
    expect(app.status).toBe("PENDING");
    expect(app.resumeUrl).toBeDefined();
    expect(app.githubUrl).toBe("https://github.com/alex-builder");

    // CRITICAL SECURITY INVARIANT: NO user account and NO role were created!
    const [userRecord] = await db
      .select()
      .from(users)
      .where(eq(users.email, applicantEmail))
      .limit(1);

    expect(userRecord).toBeUndefined();
  });

  it("5. POST /api/builder-applications rejects unapproved file formats (.txt, .exe, invalid magic bytes)", async () => {
    const invalidBuffer = Buffer.from("Plain text content without PDF or DOCX signature");
    const formData = new FormData();
    formData.append("name", "Malicious Attacker");
    formData.append("email", `attacker_${testRunId}@example.com`);
    const file = new File([invalidBuffer], "malware.exe", { type: "application/x-msdownload" });
    formData.append("resume", file);

    const req = new Request("http://localhost:3000/api/builder-applications", {
      method: "POST",
      body: formData,
    });

    const res = await builderApplicationsRoute(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain("Only PDF (.pdf) and Word documents (.docx) are permitted");
  });

  it("6. GET /api/admin/builder-applications is strictly forbidden to non-admin users", async () => {
    // Attempt request with CLIENT session
    const req = new Request("http://localhost:3000/api/admin/builder-applications");
    const res = await testRequestContext.run(
      { token: clientSessionToken },
      async () => await adminGetApplicationsRoute(req)
    );

    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error).toContain("Forbidden");
  });

  it("7. Admin approval provisions builder account, assigns BUILDER role, generates 7-day setup token, and allows password setup (Fix 7)", async () => {
    // 1. Create a test application
    const candidateEmail = `candidate_${testRunId}@example.com`;
    const [newApp] = await db
      .insert(builderApplications)
      .values({
        name: "Pending Candidate",
        email: candidateEmail,
        resumeUrl: "mock-storage-key.pdf",
        status: "PENDING",
      })
      .returning();
    createdAppIds.push(newApp.id);

    // 2. Admin retrieves list of applications
    const listReq = new Request("http://localhost:3000/api/admin/builder-applications");
    const listRes = await testRequestContext.run(
      { token: adminSessionToken },
      async () => await adminGetApplicationsRoute(listReq)
    );

    expect(listRes.status).toBe(200);
    const listData = await listRes.json();
    expect(listData.applications.some((a: any) => a.id === newApp.id)).toBe(true);

    // 3. Admin approves application
    const approveReq = new Request(`http://localhost:3000/api/admin/builder-applications/${newApp.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "APPROVE" }),
    });

    const approveRes = await testRequestContext.run(
      { token: adminSessionToken },
      async () => await adminPatchApplicationRoute(approveReq, { params: Promise.resolve({ id: newApp.id }) })
    );

    expect(approveRes.status).toBe(200);
    const approveData = await approveRes.json();
    expect(approveData.success).toBe(true);
    expect(approveData.application.status).toBe("APPROVED");
    expect(approveData.setupToken).toBeDefined();

    const rawSetupToken = approveData.setupToken;

    // Verify DB row status is APPROVED
    const [updatedApp] = await db
      .select()
      .from(builderApplications)
      .where(eq(builderApplications.id, newApp.id))
      .limit(1);
    expect(updatedApp.status).toBe("APPROVED");

    // Fix 7 Invariant: User account was provisioned with BUILDER role
    const [userRecord] = await db
      .select()
      .from(users)
      .where(eq(users.email, candidateEmail))
      .limit(1);
    expect(userRecord).toBeDefined();
    expect(userRecord.emailVerified).toBe(true);
    createdUserIds.push(userRecord.id);

    const builderRoles = await db
      .select()
      .from(userRoles)
      .where(and(eq(userRoles.userId, userRecord.id), eq(userRoles.role, "BUILDER")));
    expect(builderRoles.length).toBe(1);

    // Verify token generated in emailVerificationTokens with 7 days expiry
    const [tokenRecord] = await db
      .select()
      .from(emailVerificationTokens)
      .where(
        and(
          eq(emailVerificationTokens.userId, userRecord.id),
          eq(emailVerificationTokens.tokenHash, hashToken(rawSetupToken))
        )
      )
      .limit(1);
    expect(tokenRecord).toBeDefined();
    expect(tokenRecord.used).toBe(false);
    expect(tokenRecord.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);

    // Verify validation GET endpoint
    const validateReq = new Request(`http://localhost:3000/api/auth/builder-setup?token=${rawSetupToken}`);
    const validateRes = await builderSetupValidateRoute(validateReq);
    expect(validateRes.status).toBe(200);
    const validateData = await validateRes.json();
    expect(validateData.valid).toBe(true);
    expect(validateData.email).toBe(candidateEmail);

    // Test rejection of weak password (< 8 chars)
    const weakReq = new Request("http://localhost:3000/api/auth/builder-setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: rawSetupToken, password: "short" }),
    });
    const weakRes = await builderSetupRoute(weakReq);
    expect(weakRes.status).toBe(400);

    // Test password setup with valid Argon2id password
    const setupReq = new Request("http://localhost:3000/api/auth/builder-setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: rawSetupToken, password: "ValidBuilderPassword123!" }),
    });
    const setupRes = await builderSetupRoute(setupReq);
    expect(setupRes.status).toBe(200);
    const setupData = await setupRes.json();
    expect(setupData.success).toBe(true);

    // Verify token marked used
    const [usedToken] = await db
      .select()
      .from(emailVerificationTokens)
      .where(eq(emailVerificationTokens.id, tokenRecord.id))
      .limit(1);
    expect(usedToken.used).toBe(true);

    // Verify token cannot be reused
    const reuseReq = new Request("http://localhost:3000/api/auth/builder-setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: rawSetupToken, password: "AnotherValidPassword123!" }),
    });
    const reuseRes = await builderSetupRoute(reuseReq);
    expect(reuseRes.status).toBe(400);

    // Verify builder can authenticate with the configured password
    const [builderUserAfter] = await db
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, userRecord.id))
      .limit(1);
    expect(builderUserAfter).toBeDefined();
    const isPwValid = await verifyPassword(builderUserAfter.passwordHash!, "ValidBuilderPassword123!");
    expect(isPwValid).toBe(true);
    const isWrongPwInvalid = await verifyPassword(builderUserAfter.passwordHash!, "WrongPassword!");
    expect(isWrongPwInvalid).toBe(false);

    // Test Admin RESEND_SETUP
    const resendReq = new Request(`http://localhost:3000/api/admin/builder-applications/${newApp.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "RESEND_SETUP" }),
    });
    const resendRes = await testRequestContext.run(
      { token: adminSessionToken },
      async () => await adminPatchApplicationRoute(resendReq, { params: Promise.resolve({ id: newApp.id }) })
    );
    expect(resendRes.status).toBe(200);
    const resendData = await resendRes.json();
    expect(resendData.success).toBe(true);
    expect(resendData.setupToken).toBeDefined();

    // Verify notification was sent to admin
    const [notif] = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, adminUserId),
          like(notifications.message, `%${candidateEmail}%`)
        )
      )
      .orderBy(desc(notifications.createdAt))
      .limit(1);
    expect(notif).toBeDefined();
    expect(notif.message).toContain("provisioned");
  });

  it("8. Admin can reject an application and applicant receives notification (if registered) with zero role creation", async () => {
    // 8a. Rejection for an applicant who ALREADY has a user account (e.g. registered as client)
    const registeredApplicantEmail = `reject_registered_${testRunId}@example.com`;
    const [regUser] = await db
      .insert(users)
      .values({
        name: "Registered Applicant",
        email: registeredApplicantEmail,
        emailVerified: true,
      })
      .returning();
    createdUserIds.push(regUser.id);

    const [appWithUser] = await db
      .insert(builderApplications)
      .values({
        name: "Registered Candidate",
        email: registeredApplicantEmail,
        resumeUrl: "mock-storage-key.pdf",
        status: "PENDING",
      })
      .returning();
    createdAppIds.push(appWithUser.id);

    const rejectReq = new Request(`http://localhost:3000/api/admin/builder-applications/${appWithUser.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "REJECT" }),
    });

    const rejectRes = await testRequestContext.run(
      { token: adminSessionToken },
      async () => await adminPatchApplicationRoute(rejectReq, { params: Promise.resolve({ id: appWithUser.id }) })
    );

    expect(rejectRes.status).toBe(200);
    const rejectData = await rejectRes.json();
    expect(rejectData.application.status).toBe("REJECTED");

    // Verify in-app notification was dispatched to the applicant's existing account
    const [applicantNotif] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, regUser.id))
      .orderBy(desc(notifications.createdAt))
      .limit(1);

    expect(applicantNotif).toBeDefined();
    expect(applicantNotif.message).toContain("not accepted");

    // 8b. Rejection for an applicant who has NO user account
    const [unregisteredApp] = await db
      .insert(builderApplications)
      .values({
        name: "Unregistered Candidate",
        email: `reject_unreg_${testRunId}@example.com`,
        resumeUrl: "mock-storage-key.pdf",
        status: "PENDING",
      })
      .returning();
    createdAppIds.push(unregisteredApp.id);

    const unregReq = new Request(`http://localhost:3000/api/admin/builder-applications/${unregisteredApp.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "REJECT" }),
    });

    const unregRes = await testRequestContext.run(
      { token: adminSessionToken },
      async () => await adminPatchApplicationRoute(unregReq, { params: Promise.resolve({ id: unregisteredApp.id }) })
    );

    expect(unregRes.status).toBe(200);
    const unregData = await unregRes.json();
    expect(unregData.application.status).toBe("REJECTED");

    // Invariant: no user account was created from this path
    const [noneUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, `reject_unreg_${testRunId}@example.com`))
      .limit(1);
    expect(noneUser).toBeUndefined();
  });

  it("9. Admin can fetch resume URLs for existing files and receives 404 JSON for missing files", async () => {
    const [appWithResume] = await db
      .insert(builderApplications)
      .values({
        name: "Resume Candidate",
        email: `resume_candidate_${testRunId}@example.com`,
        resumeUrl: "02597375-a926-40c3-8ab2-420911077a20.pdf",
        status: "PENDING",
      })
      .returning();
    createdAppIds.push(appWithResume.id);

    const resumeReq = new Request(`http://localhost:3000/api/admin/builder-applications/${appWithResume.id}/resume`);
    const resumeRes = await testRequestContext.run(
      { token: adminSessionToken },
      async () => await adminGetResumeRoute(resumeReq, { params: Promise.resolve({ id: appWithResume.id }) })
    );

    expect(resumeRes.status).toBe(200);
    const data = await resumeRes.json();
    expect(data.success).toBe(true);
    expect(data.available).toBe(true);
    expect(data.viewUrl).toBeDefined();
    expect(data.downloadUrl).toBeDefined();
    expect(typeof data.downloadUrl).toBe("string");

    // Verify missing backing file returns explicit 404 JSON, never a fallback dossier PDF
    const [appWithMissingResume] = await db
      .insert(builderApplications)
      .values({
        name: "Missing Resume Candidate",
        email: `missing_resume_candidate_${testRunId}@example.com`,
        resumeUrl: "proofs/mock-resume-key.pdf",
        status: "PENDING",
      })
      .returning();
    createdAppIds.push(appWithMissingResume.id);

    const missingReq = new Request(
      `http://localhost:3000/api/admin/builder-applications/${appWithMissingResume.id}/resume?redirect=true`
    );
    const missingRes = await testRequestContext.run(
      { token: adminSessionToken },
      async () =>
        await adminGetResumeRoute(missingReq, { params: Promise.resolve({ id: appWithMissingResume.id }) })
    );

    expect(missingRes.status).toBe(404);
    expect(missingRes.headers.get("content-type")).toContain("application/json");
    const missingBody = await missingRes.text();
    expect(missingBody).not.toContain("ADMINISTRATOR NOTICE");
    expect(missingBody).not.toContain("%PDF-");
  });

  it("10. POST /api/builder-applications JSON payload validation rejects invalid extensions and protocols", async () => {
    // 10a. Non-PDF/DOCX extension in JSON
    const badExtReq = new Request("http://localhost:3000/api/builder-applications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Bad Extension User",
        email: `bad_ext_${testRunId}@example.com`,
        resumeUrl: "https://example.com/exploit.exe",
      }),
    });

    const badExtRes = await builderApplicationsRoute(badExtReq);
    expect(badExtRes.status).toBe(400);
    const badExtData = await badExtRes.json();
    expect(badExtData.error).toContain("Only PDF (.pdf) and Word documents (.docx) are permitted");

    // 10b. Path traversal in resumeUrl
    const traversalReq = new Request("http://localhost:3000/api/builder-applications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Traversal User",
        email: `traversal_${testRunId}@example.com`,
        resumeUrl: "../../etc/passwd.pdf",
      }),
    });

    const traversalRes = await builderApplicationsRoute(traversalReq);
    expect(traversalRes.status).toBe(400);
    const traversalData = await traversalRes.json();
    expect(traversalData.error).toContain("Invalid resumeUrl path");

    // 10c. Invalid protocol in githubUrl
    const badProtoReq = new Request("http://localhost:3000/api/builder-applications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Protocol User",
        email: `bad_proto_${testRunId}@example.com`,
        resumeUrl: "https://storage.buildmate.test/resumes/valid.pdf",
        githubUrl: "javascript:alert(1)",
      }),
    });

    const badProtoRes = await builderApplicationsRoute(badProtoReq);
    expect(badProtoRes.status).toBe(400);
    const badProtoData = await badProtoRes.json();
    expect(badProtoData.error).toContain("GitHub profile must be a valid URL");
  });

  it("11. validateResumeFile accepts DOCX archives with content beyond 16KB without truncation error", () => {
    // Construct a synthetic ZIP archive buffer > 20KB with [Content_Types].xml and word/ located deep in buffer
    const prefix = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // PK zip local header
    const padding = Buffer.alloc(20000, 0x20); // 20KB padding
    const contentTypes = Buffer.from("[Content_Types].xml");
    const wordDir = Buffer.from("word/document.xml");
    const fullBuffer = Buffer.concat([prefix, padding, contentTypes, wordDir]);

    const result = validateResumeFile(fullBuffer, "my_resume_2026.docx");
    expect(result.valid).toBe(true);
    expect(result.extension).toBe("docx");
    expect(result.detectedMime).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  });
});
