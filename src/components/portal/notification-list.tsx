import Link from "next/link";
import type { Locale } from "@/i18n/config";
import { fmtDate, type PortalDict } from "@/i18n/portal";
import type { Notification } from "@/lib/portal/notifications";
import { Money } from "./bits";

/** Yellow asks the admin for a decision, blue informs, white has been read or dealt with. */
export function NotificationList({ notes, locale, t, className = "" }: { notes: Notification[]; locale: Locale; t: PortalDict; className?: string }) {
  if (!notes.length) return null;
  const n = t.notes;
  return (
    <ul className={`space-y-3 ${className}`}>
      {notes.map((x) => {
        const ask = x.kind === "expense" || x.kind === "application" || x.kind === "cash_request";
        const text = x.kind === "expense" ? `${x.waiting ? n.expense : n.expenseDone} ${x.actorName}` : x.kind === "application" ? `${x.waiting ? n.application : n.applicationDone} ${x.actorName}` : x.kind === "cash_request" ? `${x.waiting ? n.cash_request : n.cashDone} ${x.actorName}` : n[x.kind];
        const tone = !x.unread ? "border-ink/10 bg-white" : ask ? "border-amber-400 bg-amber-50" : "border-blue-400 bg-blue-50";
        return (
          <li key={x.id}>
            <Link href={`/${locale}/portal/jobs/${x.jobId}`} className={`block rounded-2xl border-2 p-4 transition hover:shadow-lift ${tone}`}>
              <span className={`block text-sm font-bold ${ask ? "text-amber-900" : "text-blue-800"}`}>{text}</span>
              <span className="block font-extrabold">{x.what ? <>{x.what} · <Money v={x.amount ?? 0} t={t} /></> : x.jobTitle}</span>
              <span className="block text-xs text-ink-500">{x.what && `${x.jobTitle} · `}{fmtDate(x.createdAt, locale, true)}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
