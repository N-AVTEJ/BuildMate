import { loadEnvConfig } from "@next/env";

interface ResumeAuditResult {
  applicationId: string;
  outcome:
    | "database-embedded"
    | "r2-retrievable"
    | "r2-object-missing"
    | "missing-reference"
    | "r2-unconfigured"
    | "external-url-unchecked"
    | "invalid-database-payload"
    | "r2-check-error";
}

async function main(): Promise<void> {
  loadEnvConfig(process.cwd());
  if (!process.env.DATABASE_URL) {
    throw new Error("Set DATABASE_URL to the production database before running this read-only audit.");
  }

  const [{ client }, { headR2Object, getDownloadUrl, isR2Configured }] = await Promise.all([
    import("../src/db"),
    import("../src/lib/storage"),
  ]);

  try {
    const rows = await client.begin(async (tx) => {
      await tx`SET TRANSACTION READ ONLY`;
      return tx<{ id: string; resume_url: string | null }[]>`
        SELECT id, resume_url
        FROM builder_applications
        ORDER BY id
      `;
    });

    const r2Configured = isR2Configured();
    const results: ResumeAuditResult[] = [];

    for (const row of rows) {
      const rawReference = row.resume_url?.trim() ?? "";
      if (!rawReference) {
        results.push({ applicationId: row.id, outcome: "missing-reference" });
        continue;
      }

      if (rawReference.startsWith("data:")) {
        const match = rawReference.match(/^data:[^;,]+;base64,([\s\S]+)$/);
        const payload = match?.[1].replace(/\s+/g, "") ?? "";
        if (!payload || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) {
          results.push({ applicationId: row.id, outcome: "invalid-database-payload" });
          continue;
        }

        const buffer = Buffer.from(payload, "base64");
        results.push({
          applicationId: row.id,
          outcome: buffer.length > 0 ? "database-embedded" : "invalid-database-payload",
        });
        continue;
      }

      if (/^https?:\/\//i.test(rawReference)) {
        results.push({ applicationId: row.id, outcome: "external-url-unchecked" });
        continue;
      }

      if (!r2Configured) {
        results.push({ applicationId: row.id, outcome: "r2-unconfigured" });
        continue;
      }

      try {
        const object = await headR2Object(rawReference);
        if (!object) {
          results.push({ applicationId: row.id, outcome: "r2-object-missing" });
          continue;
        }

        const signedGet = await getDownloadUrl(object.key, 60);
        results.push({
          applicationId: row.id,
          outcome: /^https?:\/\//i.test(signedGet) ? "r2-retrievable" : "r2-check-error",
        });
      } catch (error: unknown) {
        const code =
          error && typeof error === "object" && "name" in error
            ? String(error.name)
            : "unknown";
        console.error(`R2 check failed for ${row.id} (${code}).`);
        results.push({ applicationId: row.id, outcome: "r2-check-error" });
      }
    }

    const counts = new Map<string, number>();
    for (const result of results) {
      counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1);
      console.log(`${result.applicationId}: ${result.outcome}`);
    }

    console.log(`Audited ${results.length} applications (database SELECT only; R2 HEAD only).`);
    for (const outcome of [
      "database-embedded",
      "r2-retrievable",
      "r2-object-missing",
      "missing-reference",
      "r2-unconfigured",
      "external-url-unchecked",
      "invalid-database-payload",
      "r2-check-error",
    ]) {
      console.log(`${outcome}: ${counts.get(outcome) ?? 0}`);
    }
  } finally {
    await client.end({ timeout: 1 });
  }
}

main()
  .catch((error: unknown) => {
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : error instanceof Error
          ? error.name
          : "unknown";
    console.error(`Resume audit failed (${code}). No application rows or objects were modified.`);
    process.exitCode = 1;
  });
