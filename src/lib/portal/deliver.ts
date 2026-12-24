import "server-only";
import { NextResponse } from "next/server";
import { getCurrentActor } from "@/lib/auth/server";
import { safeFilename } from "@/lib/portal/filetypes";
import type { Actor } from "@/lib/portal/types";

type Stored = { filename: string; mime: string; data: Buffer; inline: boolean };

/**
 * Authenticated delivery of a stored file or receipt. Nothing is ever public: the session is checked here, and `load`
 * enforces who may see the item in the same SQL that reads the bytes. Hidden and missing items both answer 404.
 * ?download=1 forces a download; otherwise PDFs/images open in the browser (to print them).
 */
export async function deliver(req: Request, load: (actor: Actor) => Promise<Stored | null>) {
  const actor = await getCurrentActor();
  if (!actor || actor.mustChangePassword) return new NextResponse("Unauthorized", { status: 401, headers: { "Cache-Control": "no-store" } });
  if (actor.role === "customer") return new NextResponse("Forbidden", { status: 403, headers: { "Cache-Control": "no-store" } });

  const file = await load(actor);
  if (!file) return new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

  const forceDownload = new URL(req.url).searchParams.get("download") === "1";
  const disposition = file.inline && !forceDownload ? "inline" : "attachment";
  const name = safeFilename(file.filename);
  return new NextResponse(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.mime,
      "Content-Length": String(file.data.length),
      "Content-Disposition": `${disposition}; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
