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
  /** waiting: an admin must confirm it · unpaid: counted, the payer has not got it back · requested: the payer pressed "cash it" · returned: paid back */
  state: "waiting" | "unpaid" | "requested" | "returned";
  /** who paid it back: a name, or null for the company vault; undefined when an ordinary payment covered it */
  returnedBy?: string | null;
};
export type Payment = { id: string; userId: string; name: string; /** null: the company vault */ fromName: string | null; amount: number; date: string; /** the expense it pays back */ expense: string | null };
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
  exists (select 1 from job_receipts r where r.expense_id = e.id) as has_receipt, e.cash_requested_at is not null as requested, b.id is not null as returned, c.full_name as returned_by`;
const EXPENSE_FROM = "job_expenses e join users u on u.id = e.paid_by left join job_payments b on b.expense_id = e.id left join users c on c.id = b.paid_from";
const mapExpense = (r: any, settled: string[]): Expense => ({
  state: !r.confirmed ? "waiting" : r.returned ? "returned" : r.requested ? "requested" : settled.includes(r.id) ? "returned" : "unpaid", returnedBy: r.returned ? r.returned_by : undefined,
  id: r.id, type: r.type, what: r.what, amount: Number(r.amount), date: r.spent_on, paidBy: r.paid_by, paidByName: r.full_name, receivedBy: r.received_by, receivedByName: r.receiver, confirmed: r.confirmed, hasReceipt: r.has_receipt,
});

/** SQL: what the company vault holds. A price or payment that names nobody went into it or came out of it. */
const VAULT_SUM = `((select coalesce(sum(price_centimes), 0) from jobs where price_to is null) - (select coalesce(sum(amount), 0) from job_payments where paid_from is null) + (select coalesce(sum(amount), 0) from vault_moves))`;

/** Internal: the accounts of several jobs at once. Never return this to a worker as is. */
async function loadAccounts(jobIds: string[]): Promise<Map<string, Account>> {
  const db = await getDb();
  const [jobs, workers, paid, received, advances, gave, open] = await Promise.all([
    db.query("select j.id, j.price_centimes::text as price, c.id as collector_id, c.full_name as collector from jobs j left join users c on c.id = j.price_to where j.id = any($1::uuid[])", [jobIds]),
    db.query("select w.job_id, u.id, u.full_name, w.share_bp from job_workers w join users u on u.id = w.user_id where w.job_id = any($1::uuid[]) order by u.full_name", [jobIds]),
    db.query("select e.job_id, u.id, u.full_name, sum(e.amount)::text as amount from job_expenses e join users u on u.id = e.paid_by where e.confirmed and e.job_id = any($1::uuid[]) group by e.job_id, u.id order by u.full_name", [jobIds]),
    db.query("select p.job_id, u.id, u.full_name, sum(p.amount)::text as amount from job_payments p join users u on u.id = p.user_id where p.job_id = any($1::uuid[]) group by p.job_id, u.id order by u.full_name", [jobIds]),
    db.query("select e.job_id, u.id, u.full_name, sum(e.amount)::text as amount from job_expenses e join users u on u.id = e.received_by where e.confirmed and e.job_id = any($1::uuid[]) group by e.job_id, u.id order by u.full_name", [jobIds]),
    db.query("select p.job_id, u.id, u.full_name, sum(p.amount)::text as amount from job_payments p join users u on u.id = p.paid_from where p.job_id = any($1::uuid[]) group by p.job_id, u.id order by u.full_name", [jobIds]),
    db.query("select e.job_id, e.id, e.paid_by, e.amount::text as amount from job_expenses e where e.confirmed and e.job_id = any($1::uuid[]) and not exists (select 1 from job_payments p where p.expense_id = e.id) order by e.spent_on, e.created_at, e.id", [jobIds]),
  ]);
  const of = (rows: any[], jobId: string) => rows.filter((r) => r.job_id === jobId).map((r) => ({ id: r.id, name: r.full_name, amount: Number(r.amount), share: r.share_bp }));
  return new Map(jobs.map((j) => {
    const input: AccountInput = { price: j.price === null ? null : Number(j.price), workers: of(workers, j.id), paid: of(paid, j.id), received: of(received, j.id), advances: of(advances, j.id), gave: of(gave, j.id), open: open.filter((e) => e.job_id === j.id).map((e) => ({ expense: e.id, id: e.paid_by, amount: Number(e.amount) })), collector: j.collector_id ? { id: j.collector_id, name: j.collector } : null };
    return [j.id, computeAccount(input)];
  }));
}

export async function getJobMoney(actor: Actor, jobId: string): Promise<{ account: Account; expenses: Expense[]; payments: Payment[] }> {
  assertAdmin(actor);
  if (!isUuid(jobId)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  const [accounts, expenses, payments] = await Promise.all([
    loadAccounts([jobId]),
    db.query(`select ${EXPENSE_COLS} from ${EXPENSE_FROM} where e.job_id = $1 order by e.spent_on, e.created_at`, [jobId]),
    db.query("select p.id, p.user_id, u.full_name, p.amount::text as amount, p.paid_on::text as paid_on, g.full_name as giver, x.what from job_payments p join users u on u.id = p.user_id left join users g on g.id = p.paid_from left join job_expenses x on x.id = p.expense_id where p.job_id = $1 order by p.paid_on, p.created_at", [jobId]),
  ]);
  const account = accounts.get(jobId);
  if (!account) throw new PortalError("NOT_FOUND");
  return {
    account,
    expenses: expenses.map((e) => mapExpense(e, account.settled)),
    payments: payments.map((p) => ({ id: p.id, userId: p.user_id, name: p.full_name, fromName: p.giver, amount: Number(p.amount), date: p.paid_on, expense: p.what })),
  };
}

/** What a worker may know: what they paid (expenses and payments handed over), what they received (labour included) and what they are still owed. */
export type MyMoney = { paid: number; received: number; collected: number; owed: number };

export async function getMyExpenses(actor: Actor, jobId: string): Promise<Expense[]> {
  if (!isUuid(jobId)) return [];
  const db = await getDb();
  const [rows, accounts] = await Promise.all([
    db.query(`select ${EXPENSE_COLS} from ${EXPENSE_FROM} where e.job_id = $1 and e.paid_by = $2 order by e.spent_on, e.created_at`, [jobId, actor.id]),
    loadAccounts([jobId]),
  ]);
  return rows.map((r) => mapExpense(r, accounts.get(jobId)?.settled ?? []));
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

export type PersonBalance = { id: string; name: string; role: "admin" | "worker"; active: boolean; balance: number; /** money handed to the vault (+) or taken from it (−) outside a job */ vault: number; jobs: { id: string; title: string; status: JobStatus; owed: number }[] };

/**
 * One balance per admin and worker: what they are owed over all their jobs, negative when they received more than their due.
 * It is the sum of the job accounts and of what they put into or took from the company vault, so unconfirmed expenses are left out and payments already made are deducted.
 * A worker gets their own row only.
 */
export async function getBalances(actor: Actor): Promise<PersonBalance[]> {
  assertStaff(actor);
  const db = await getDb();
  const [people, jobs, moves] = await Promise.all([
    actor.role === "admin"
      ? db.query("select id, full_name, role, active from users where role in ('admin','worker') order by full_name")
      : db.query("select id, full_name, role, active from users where id = $1", [actor.id]),
    db.query("select id, title, status from jobs order by created_at desc"),
    db.query("select user_id, sum(amount)::text as amount from vault_moves where user_id is not null group by user_id"),
  ]);
  const accounts = await loadAccounts(jobs.map((j) => j.id));
  return people
    .map((p) => {
      const vault = Number(moves.find((m) => m.user_id === p.id)?.amount ?? 0);
      const mine = jobs.flatMap((j) => {
        const r = accounts.get(j.id)?.rows.find((x) => x.id === p.id);
        return r && (r.owed || r.paid || r.received || r.advance || r.gave || r.collected) ? [{ id: j.id, title: j.title, status: j.status, owed: r.owed }] : [];
      });
      return { id: p.id, name: p.full_name, role: p.role, active: p.active, balance: vault + mine.reduce((n, j) => n + j.owed, 0), vault, jobs: mine };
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
      `select j.id, (select count(*)::int from job_expenses e where e.job_id = j.id and (not e.confirmed or e.cash_requested_at is not null)) as waiting,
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

/** The value a form sends when money comes from, or goes to, the company vault instead of a person. */
export const VAULT = "vault";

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

/** Workers may change or delete their own expense only while it waits, and nobody once it was paid back. The condition is part of the write itself. */
const editable = (actor: Actor) => `not exists (select 1 from job_payments b where b.expense_id = e.id) and ${actor.role === "admin" ? "true" : "(not e.confirmed and e.paid_by = $2::uuid)"}`;

/** Explains a refused change: the expense was paid back, or something else changed meanwhile. */
async function refused(id: string): Promise<PortalError> {
  const db = await getDb();
  const rows = await db.query("select 1 from job_payments where expense_id = $1", [id]);
  return new PortalError(rows[0] ? "PAID_BACK" : "STALE");
}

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
       update job_expenses e set what = $3, amount = $4::bigint, spent_on = $5::date, paid_by = $6::uuid, type = $11::text, received_by = $12::uuid,
               cash_requested_at = case when e.amount = $4::bigint and e.paid_by = $6::uuid then e.cash_requested_at end
        where e.id = $1 and $2::uuid is not null and ${editable(actor)} returning e.id
     ), r as (
       insert into job_receipts (expense_id, filename, mime, data) select e.id, $7::text, $8::text, decode($9::text, 'base64') from e where $7::text is not null
       on conflict (expense_id) do update set filename = excluded.filename, mime = excluded.mime, data = excluded.data
     ), x as (
       delete from job_receipts where $10::boolean and $7::text is null and expense_id in (select id from e)
     ) select id from e`,
    [id, actor.id, d.what, d.amount, d.date, paidBy, receipt?.name ?? null, receipt?.mime ?? null, receipt?.b64 ?? null, !!opts.removeReceipt, d.type, receivedBy],
  );
  if (!rows[0]) throw await refused(id);
}

export async function deleteExpense(actor: Actor, id: string) {
  assertStaff(actor);
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  const rows = await db.query(`delete from job_expenses e where e.id = $1 and $2::uuid is not null and ${editable(actor)} returning e.id`, [id, actor.id]);
  if (!rows[0]) throw await refused(id);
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

/** The admin enters what the customer paid and who received that money (a person or the vault); the job becomes done. Calling it again corrects the price. */
export async function finishJob(actor: Actor, jobId: string, price: number | null, receivedBy: string) {
  assertAdmin(actor);
  if (!isUuid(jobId)) throw new PortalError("NOT_FOUND");
  if (price === null || !Number.isSafeInteger(price) || price <= 0) throw new PortalError("AMOUNT");
  const db = await getDb();
  const [cur] = await db.query("select price_to from jobs where id = $1", [jobId]);
  if (!cur) throw new PortalError("NOT_FOUND");
  if (receivedBy !== VAULT) await assertPayer(receivedBy, cur.price_to);
  const rows = await db.query(
    `with j as (
       update jobs set price_centimes = $2::bigint, price_to = $3::uuid, status = 'done', open = false, updated_at = now()
        where id = $1 and exists (select 1 from job_workers w where w.job_id = $1) returning id
     ), a as (delete from job_applications where job_id in (select id from j))
     select id from j`,
    [jobId, price, receivedBy === VAULT ? null : receivedBy],
  );
  if (!rows[0]) throw new PortalError("NO_WORKER_START");
}

/**
 * The person handing over the money must be named, and it is added to what they are owed; or it comes from the vault.
 * Expenses are not paid here: they stay on the payer's balance until the payer asks for them with "cash it".
 */
export async function addPayment(actor: Actor, jobId: string, userId: string, amount: number | null, date: string, paidFrom: string) {
  assertAdmin(actor);
  if (!isUuid(jobId) || !isUuid(userId)) throw new PortalError("NOT_FOUND");
  if (!validDate(date)) throw new PortalError("VALIDATION");
  if (amount === null || !Number.isSafeInteger(amount) || amount <= 0) throw new PortalError("AMOUNT");
  if (paidFrom === userId) throw new PortalError("PAYER");
  const from = paidFrom === VAULT ? null : paidFrom;
  if (from) await assertPayer(from);
  else if (paidFrom !== VAULT) throw new PortalError("PAYER");
  const row = (await loadAccounts([jobId])).get(jobId)?.rows.find((r) => r.id === userId);
  if (!row) throw new PortalError("NOT_FOUND");
  if (amount > row.payable) throw new PortalError("OVERPAY");
  if (!from) await assertVault(amount);
  const db = await getDb();
  // refuse if another payment to this person was recorded since the check above (double click, two admins)
  const rows = await db.query(
    `insert into job_payments (job_id, user_id, amount, paid_on, created_by, paid_from)
     select $1::uuid, $2::uuid, $3::bigint, $4::date, $5::uuid, $7::uuid
      where (select coalesce(sum(amount), 0) from job_payments where job_id = $1::uuid and user_id = $2::uuid) = $6::bigint
        and ($7::uuid is not null or ${VAULT_SUM} >= $3::bigint)
     returning id`,
    [jobId, userId, amount, date, actor.id, row.received, from],
  );
  if (!rows[0]) throw new PortalError("STALE");
}

/** Deleting a payment that gave an expense back makes that expense unpaid again. */
export async function deletePayment(actor: Actor, id: string) {
  assertAdmin(actor);
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  await db.query("delete from job_payments where id = $1", [id]);
}

/* ---------------- "cash it": the payer asks for an expense back ---------------- */

/** Pressed by the person who paid a confirmed expense, worker or admin. The other active admins are notified. */
export async function requestCash(actor: Actor, expenseId: string) {
  assertStaff(actor);
  if (!isUuid(expenseId)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  const [cur] = await db.query("select job_id, paid_by from job_expenses where id = $1", [expenseId]);
  if (!cur) throw new PortalError("NOT_FOUND");
  if (cur.paid_by !== actor.id) throw new PortalError("FORBIDDEN");
  if ((await loadAccounts([cur.job_id])).get(cur.job_id)?.settled.includes(expenseId)) throw new PortalError("PAID_BACK");
  const rows = await db.query(
    `with e as (
       update job_expenses e set cash_requested_at = now()
        where e.id = $1 and e.paid_by = $2::uuid and e.confirmed and e.cash_requested_at is null and not exists (select 1 from job_payments b where b.expense_id = e.id) returning id, job_id
     ), old as (
       delete from notifications where kind = 'cash_request' and expense_id in (select id from e)
     ), n as (
       insert into notifications (user_id, kind, job_id, actor_id, expense_id)
       select u.id, 'cash_request', e.job_id, $2::uuid, e.id from e, users u where u.role = 'admin' and u.active and u.id <> $2::uuid
     ) select id from e`,
    [expenseId, actor.id],
  );
  if (!rows[0]) throw await refused(expenseId);
}

/**
 * An admin accepts a "cash it" request and names where the money comes from: the company vault, or their own pocket,
 * which adds it to their balance. `seen` is the amount on the admin's screen. Only then does it leave the payer's balance.
 */
export async function payCash(actor: Actor, expenseId: string, seen: number, source: string) {
  assertAdmin(actor);
  if (!isUuid(expenseId)) throw new PortalError("NOT_FOUND");
  if (source !== VAULT && source !== "own") throw new PortalError("CASH_SOURCE");
  const db = await getDb();
  const [cur] = await db.query("select job_id, paid_by from job_expenses where id = $1", [expenseId]);
  if (!cur) throw new PortalError("NOT_FOUND");
  if (source === "own" && cur.paid_by === actor.id) throw new PortalError("CASH_SOURCE");
  if ((await loadAccounts([cur.job_id])).get(cur.job_id)?.settled.includes(expenseId)) throw new PortalError("PAID_BACK");
  if (!Number.isSafeInteger(seen)) throw new PortalError("VALIDATION");
  if (source === VAULT) await assertVault(seen);
  const rows = await db.query(
    `with e as (
       update job_expenses e set cash_requested_at = null
        where e.id = $1 and e.amount = $2::bigint and e.paid_by = $5::uuid and e.confirmed and e.cash_requested_at is not null
          and ($4::uuid is not null or ${VAULT_SUM} >= $2::bigint)
       returning id, job_id, paid_by, amount
     ), p as (
       insert into job_payments (job_id, user_id, amount, paid_on, created_by, paid_from, expense_id)
       select job_id, paid_by, amount, (now() at time zone 'Africa/Algiers')::date, $3::uuid, $4::uuid, id from e
     ), n as (
       insert into notifications (user_id, kind, job_id, actor_id, expense_id) select paid_by, 'cash_paid', job_id, $3::uuid, id from e where paid_by <> $3::uuid
     ) select id from e`,
    [expenseId, seen, actor.id, source === "own" ? actor.id : null, cur.paid_by],
  );
  if (!rows[0]) throw await refused(expenseId);
}

/** The amount stays on the payer's balance; they are told and may ask again. */
export async function declineCash(actor: Actor, expenseId: string) {
  assertAdmin(actor);
  if (!isUuid(expenseId)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  const rows = await db.query(
    `with e as (
       update job_expenses set cash_requested_at = null where id = $1 and cash_requested_at is not null returning id, job_id, paid_by
     ), n as (
       insert into notifications (user_id, kind, job_id, actor_id, expense_id) select paid_by, 'cash_declined', job_id, $2::uuid, id from e where paid_by <> $2::uuid
     ) select id from e`,
    [expenseId, actor.id],
  );
  if (!rows[0]) throw await refused(expenseId);
}

/* ---------------- the company vault (admins only) ---------------- */

async function assertVault(amount: number) {
  const db = await getDb();
  const [r] = await db.query(`select ${VAULT_SUM}::text as total`);
  if (Number(r.total) < amount) throw new PortalError("VAULT_EMPTY");
}

export type VaultLine = { id: string; kind: "price" | "payment" | "move"; jobId: string | null; title: string; person: string | null; amount: number; date: string };

/** What the vault holds and its latest movements: customers' prices paid into it, payments out of it, and money moved by hand. */
export async function getVault(actor: Actor): Promise<{ total: number; lines: VaultLine[] }> {
  assertAdmin(actor);
  const db = await getDb();
  const [[sum], lines] = await Promise.all([
    db.query(`select ${VAULT_SUM}::text as total`),
    db.query(
      `select id, kind, job_id, title, person, amount::text as amount, day::text as day from (
         select j.id, 'price' as kind, j.id as job_id, j.title, null::text as person, j.price_centimes as amount, (j.updated_at at time zone 'Africa/Algiers')::date as day, j.updated_at as at from jobs j where j.price_to is null and j.price_centimes is not null
         union all select p.id, 'payment', p.job_id, j.title, u.full_name, -p.amount, p.paid_on, p.created_at from job_payments p join jobs j on j.id = p.job_id join users u on u.id = p.user_id where p.paid_from is null
         union all select m.id, 'move', null::uuid, m.note, u.full_name, m.amount, m.moved_on, m.created_at from vault_moves m left join users u on u.id = m.user_id
       ) t order by day desc, at desc limit 100`,
    ),
  ]);
  return { total: Number(sum.total), lines: lines.map((r) => ({ id: r.id, kind: r.kind, jobId: r.job_id, title: r.title, person: r.person, amount: Number(r.amount), date: r.day })) };
}

/** Puts money into the vault or takes it out. When a person is named, it is added to or deducted from their balance. */
export async function moveVault(actor: Actor, input: { direction: string; amount: number | null; userId: string; note: string; date: string }) {
  assertAdmin(actor);
  const { amount, direction, date } = input;
  if (amount === null || !Number.isSafeInteger(amount) || amount <= 0) throw new PortalError("AMOUNT");
  if ((direction !== "in" && direction !== "out") || !validDate(date) || input.note.length > 200) throw new PortalError("VALIDATION");
  if (input.userId) await assertPayer(input.userId);
  if (direction === "out") await assertVault(amount);
  const db = await getDb();
  const rows = await db.query(
    `insert into vault_moves (amount, user_id, note, moved_on, created_by)
     select $1::bigint, $2::uuid, $3::text, $4::date, $5::uuid where $1::bigint > 0 or ${VAULT_SUM} + $1::bigint >= 0 returning id`,
    [direction === "in" ? amount : -amount, input.userId || null, input.note.trim(), date, actor.id],
  );
  if (!rows[0]) throw new PortalError("VAULT_EMPTY");
}

export async function deleteVaultMove(actor: Actor, id: string) {
  assertAdmin(actor);
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  await db.query("delete from vault_moves where id = $1", [id]);
}
