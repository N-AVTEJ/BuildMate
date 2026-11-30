import { describe, it, expect } from "vitest";
import { getStorageCandidateDirs, resolveUploadedFile } from "@/lib/storage/file-resolver";

describe("Storage File Resolver", () => {
  it("returns multiple candidate storage directories", () => {
    const dirs = getStorageCandidateDirs();
    expect(dirs.length).toBeGreaterThan(1);
    expect(dirs.some((d) => d.includes("storage"))).toBe(true);
  });

  it("resolves an existing uploaded file from disk regardless of prefix", async () => {
    // Known existing file in storage/uploads
    const testFilename = "02597375-a926-40c3-8ab2-420911077a20.pdf";

    // Test with bare filename
    const res1 = await resolveUploadedFile(testFilename);
    expect(res1).not.toBeNull();
    expect(res1?.contentType).toBe("application/pdf");
    expect(res1?.safeKey).toBe(testFilename);
    expect(res1?.buffer.length).toBeGreaterThan(0);

    // Test with /api/files/ prefix
    const res2 = await resolveUploadedFile(`/api/files/${testFilename}`);
    expect(res2).not.toBeNull();
    expect(res2?.safeKey).toBe(testFilename);

    // Test with resumes/ prefix
    const res3 = await resolveUploadedFile(`resumes/${testFilename}`);
    expect(res3).not.toBeNull();
    expect(res3?.safeKey).toBe(testFilename);
  });

  it("returns null for non-existent file keys", async () => {
    const res = await resolveUploadedFile("non-existent-fake-key-99999.pdf");
    expect(res).toBeNull();
  });
});
