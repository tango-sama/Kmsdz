/** admin / worker are created ONLY by an administrator. customer is the only role a visitor can create by signing up. */
export type Role = "admin" | "worker" | "customer";
export type StaffRole = Exclude<Role, "customer">;
export type Actor = { id: string; role: Role; username: string; fullName: string; mustChangePassword: boolean };

export const JOB_STATUSES = ["new", "in_progress", "on_hold", "done"] as const;
export const JOB_PRIORITIES = ["normal", "high", "urgent"] as const;
export const FILE_CATEGORIES = ["forms", "plans", "procedures", "safety", "other"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export type JobPriority = (typeof JOB_PRIORITIES)[number];
export const EXPENSE_TYPES = ["materials", "transport", "fuel", "tools", "labour", "food"] as const;
export type ExpenseType = (typeof EXPENSE_TYPES)[number];
export type FileCategory = (typeof FILE_CATEGORIES)[number];
export type Audience = "all" | "selected";

export class PortalError extends Error {
  constructor(public code: PortalErrorCode, message?: string) {
    super(message || code);
    this.name = "PortalError";
  }
}
export type PortalErrorCode =
  | "VALIDATION" | "FORBIDDEN" | "NOT_FOUND" | "USERNAME_TAKEN" | "WEAK_PASSWORD" | "PASSWORD_MISMATCH"
  | "WRONG_PASSWORD" | "LAST_ADMIN" | "SELF" | "FILE_REQUIRED" | "FILE_TYPE" | "FILE_SIZE"
  | "INVALID_CREDENTIALS" | "LOCKED" | "NOT_CONFIGURED" | "NO_WORKER" | "NO_WORKER_START" | "SHARE" | "SHARE_TOTAL" | "AMOUNT" | "EXPENSE_TEXT" | "LABOUR_WORKER" | "PAYER" | "OVERPAY" | "PAID_BACK" | "CASH_SOURCE" | "VAULT_EMPTY" | "HAS_MONEY" | "STALE" | "NOT_OPEN" | "EMAIL_TAKEN" | "TOO_MANY" | "UNKNOWN";

export const isStaff = (actor: Pick<Actor, "role">) => actor.role === "admin" || actor.role === "worker";

export function assertAdmin(actor: Actor) {
  if (actor.role !== "admin") throw new PortalError("FORBIDDEN");
}

/** Portal data (jobs, files, news) is for staff only: website customers never get in. */
export function assertStaff(actor: Actor) {
  if (!isStaff(actor)) throw new PortalError("FORBIDDEN");
}

/**
 * A worker on a job, or who paid an expense or gave or received money for it, always sees that job whatever its audience.
 * SQL fragment deciding whether `actor` may see a row of `table` alias `alias` (jobs/files).
 * Admins see everything; workers see audience='all' rows or rows explicitly granted to them.
 * `paramIndex` is the $-index where the actor id is bound.
 */
export function visibleSql(actor: Actor, kind: "job" | "file", alias: string, paramIndex: number): { sql: string; params: unknown[] } {
  if (actor.role === "admin") return { sql: "true", params: [] };
  if (actor.role === "customer") return { sql: "false", params: [] };
  const own = kind === "job"
    ? ` or exists (select 1 from job_workers w where w.job_id = ${alias}.id and w.user_id = $${paramIndex}) or exists (select 1 from job_expenses e where e.job_id = ${alias}.id and (e.paid_by = $${paramIndex} or (e.confirmed and e.received_by = $${paramIndex}))) or exists (select 1 from job_payments p where p.job_id = ${alias}.id and (p.user_id = $${paramIndex} or p.paid_from = $${paramIndex})) or ${alias}.price_to = $${paramIndex}`
    : "";
  return {
    sql: `(${alias}.audience = 'all' or exists (select 1 from grants g where g.kind = '${kind}' and g.item_id = ${alias}.id and g.user_id = $${paramIndex})${own})`,
    params: [actor.id],
  };
}

export const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
