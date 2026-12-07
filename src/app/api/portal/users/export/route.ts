import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/server";
import { listUsers } from "@/lib/portal/users";
import { toCsv } from "@/lib/portal/csv";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "private, no-store" };

/**
 * Admin-only CSV of staff accounts (admins + workers): name, username, role, status, dates.
 * Never contains passwords or hashes (they are not selected by listUsers). Customers are not exported.
 */
export async function GET() {
  const actor = await getCurrentActor();
  if (!actor || actor.mustChangePassword) return new NextResponse("Unauthorized", { status: 401, headers: noStore });
  if (actor.role !== "admin") return new NextResponse("Forbidden", { status: 403, headers: noStore });

  const staff = (await listUsers(actor)).filter((u) => u.role !== "customer");
  const iso = (d: Date | null) => (d ? d.toISOString() : "");
  const csv = toCsv([
    ["full_name", "username", "role", "status", "must_change_password", "created_at", "last_login_at"],
    ...staff.map((u) => [u.fullName, u.username, u.role, u.active ? "active" : "disabled", u.mustChangePassword ? "yes" : "no", iso(u.createdAt), iso(u.lastLoginAt)]),
  ]);
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="kms-staff-${new Date().toISOString().slice(0, 10)}.csv"`,
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      ...noStore,
    },
  });
}
