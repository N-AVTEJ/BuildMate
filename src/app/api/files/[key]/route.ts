import { NextResponse } from "next/server";
import { resolveUploadedFile } from "@/lib/storage/file-resolver";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ key: string }> }
) {
  try {
    const { key } = await params;
    if (!key) {
      return NextResponse.json({ error: "File key required." }, { status: 400 });
    }

    const resolved = await resolveUploadedFile(key);
    if (!resolved) {
      return NextResponse.json({ error: "File not found." }, { status: 404 });
    }

    return new NextResponse(new Uint8Array(resolved.buffer), {
      status: 200,
      headers: {
        "Content-Type": resolved.contentType,
        "Content-Disposition": `inline; filename="${resolved.safeKey}"`,
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (error) {
    console.error("[Files/Key] Unexpected error:", error);
    return NextResponse.json({ error: "Internal server error." }, { status: 500 });
  }
}
