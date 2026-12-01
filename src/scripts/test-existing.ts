import { GET as getResumeRoute } from "@/app/api/admin/builder-applications/[id]/resume/route";
import { resolveUploadedFile } from "@/lib/storage/file-resolver";

async function test() {
  const existingKey = "02597375-a926-40c3-8ab2-420911077a20.pdf";
  const file = await resolveUploadedFile(existingKey);
  console.log("Found existing file?", !!file, file?.foundPath, file?.buffer.length);
}

test();
