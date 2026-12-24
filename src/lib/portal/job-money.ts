import "server-only";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { checkFile } from "./filetypes";
import { computeAccount, type Account, type AccountInput } from "./money";
import { assertAdmin, assertStaff, EXPENSE_TYPES, isUuid, PortalError, type Actor, type ExpenseType, type JobStatus } from "./types";

/**
 * Expenses, payments and the final account of a job.
 * Price, profit and other people's amounts are returned to admins only; workers go through getMyMoney.
 */
export type Expense = {
  id: string; type: ExpenseType | ""; what: string; amount: number; date: string; paidBy: string; paidByName: string; receivedBy: string | null; receivedByName: string | null; confirmed: boolean; hasReceipt: boolean;
};
export type Payment = { id: string; userId: string; name: string; fromName: string | null; amount: number; date: string };
export type Upload = { name: string; bytes: Uint8Array };

const validDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const expenseSchema = z.object({
  type: z.enum(EXPENSE_TYPES).or(z.literal("")).default(""),
  what: z.string().trim().max(500),
  amount: z.number().int().positive().nullable(),
  date: z.string().refine(validDate),
  paidBy: z.string().default(""),
  receivedBy: z.string().default(""),
});
export type ExpenseInput = z.input<typeof expenseSchema>;

const EXPENSE_COLS = `e.id, e.type, e.what, e.amount::text as amount, e.spent_on::text as spent_on, e.paid_by, u.full_name, e.received_by, (select v.full_name from users v where v.id = e.received_by) as receiver, e.confirmed,
  exists (select 1 from job_receipts r where r.expense_id = e.id) as has_receipt`;
const mapExpense = (r: any): Expense => ({
  id: r.id, type: r.type, what: r.what, amount: Number(r.amount), date: r.spent_on, paidBy: r.paid_by, paidByName: r.full_name, receivedBy: r.received_by, receivedByName: r.receiver, confirmed: r.confirmed, hasReceipt: r.has_receipt,
});

/** Internal: the accounts of several jobs at once. Never return this to a worker as is. */
async function loadAccounts(jobIds: string[]): Promise<Map<string, Account>> {
  const db = await getDb();
  const [jobs, workers, paid, received, advances, gave] = await Promise.all([
    db.query("select j.id, j.price_centimes::text as price, c.id as collector_id, c.full_name as collector from jobs j left join users c on c.id = j.price_to where j.id = any($1::uuid[])", [jobIds]),
    db.query("select w.job_id, u.id, u.full_name, w.share_bp from job_workers w join users u on u.id = w.user_id where w.job_id = any($1::uuid[]) order by u.full_name", [jobIds]),
    db.query("select e.job_id, u.id, u.full_name, sum(e.amount)::text as amount from job_expenses e join users u on u.id = e.paid_by where e.confirmed and e.job_id = any($1::uuid[]) group by e.job_id, u.id order by u.full_name", [jobIds]),
    db.query("select p.job_id, u.id, u.full_name, sum(p.amount)::text as amount from job_payments p join users u on u.id = p.user_id where p.job_id = any($1::uuid[]) group by p.job_id, u.id order by u.full_name", [jobIds]),
    db.query("select e.job_id, u.id, u.full_name, sum(e.amount)::text as amount from job_expenses e join users u on u.id = e.received_by where e.confirmed and e.job_id = any($1::uuid[]) group by e.job_id, u.id order by u.full_name", [jobIds]),
    db.query("select p.job_id, u.id, u.full_name, sum(p.amount)::text as amount from job_payments p join users u on u.id = p.paid_from where p.job_id = any($1::uuid[]) group by p.job_id, u.id order by u.full_name", [jobIds]),
  ]);
  const of = (rows: any[], jobId: string) => rows.filter((r) => r.job_id === jobId).map((r) => ({ id: r.id, name: r.full_name, amount: Number(r.amount), share: r.share_bp }));
  return new Map(jobs.map((j) => {
    const input: AccountInput = { price: j.price === null ? null : Number(j.price), workers: of(workers, j.id), paid: of(paid, j.id), received: of(received, j.id), advances: of(advances, j.id), gave: of(gave, j.id), collector: j.collector_id ? { id: j.collector_id, name: j.collector } : null };
    return [j.id, computeAccount(input)];
  }));
}

export async function getJobMoney(actor: Actor, jobId: string): Promise<{ account: Account; expenses: Expense[]; payments: Payment[] }> {
  assertAdmin(actor);
  if (!isUuid(jobId)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  const [accounts, expenses, payments] = await Promise.all([
    loadAccounts([jobId]),
    db.query(`select ${EXPENSE_COLS} from job_expenses e join users u on u.id = e.paid_by where e.job_id = $1 order by e.spent_on, e.created_at`, [jobId]),
    db.query("select p.id, p.user_id, u.full_name, p.amount::text as amount, p.paid_on::text as paid_on, g.full_name as giver from job_payments p join users u on u.id = p.user_id left join users g on g.id = p.paid_from where p.job_id = $1 order by p.paid_on, p.created_at", [jobId]),
  ]);
  const account = accounts.get(jobId);
  if (!account) throw new PortalError("NOT_FOUND");
  return {
    account,
    expenses: expenses.map(mapExpense),
    payments: payments.map((p) => ({ id: p.id, userId: p.user_id, name: p.full_name, fromName: p.giver, amount: Number(p.amount), date: p.paid_on })),
  };
}

/** What a worker may know: what they paid (expenses and payments handed over), what they received (labour included) and what they are still owed. */
export type MyMoney = { paid: number; received: number; collected: number; owed: number };

export async function getMyExpenses(actor: Actor, jobId: string): Promise<Expense[]> {
  if (!isUuid(jobId)) return [];
  const db = await getDb();
  const rows = await db.query(`select ${EXPENSE_COLS} from job_expenses e join users u on u.id = e.paid_by where e.job_id = $1 and e.paid_by = $2 order by e.spent_on, e.created_at`, [jobId, actor.id]);
  return rows.map(mapExpense);
}

/** Confirmed labour money this person received on a job. */
export async function getMyLabour(actor: Actor, jobId: string): Promise<{ id: string; what: string; amount: number; date: string }[]> {
  if (!isUuid(jobId)) return [];
  const db = await getDb();
  const rows = await db.query("select id, what, amount::text as amount, spent_on::text as spent_on from job_expenses where job_id = $1 and received_by = $2 and confirmed order by spent_on, created_at", [jobId, actor.id]);
  return rows.map((r) => ({ id: r.id, what: r.what, amount: Number(r.amount), date: r.spent_on }));
}

export async function getMyMoney(actor: Actor, jobIds: string[]): Promise<Map<string, MyMoney>> {
  const mine = new Map<string, MyMoney>();
  for (const [jobId, account] of await loadAccounts(jobIds)) {
    const r = account.rows.find((x) => x.id === actor.id);
    if (r) mine.set(jobId, { paid: r.paid + r.gave, received: r.received + r.advance, collected: r.collected, owed: r.owed });
  }
  return mine;
}

export type PersonBalance = { id: string; name: string; role: "admin" | "worker"; active: boolean; balance: number; jobs: { id: string; title: string; status: JobStatus; owed: number }[] };

/**
 * One balance per admin and worker: what they are owed over all their jobs, negative when they received more than their due.
 * It is the sum of the job accounts, so unconfirmed expenses are left out and payments already made are deducted.
 * A worker gets their own row only.
 */
export async function getBalances(actor: Actor): Promise<PersonBalance[]> {
  assertStaff(actor);
  const db = await getDb();
  const [people, jobs] = await Promise.all([
    actor.role === "admin"
      ? db.query("select id, full_name, role, active from users where role in ('admin','worker') order by full_name")
      : db.query("select id, full_name, role, active from users where id = $1", [actor.id]),
    db.query("select id, title, status from jobs order by created_at desc"),
  ]);
  const accounts = await loadAccounts(jobs.map((j) => j.id));
  return people
    .map((p) => {
      const mine = jobs.flatMap((j) => {
        const r = accounts.get(j.id)?.rows.find((x) => x.id === p.id);
        return r && (r.owed || r.paid || r.received || r.advance || r.gave || r.collected) ? [{ id: j.id, title: j.title, status: j.status, owed: r.owed }] : [];
      });
      return { id: p.id, name: p.full_name, role: p.role, active: p.active, balance: mine.reduce((n, j) => n + j.owed, 0), jobs: mine };
    })
    .filter((p) => p.active || p.balance !== 0);
}

/** Admin job list: cost, profit and what is waiting for a decision. */
export async function getJobTotals(actor: Actor, jobIds: string[]): Promise<Map<string, { cost: number; profit: number | null; waiting: number; applications: number }>> {
  assertAdmin(actor);
  const db = await getDb();
  const [accounts, counts] = await Promise.all([
    loadAccounts(jobIds),
    db.query(
      `select j.id, (select count(*)::int from job_expenses e where e.job_id = j.id and not e.confirmed) as waiting,
              (select count(*)::int from job_applications a join users u on u.id = a.user_id where a.job_id = j.id and u.active) as applications
         from jobs j where j.id = any($1::uuid[])`,
      [jobIds],
    ),
  ]);
  return new Map(counts.map((c) => {
    const a = accounts.get(c.id)!;
    return [c.id, { cost: a.cost, profit: a.profit, waiting: c.waiting, applications: c.applications }];
  }));
}

/* ---------------- expenses ---------------- */

function parseExpense(input: ExpenseInput) {
  const p = expenseSchema.safeParse(input);
  if (!p.success) throw new PortalError("VALIDATION");
  if (p.data.what.length < 2) throw new PortalError("EXPENSE_TEXT"); // the type alone does not say what was bought
  if (p.data.amount === null) throw new PortalError("AMOUNT");
  return { ...p.data, amount: p.data.amount };
}

function parseReceipt(file?: Upload | null): { name: string; mime: string; b64: string } | null {
  if (!file) return null;
  const chk = checkFile(file.name, file.bytes);
  if (!chk.ok) throw new PortalError(chk.code);
  if (!chk.inline) throw new PortalError("FILE_TYPE"); // receipts are pictures or PDF
  return { name: file.name.slice(-200), mime: chk.mime, b64: Buffer.from(file.bytes).toString("base64") };
}

async function assertPayer(userId: string, current?: string) {
  if (!isUuid(userId)) throw new PortalError("PAYER");
  if (userId === current) return; // may have been deactivated since
  const db = await getDb();
  const rows = await db.query("select 1 from users where id = $1 and role in ('worker','admin') and active", [userId]);
  if (!rows[0]) throw new PortalError("PAYER");
}

/** Labour must name a worker of the job other than the payer; any other type has no receiver. */
async function receiverOf(d: { type: string; receivedBy: string }, jobId: string, paidBy: string, current?: string | null): Promise<string | null> {
  if (d.type !== "labour") return null;
  if (!isUuid(d.receivedBy) || d.receivedBy === paidBy) throw new PortalError("LABOUR_WORKER");
  if (d.receivedBy === current) return current; // may have left the job since
  const db = await getDb();
  const rows = await db.query("select 1 from job_workers where job_id = $1 and user_id = $2", [jobId, d.receivedBy]);
  if (!rows[0]) throw new PortalError("LABOUR_WORKER");
  return d.receivedBy;
}

/**
 * An admin's expense counts at once. A worker can only add one to a job they work on, always under their own name;
 * it waits for an admin's confirmation, and every active admin is notified.
 */
export async function addExpense(actor: Actor, jobId: string, input: ExpenseInput, file?: Upload | null): Promise<string> {
  assertStaff(actor);
  if (!isUuid(jobId)) throw new PortalError("NOT_FOUND");
  const d = parseExpense(input);
  const receipt = parseReceipt(file);
  const admin = actor.role === "admin";
  const paidBy = admin ? d.paidBy : actor.id;
  if (admin) await assertPayer(paidBy);
  const receivedBy = await receiverOf(d, jobId, paidBy);
  const db = await getDb();
  const rows = await db.query<{ id: string }>(
    `with e as (
       insert into job_expenses (job_id, what, amount, spent_on, paid_by, confirmed, created_by, type, received_by)
       select j.id, $2::text, $3::bigint, $4::date, $5::uuid, $6::boolean, $7::uuid, $11::text, $12::uuid from jobs j
        where j.id = $1 and ($6::boolean or exists (select 1 from job_workers w where w.job_id = j.id and w.user_id = $7::uuid))
       returning id, job_id
     ), r as (
       insert into job_receipts (expense_id, filename, mime, data) select e.id, $8::text, $9::text, decode($10::text, 'base64') from e where $8::text is not null
     ), n as (
       insert into notifications (user_id, kind, job_id, actor_id, expense_id)
       select u.id, 'expense', e.job_id, $7::uuid, e.id from e, users u where not $6::boolean and u.role = 'admin' and u.active
     ) select id from e`,
    [jobId, d.what, d.amount, d.date, paidBy, admin, actor.id, receipt?.name ?? null, receipt?.mime ?? null, receipt?.b64 ?? null, d.type, receivedBy],
  );
  if (!rows[0]) throw new PortalError(admin ? "NOT_FOUND" : "FORBIDDEN");
  return rows[0].id;
}

/** Workers may change or delete their own expense only while it waits. The condition is part of the write itself. */
const editable = (actor: Actor) => (actor.role === "admin" ? "true" : "(not e.confirmed and e.paid_by = $2::uuid)");

export async function updateExpense(actor: Actor, id: string, input: ExpenseInput, opts: { file?: Upload | null; removeReceipt?: boolean } = {}) {
  assertStaff(actor);
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  const d = parseExpense(input);
  const receipt = parseReceipt(opts.file);
  const db = await getDb();
  const [cur] = await db.query("select job_id, paid_by, received_by from job_expenses where id = $1", [id]);
  if (!cur) throw new PortalError("NOT_FOUND");
  if (actor.role !== "admin" && cur.paid_by !== actor.id) throw new PortalError("STALE");
  let paidBy = actor.id;
  if (actor.role === "admin") {
    paidBy = d.paidBy;
    await assertPayer(paidBy, cur.paid_by);
  }
  const receivedBy = await receiverOf(d, cur.job_id, paidBy, cur.received_by);
  const rows = await db.query(
    `with e as (
       update job_expenses e set what = $3, amount = $4::bigint, spent_on = $5::date, paid_by = $6::uuid, type = $11::text, received_by = $12::uuid
        where e.id = $1 and $2::uuid is not null and ${editable(actor)} returning e.id
     ), r as (
       insert into job_receipts (expense_id, filename, mime, data) select e.id, $7::text, $8::text, decode($9::text, 'base64') from e where $7::text is not null
       on conflict (expense_id) do update set filename = excluded.filename, mime = excluded.mime, data = excluded.data
     ), x as (
       delete from job_receipts where $10::boolean and $7::text is null and expense_id in (select id from e)
     ) select id from e`,
    [id, actor.id, d.what, d.amount, d.date, paidBy, receipt?.name ?? null, receipt?.mime ?? null, receipt?.b64 ?? null, !!opts.removeReceipt, d.type, receivedBy],
  );
  if (!rows[0]) throw new PortalError("STALE");
}

export async function deleteExpense(actor: Actor, id: string) {
  assertStaff(actor);
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  const rows = await db.query(`delete from job_expenses e where e.id = $1 and $2::uuid is not null and ${editable(actor)} returning e.id`, [id, actor.id]);
  if (!rows[0]) throw new PortalError("STALE");
}

/** Confirms exactly what the admin saw: if a worker changed the amount or the labour receiver meanwhile, that line is left waiting and STALE is reported. */
export async function confirmExpenses(actor: Actor, jobId: string, seen: { id: string; amount: number; receivedBy?: string | null }[]) {
  assertAdmin(actor);
  if (!isUuid(jobId) || !seen.length || seen.some((s) => !isUuid(s.id) || (s.receivedBy && !isUuid(s.receivedBy)) || !Number.isSafeInteger(s.amount))) throw new PortalError("VALIDATION");
  const db = await getDb();
  const rows = await db.query(
    `update job_expenses e set confirmed = true from unnest($2::uuid[], $3::bigint[], $4::uuid[]) as s(id, amount, received_by)
      where e.id = s.id and e.amount = s.amount and e.received_by is not distinct from s.received_by and e.job_id = $1 returning e.id`,
    [jobId, seen.map((s) => s.id), seen.map((s) => s.amount), seen.map((s) => s.receivedBy || null)],
  );
  if (rows.length !== seen.length) throw new PortalError("STALE");
}

/** A receipt opens only for admins and for the person who paid. */
export async function getReceipt(actor: Actor, expenseId: string): Promise<{ filename: string; mime: string; data: Buffer; inline: boolean } | null> {
  if (!isUuid(expenseId) || (actor.role !== "admin" && actor.role !== "worker")) return null;
  const db = await getDb();
  const [r] = await db.query(
    `select r.filename, r.mime, encode(r.data, 'base64') as b64 from job_receipts r join job_expenses e on e.id = r.expense_id
      where e.id = $1 and ($2::text = 'admin' or e.paid_by = $3::uuid)`,
    [expenseId, actor.role, actor.id],
  );
  return r ? { filename: r.filename, mime: r.mime, data: Buffer.from(r.b64, "base64"), inline: true } : null;
}

/* ---------------- end of the job and payments ---------------- */

/** The admin enters what the customer paid and who received that money; the job becomes done. Calling it again corrects the price. */
export async function finishJob(actor: Actor, jobId: string, price: number | null, receivedBy: string) {
  assertAdmin(actor);
  if (!isUuid(jobId)) throw new PortalError("NOT_FOUND");
  if (price === null || !Number.isSafeInteger(price) || price <= 0) throw new PortalError("AMOUNT");
  const db = await getDb();
  const [cur] = await db.query("select price_to from jobs where id = $1", [jobId]);
  if (!cur) throw new PortalError("NOT_FOUND");
  await assertPayer(receivedBy, cur.price_to);
  const rows = await db.query(
    `with j as (
       update jobs set price_centimes = $2::bigint, price_to = $3::uuid, status = 'done', open = false, updated_at = now()
        where id = $1 and exists (select 1 from job_workers w where w.job_id = $1) returning id
     ), a as (delete from job_applications where job_id in (select id from j))
     select id from j`,
    [jobId, price, receivedBy],
  );
  if (!rows[0]) throw new PortalError("NO_WORKER_START");
}

/** The person handing over the money must be named; it is added to what they are owed. */
export async function addPayment(actor: Actor, jobId: string, userId: string, amount: number | null, date: string, paidFrom: string) {
  assertAdmin(actor);
  if (!isUuid(jobId) || !isUuid(userId)) throw new PortalError("NOT_FOUND");
  if (!validDate(date)) throw new PortalError("VALIDATION");
  if (amount === null || !Number.isSafeInteger(amount) || amount <= 0) throw new PortalError("AMOUNT");
  if (paidFrom === userId) throw new PortalError("PAYER");
  await assertPayer(paidFrom);
  const row = (await loadAccounts([jobId])).get(jobId)?.rows.find((r) => r.id === userId);
  if (!row) throw new PortalError("NOT_FOUND");
  if (amount > row.owed) throw new PortalError("OVERPAY");
  const db = await getDb();
  // refuse if another payment to this person was recorded since the check above (double click, two admins)
  const rows = await db.query(
    `insert into job_payments (job_id, user_id, amount, paid_on, created_by, paid_from)
     select $1::uuid, $2::uuid, $3::bigint, $4::date, $5::uuid, $7::uuid
      where (select coalesce(sum(amount), 0) from job_payments where job_id = $1::uuid and user_id = $2::uuid) = $6::bigint
     returning id`,
    [jobId, userId, amount, date, actor.id, row.received, paidFrom],
  );
  if (!rows[0]) throw new PortalError("STALE");
}

export async function deletePayment(actor: Actor, id: string) {
  assertAdmin(actor);
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  await db.query("delete from job_payments where id = $1", [id]);
}
