import { deliver } from "@/lib/portal/deliver";
import { getReceipt } from "@/lib/portal/job-money";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The receipt of an expense: admins and the person who paid only. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return deliver(req, (actor) => getReceipt(actor, id));
}
