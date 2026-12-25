import "server-only";
import { getDb } from "@/lib/db";
import { isUuid, type Actor } from "./types";

/** Notifications inside the worker space. They are written by jobs.ts and job-money.ts together with the change they report. */
export type NotificationKind = "job_added" | "app_accepted" | "app_declined" | "application" | "expense" | "cash_request" | "cash_paid" | "cash_declined";
export type Notification = {
  id: string; kind: NotificationKind; jobId: string; jobTitle: string; actorName: string; what: string | null; amount: number | null;
  /** false once handled: the expense is confirmed, or the application or cash request answered */
  waiting: boolean; unread: boolean; createdAt: Date;
};

// an expense or application that has been dealt with no longer needs attention, even if nobody opened the notification
const WAITING = `case n.kind when 'expense' then exists (select 1 from job_expenses e where e.id = n.expense_id and not e.confirmed)
  when 'cash_request' then exists (select 1 from job_expenses e where e.id = n.expense_id and e.cash_requested_at is not null)
  when 'application' then exists (select 1 from job_applications a where a.job_id = n.job_id and a.user_id = n.actor_id) else true end`;

export async function countUnread(actor: Actor): Promise<number> {
  const db = await getDb();
  const [r] = await db.query<{ c: number }>(`select count(*)::int as c from notifications n where n.user_id = $1 and not n.read and ${WAITING}`, [actor.id]);
  return r.c;
}

export async function listNotifications(actor: Actor, opts: { unreadOnly?: boolean; limit?: number } = {}): Promise<Notification[]> {
  const db = await getDb();
  const rows = await db.query(
    `select * from (
       select n.id, n.kind, n.job_id, j.title, u.full_name, x.what, x.amount::text as amount, n.read, n.created_at, ${WAITING} as waiting
         from notifications n join jobs j on j.id = n.job_id left join users u on u.id = n.actor_id left join job_expenses x on x.id = n.expense_id
        where n.user_id = $1
     ) t where not $2::boolean or (waiting and not read) order by created_at desc limit ${Math.min(opts.limit ?? 50, 100)}`,
    [actor.id, !!opts.unreadOnly],
  );
  return rows.map((r) => ({
    id: r.id, kind: r.kind, jobId: r.job_id, jobTitle: r.title, actorName: r.full_name ?? "", what: r.what, amount: r.amount === null ? null : Number(r.amount),
    waiting: r.waiting, unread: !r.read && r.waiting, createdAt: new Date(r.created_at),
  }));
}

/** Opening a job reads its notifications. */
export async function markJobRead(actor: Actor, jobId: string) {
  if (!isUuid(jobId)) return;
  const db = await getDb();
  await db.query("update notifications set read = true where user_id = $1 and job_id = $2 and not read", [actor.id, jobId]);
}
