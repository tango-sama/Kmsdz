import "server-only";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getGrantIds, setGrants } from "./grants";
import { assertAdmin, isUuid, JOB_PRIORITIES, JOB_STATUSES, PortalError, visibleSql, type Actor, type JobPriority, type JobStatus } from "./types";

export type Job = {
  id: string; title: string; description: string; location: string; client: string;
  status: JobStatus; priority: JobPriority; startDate: string | null; dueDate: string | null;
  audience: "all" | "selected"; createdAt: Date; updatedAt: Date; fileCount: number;
  open: boolean; workers: JobWorker[];
};
/** Percentages are deliberately absent: they are only returned to admins (see getJobShares and job-money.ts). */
export type JobWorker = { id: string; fullName: string };

const date = z.string().trim().refine((v) => v === "" || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))));
const jobSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(4000).default(""),
  location: z.string().trim().max(120).default(""),
  client: z.string().trim().max(120).default(""),
  status: z.enum(JOB_STATUSES).default("new"),
  priority: z.enum(JOB_PRIORITIES).default("normal"),
  startDate: date.default(""),
  dueDate: date.default(""),
  audience: z.enum(["all", "selected"]).default("all"),
  userIds: z.array(z.string()).default([]),
  open: z.boolean().default(false),
  // share of the profit in basis points: 60% = 6000
  workers: z.array(z.object({ id: z.string().refine(isUuid), share: z.number() })).default([]),
});
export type JobInput = z.input<typeof jobSchema>;

const COLS = `j.id, j.title, j.description, j.location, j.client, j.status, j.priority, j.start_date::text as start_date,
  j.due_date::text as due_date, j.audience, j.created_at, j.updated_at,
  (select count(*)::int from files f where f.job_id = j.id) as file_count, j.open,
  coalesce((select json_agg(json_build_object('id', u.id, 'fullName', u.full_name) order by u.full_name)
              from job_workers w join users u on u.id = w.user_id where w.job_id = j.id), '[]'::json) as workers`;

const map = (r: any): Job => ({
  id: r.id, title: r.title, description: r.description, location: r.location, client: r.client, status: r.status, priority: r.priority,
  startDate: r.start_date, dueDate: r.due_date, audience: r.audience, createdAt: new Date(r.created_at), updatedAt: new Date(r.updated_at), fileCount: r.file_count,
  open: r.open, workers: r.workers,
});

export async function listJobs(actor: Actor, opts: { status?: string; limit?: number } = {}): Promise<Job[]> {
  const db = await getDb();
  const vis = visibleSql(actor, "job", "j", 1);
  const params: unknown[] = [...vis.params];
  let where = vis.sql;
  if (opts.status && (JOB_STATUSES as readonly string[]).includes(opts.status)) {
    params.push(opts.status);
    where += ` and j.status = $${params.length}`;
  }
  const limit = Math.min(opts.limit ?? 200, 500);
  const rows = await db.query(
    `select ${COLS} from jobs j where ${where}
      order by (j.status = 'done') asc,
               case j.priority when 'urgent' then 0 when 'high' then 1 else 2 end,
               j.due_date asc nulls last, j.created_at desc
      limit ${limit}`,
    params,
  );
  return rows.map(map);
}

/** Returns null when the job does not exist OR is hidden from this worker (callers answer 404 either way). */
export async function getJob(actor: Actor, id: string): Promise<Job | null> {
  if (!isUuid(id)) return null;
  const db = await getDb();
  const vis = visibleSql(actor, "job", "j", 2);
  const rows = await db.query(`select ${COLS} from jobs j where j.id = $1 and ${vis.sql}`, [id, ...vis.params]);
  return rows[0] ? map(rows[0]) : null;
}

export async function getJobAudience(actor: Actor, id: string): Promise<string[]> {
  assertAdmin(actor);
  return getGrantIds("job", id);
}

/** Admin only: each worker's percentage, in basis points. */
export async function getJobShares(actor: Actor, id: string): Promise<{ id: string; fullName: string; share: number }[]> {
  assertAdmin(actor);
  const db = await getDb();
  const rows = await db.query(
    "select u.id, u.full_name, w.share_bp from job_workers w join users u on u.id = w.user_id where w.job_id = $1 order by u.full_name",
    [id],
  );
  return rows.map((r) => ({ id: r.id, fullName: r.full_name, share: r.share_bp }));
}

/** The rules for who is on a job: at least one worker, unless it is open for applications and has not started. */
async function parseJob(input: JobInput, jobId: string | null) {
  const p = jobSchema.safeParse(input);
  if (!p.success) throw new PortalError("VALIDATION");
  const d = p.data;
  const ids = d.workers.map((w) => w.id);
  if (d.workers.some((w) => !Number.isInteger(w.share) || w.share < 1 || w.share > 10000)) throw new PortalError("SHARE");
  if (d.workers.reduce((a, w) => a + w.share, 0) > 10000) throw new PortalError("SHARE_TOTAL");
  if (!ids.length) {
    if (!d.open) throw new PortalError("NO_WORKER");
    if (d.status === "in_progress" || d.status === "done") throw new PortalError("NO_WORKER_START");
  } else {
    // active workers only; someone already on the job may stay after being deactivated
    const db = await getDb();
    const [{ c }] = await db.query<{ c: number }>(
      `select count(*)::int as c from users u where u.id = any($1::uuid[]) and u.role = 'worker'
          and (u.active or exists (select 1 from job_workers w where w.user_id = u.id and w.job_id = $2::uuid))`,
      [ids, jobId],
    );
    if (c !== ids.length) throw new PortalError("VALIDATION");
  }
  return { ...d, open: d.open && d.status !== "done", ids, shares: d.workers.map((w) => w.share) };
}

export async function createJob(actor: Actor, input: JobInput): Promise<string> {
  assertAdmin(actor);
  const d = await parseJob(input, null);
  const db = await getDb();
  // one statement, so a job can never be saved without its workers
  const [row] = await db.query<{ id: string }>(
    `with j as (
       insert into jobs (title, description, location, client, status, priority, start_date, due_date, audience, created_by, open)
       values ($1,$2,$3,$4,$5,$6,nullif($7,'')::date,nullif($8,'')::date,$9,$10,$11) returning id
     ), w as (
       insert into job_workers (job_id, user_id, share_bp)
       select j.id, x.id, x.share from j, unnest($12::uuid[], $13::int[]) as x(id, share)
     ), n as (
       insert into notifications (user_id, kind, job_id, actor_id) select x.id, 'job_added', j.id, $10::uuid from j, unnest($12::uuid[]) as x(id)
     ) select id from j`,
    [d.title, d.description, d.location, d.client, d.status, d.priority, d.startDate, d.dueDate, d.audience, actor.id, d.open, d.ids, d.shares],
  );
  await setGrants("job", row.id, d.audience, d.userIds);
  return row.id;
}

export async function updateJob(actor: Actor, id: string, input: JobInput) {
  assertAdmin(actor);
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  const d = await parseJob(input, id);
  const db = await getDb();
  // every part sees the workers as they were before the statement, so only newly added workers are notified
  const rows = await db.query(
    `with j as (
       update jobs set title=$2, description=$3, location=$4, client=$5, status=$6, priority=$7,
              start_date=nullif($8,'')::date, due_date=nullif($9,'')::date, audience=$10, open=$11, updated_at=now()
        where id=$1 returning id
     ), x as (
       select j.id as job_id, v.id, v.share from j, unnest($12::uuid[], $13::int[]) as v(id, share)
     ), gone as (
       delete from job_workers where job_id = $1 and user_id <> all($12::uuid[])
     ), kept as (
       insert into job_workers (job_id, user_id, share_bp) select job_id, id, share from x
       on conflict (job_id, user_id) do update set share_bp = excluded.share_bp
     ), told as (
       insert into notifications (user_id, kind, job_id, actor_id)
       select x.id, case when exists (select 1 from job_applications a where a.job_id = x.job_id and a.user_id = x.id) then 'app_accepted' else 'job_added' end, x.job_id, $14::uuid
         from x where not exists (select 1 from job_workers w where w.job_id = x.job_id and w.user_id = x.id)
     ), apps as (
       delete from job_applications where job_id = $1 and (user_id = any($12::uuid[]) or $6::text = 'done')
     ), untold as (
       delete from notifications where job_id = $1 and kind in ('job_added','app_accepted') and user_id <> all($12::uuid[])
     ) select id from j`,
    [id, d.title, d.description, d.location, d.client, d.status, d.priority, d.startDate, d.dueDate, d.audience, d.open, d.ids, d.shares, actor.id],
  );
  if (!rows[0]) throw new PortalError("NOT_FOUND");
  await setGrants("job", id, d.audience, d.userIds);
}

/** Adds one worker with a percentage: from the quick-add buttons, or by accepting an application. */
export async function addWorker(actor: Actor, id: string, userId: string, share: number) {
  assertAdmin(actor);
  if (!isUuid(id) || !isUuid(userId)) throw new PortalError("NOT_FOUND");
  if (!Number.isInteger(share) || share < 1 || share > 10000) throw new PortalError("SHARE");
  const db = await getDb();
  const [r] = await db.query<{ job: boolean; worker: boolean; total: number; added: number }>(
    `with t as (select coalesce(sum(share_bp), 0)::int as total from job_workers where job_id = $1),
     ok as (
       select j.id as job_id, u.id as user_id from jobs j, users u, t
        where j.id = $1 and u.id = $2 and u.role = 'worker' and u.active and t.total + $3::int <= 10000
     ), w as (
       insert into job_workers (job_id, user_id, share_bp) select job_id, user_id, $3::int from ok on conflict do nothing returning user_id
     ), told as (
       insert into notifications (user_id, kind, job_id, actor_id)
       select w.user_id, case when exists (select 1 from job_applications a where a.job_id = $1 and a.user_id = $2) then 'app_accepted' else 'job_added' end, $1, $4::uuid from w
     ), apps as (
       delete from job_applications where job_id = $1 and user_id in (select user_id from w)
     )
     select exists (select 1 from jobs where id = $1) as job, exists (select 1 from users where id = $2 and role = 'worker' and active) as worker,
            t.total, (select count(*)::int from w) as added from t`,
    [id, userId, share, actor.id],
  );
  if (!r.job || !r.worker) throw new PortalError("NOT_FOUND");
  if (!r.added && r.total + share > 10000) throw new PortalError("SHARE_TOTAL");
}

export async function setJobStatus(actor: Actor, id: string, status: string) {
  assertAdmin(actor);
  if (!isUuid(id) || !(JOB_STATUSES as readonly string[]).includes(status)) throw new PortalError("VALIDATION");
  const db = await getDb();
  const [job] = await db.query("select exists (select 1 from job_workers w where w.job_id = j.id) as staffed from jobs j where j.id = $1", [id]);
  if (!job) throw new PortalError("NOT_FOUND");
  if (!job.staffed && (status === "in_progress" || status === "done")) throw new PortalError("NO_WORKER_START");
  await db.query(
    `with a as (delete from job_applications where job_id = $1 and $2::text = 'done')
     update jobs set status = $2, open = open and $2::text <> 'done', updated_at = now() where id = $1`,
    [id, status],
  );
}

export async function deleteJob(actor: Actor, id: string) {
  assertAdmin(actor);
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  const [r] = await db.query("select exists (select 1 from job_expenses where job_id = $1) or exists (select 1 from job_payments where job_id = $1) as money", [id]);
  if (r.money) throw new PortalError("HAS_MONEY"); // the foreign keys refuse it too
  await db.query("delete from jobs where id = $1", [id]); // files linked to it stay (job_id set null)
  await db.query("delete from grants where kind = 'job' and item_id = $1", [id]);
}

/* ---------------- applications ---------------- */

/** A worker asks to join an open job they can see. Every active admin is notified once. */
export async function applyForJob(actor: Actor, id: string) {
  if (actor.role !== "worker") throw new PortalError("FORBIDDEN");
  const job = await getJob(actor, id);
  if (!job) throw new PortalError("NOT_FOUND");
  const db = await getDb();
  const rows = await db.query(
    `with a as (
       insert into job_applications (job_id, user_id)
       select j.id, $2::uuid from jobs j where j.id = $1 and j.open and j.status <> 'done'
          and not exists (select 1 from job_workers w where w.job_id = j.id and w.user_id = $2)
       on conflict do nothing returning job_id
     ), n as (
       insert into notifications (user_id, kind, job_id, actor_id) select u.id, 'application', a.job_id, $2::uuid from a, users u where u.role = 'admin' and u.active
     ) select job_id from a`,
    [id, actor.id],
  );
  if (!rows[0] && !(await hasApplied(actor, id))) throw new PortalError("NOT_OPEN");
}

export async function hasApplied(actor: Actor, id: string): Promise<boolean> {
  const db = await getDb();
  return !!(await db.query("select 1 from job_applications where job_id = $1 and user_id = $2", [id, actor.id]))[0];
}

export async function withdrawApplication(actor: Actor, id: string) {
  if (!isUuid(id)) throw new PortalError("NOT_FOUND");
  await removeApplication(id, actor.id);
}

export async function declineApplication(actor: Actor, id: string, userId: string) {
  assertAdmin(actor);
  if (!isUuid(id) || !isUuid(userId)) throw new PortalError("NOT_FOUND");
  if (!(await removeApplication(id, userId, actor.id))) throw new PortalError("STALE");
}

/** Removes the request and the admins' notification about it; tells the worker when an admin declined it. */
async function removeApplication(jobId: string, userId: string, declinedBy: string | null = null): Promise<boolean> {
  const db = await getDb();
  const rows = await db.query(
    `with a as (delete from job_applications where job_id = $1 and user_id = $2 returning job_id, user_id),
     n as (delete from notifications where kind = 'application' and job_id = $1 and actor_id = $2),
     t as (insert into notifications (user_id, kind, job_id, actor_id) select a.user_id, 'app_declined', a.job_id, $3::uuid from a where $3::uuid is not null)
     select job_id from a`,
    [jobId, userId, declinedBy],
  );
  return !!rows[0];
}

export async function listApplications(actor: Actor, id: string): Promise<{ id: string; fullName: string }[]> {
  assertAdmin(actor);
  const db = await getDb();
  const rows = await db.query("select u.id, u.full_name from job_applications a join users u on u.id = a.user_id where a.job_id = $1 and u.active order by a.created_at", [id]);
  return rows.map((r) => ({ id: r.id, fullName: r.full_name }));
}

/** Light list for the "related job" select on the file form (admin). */
export async function listJobOptions(actor: Actor): Promise<{ id: string; title: string }[]> {
  assertAdmin(actor);
  const db = await getDb();
  return db.query<{ id: string; title: string }>("select id, title from jobs where status <> 'done' order by created_at desc limit 100");
}
