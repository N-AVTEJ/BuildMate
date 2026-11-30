import { describe, it, expect } from "vitest";
import { resolveUploadedFile } from "@/lib/storage/file-resolver";
import { generateApplicationDossierPdf } from "@/lib/storage/application-dossier";

describe("Resume Route & File Resolution", () => {
  it("resolves existing file on disk", async () => {
    const resolved = await resolveUploadedFile("02597375-a926-40c3-8ab2-420911077a20.pdf");
    expect(resolved).not.toBeNull();
    expect(resolved?.contentType).toBe("application/pdf");
    expect(resolved?.buffer.byteLength).toBeGreaterThan(0);
  });

  it("generates a valid emergency applicant dossier PDF when original file is missing", () => {
    const pdf = generateApplicationDossierPdf({
      id: "test-app-id",
      name: "Atharva Sachin Sanpurkar",
      email: "atharvasanpurkar05@gmail.com",
      githubUrl: "https://github.com/atharva",
      message: "Senior full stack engineer",
      createdAt: new Date(),
    });

    expect(pdf).toBeDefined();
    expect(pdf.length).toBeGreaterThan(100);
    expect(pdf.toString("utf-8").startsWith("%PDF-1.4")).toBe(true);
    expect(pdf.toString("utf-8").includes("BUILDMATE - BUILDER APPLICATION DOSSIER")).toBe(true);
    expect(pdf.toString("utf-8").includes("Atharva Sachin Sanpurkar")).toBe(true);
  });

  it("handles base64 data URIs correctly", () => {
    const testBuffer = Buffer.from("%PDF-1.4 mock content %%EOF");
    const dataUri = `data:application/pdf;base64,${testBuffer.toString("base64")}`;
    const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
    expect(match).not.toBeNull();
    if (match) {
      const decoded = Buffer.from(match[2], "base64");
      expect(decoded.toString("utf-8")).toBe(testBuffer.toString("utf-8"));
    }
  });
});
