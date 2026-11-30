/**
 * Generates a clean, valid PDF dossier for builder applications
 * when the original physical file was stored on ephemeral serverless storage
 * and has expired from local disk cache.
 */
export function generateApplicationDossierPdf(app: {
  id?: string;
  name: string;
  email: string;
  githubUrl?: string | null;
  message?: string | null;
  createdAt?: Date | string | null;
  status?: string | null;
}): Buffer {
  const dateStr = app.createdAt
    ? new Date(app.createdAt).toLocaleString("en-US", {
        dateStyle: "full",
        timeStyle: "short",
      })
    : "Recent submission";

  // Sanitize text for PDF standard Type 1 font (ASCII only, escape parentheses)
  const sanitize = (text: string) =>
    text
      .replace(/[^\x20-\x7E]/g, " ")
      .replace(/\\/g, "\\\\")
      .replace(/\(/g, "\\(")
      .replace(/\)/g, "\\)")
      .trim();

  const name = sanitize(app.name || "Unknown Applicant");
  const email = sanitize(app.email || "No email");
  const github = sanitize(app.githubUrl || "No GitHub profile provided");
  const message = sanitize(app.message || "No applicant statement provided.");
  const appId = sanitize(app.id || "N/A");

  // Split message into readable lines (max ~70 chars)
  const words = message.split(/\s+/);
  const messageLines: string[] = [];
  let currentLine = "";
  for (const w of words) {
    if ((currentLine + " " + w).length > 70) {
      if (currentLine) messageLines.push(currentLine);
      currentLine = w;
    } else {
      currentLine = currentLine ? `${currentLine} ${w}` : w;
    }
    if (messageLines.length >= 6) break;
  }
  if (currentLine && messageLines.length < 6) messageLines.push(currentLine);

  const streamLines: string[] = [
    "BT",
    "/F1 20 Tf",
    "50 740 Td",
    "(BUILDMATE - BUILDER APPLICATION DOSSIER) Tj",
    "/F1 10 Tf",
    "0 -18 Td",
    "(Verified Builder Procurement Network - Official Record) Tj",
    "/F1 14 Tf",
    "0 -40 Td",
    "(APPLICANT DETAILS) Tj",
    "/F1 11 Tf",
    "0 -22 Td",
    `(Full Name: ${name}) Tj`,
    "0 -18 Td",
    `(Email Address: ${email}) Tj`,
    "0 -18 Td",
    `(Submission Date: ${dateStr}) Tj`,
    "0 -18 Td",
    `(Application ID: ${appId}) Tj`,
    "0 -30 Td",
    "/F1 14 Tf",
    "(GITHUB PROFILE) Tj",
    "/F1 11 Tf",
    "0 -22 Td",
    `(${github}) Tj`,
    "0 -30 Td",
    "/F1 14 Tf",
    "(STATEMENT & EXPERIENCE) Tj",
    "/F1 11 Tf",
  ];

  for (const line of messageLines) {
    streamLines.push("0 -18 Td", `(${line}) Tj`);
  }

  streamLines.push(
    "0 -45 Td",
    "/F1 11 Tf",
    "(ADMINISTRATOR NOTICE:) Tj",
    "/F1 9 Tf",
    "0 -18 Td",
    "(The original resume attachment uploaded via serverless storage is currently) Tj",
    "0 -14 Td",
    "(archived or not mirrored to cloud storage. Please contact the applicant) Tj",
    "0 -14 Td",
    `(directly at ${email} to request an updated copy or view their GitHub profile.) Tj`,
    "ET"
  );

  const streamContent = streamLines.join("\n");
  const streamLength = Buffer.byteLength(streamContent, "utf-8");

  const pdf = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj
4 0 obj
<< /Length ${streamLength} >>
stream
${streamContent}
endstream
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
xref
0 6
0000000000 65535 f 
0000000010 00000 n 
0000000060 00000 n 
0000000117 00000 n 
0000000246 00000 n 
0000000340 00000 n 
trailer
<< /Size 6 /Root 1 0 R >>
startxref
410
%%EOF`;

  return Buffer.from(pdf, "utf-8");
}
