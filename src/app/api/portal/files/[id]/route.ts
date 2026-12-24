import { deliver } from "@/lib/portal/deliver";
import { getFileForDownload } from "@/lib/portal/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return deliver(req, (actor) => getFileForDownload(actor, id));
}
