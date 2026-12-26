import { reportSession, privateHeaders } from "@/lib/reporting";
import { parsePathId } from "@/lib/api-validation";
import { prisma } from "@/lib/prisma";
import { internalServerError } from "@/lib/api-response";
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await reportSession(request),
      id = parsePathId((await params).id);
    const missing = () =>
      new Response(null, { status: 404, headers: privateHeaders });
    if (!session || !id) return missing();
    const [row] = await prisma.$queryRaw<
      { content_type: string; bytes: Uint8Array }[]
    >`
    SELECT * FROM manual_panel.open_report_photo(${session.token},${session.id}::int,${id}::int)`;
    if (!row) return missing();
    return new Response(new Uint8Array(row.bytes), {
      headers: {
        ...privateHeaders,
        "Content-Type": row.content_type,
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      },
    });
  } catch (error) {
    return internalServerError("GET report evidence", error);
  }
}
