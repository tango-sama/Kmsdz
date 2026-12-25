"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isLocale, type Locale } from "@/i18n/config";
import { login } from "@/lib/auth/login";
import { deleteSession } from "@/lib/auth/session";
import { clearSessionCookie, clientIp, getSessionToken, homeFor, requireActor, requireAdmin, setSessionCookie } from "@/lib/auth/server";
import { registerCustomer } from "@/lib/auth/register";
import { rateLimit } from "@/lib/ratelimit";
import { isDbConfigured } from "@/lib/db";
import { PortalError, type Actor } from "@/lib/portal/types";
import type { ActionState } from "@/lib/portal/action-types";
import * as users from "@/lib/portal/users";
import * as jobs from "@/lib/portal/jobs";
import * as money from "@/lib/portal/job-money";
import { markJobRead } from "@/lib/portal/notifications";
import { parseAmount, parseShare } from "@/lib/portal/money";
import * as files from "@/lib/portal/files";
import * as news from "@/lib/portal/news";

const str = (fd: FormData, k: string) => (typeof fd.get(k) === "string" ? (fd.get(k) as string) : "");
const localeOf = (fd: FormData): Locale => (isLocale(str(fd, "locale")) ? (str(fd, "locale") as Locale) : "ar");
const refresh = (locale: Locale) => revalidatePath(`/${locale}/portal`, "layout");

function fail(e: unknown): ActionState {
  if (e instanceof PortalError) return { error: e.code, nonce: Date.now() };
  console.error("[portal] action failed:", e instanceof Error ? e.message : "unknown");
  return { error: "UNKNOWN", nonce: Date.now() };
}
const done = (extra: Partial<NonNullable<ActionState>> = {}): ActionState => ({ ok: true, nonce: Date.now(), ...extra });

const audienceOf = (fd: FormData) => ({ audience: str(fd, "audience") === "selected" ? ("selected" as const) : ("all" as const), userIds: fd.getAll("userIds").filter((v): v is string => typeof v === "string") });

/* ---------------- authentication ---------------- */

export async function loginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  let target = "";
  try {
    if (!isDbConfigured()) throw new PortalError("NOT_CONFIGURED");
    const r = await login(str(fd, "username"), str(fd, "password"), await clientIp());
    await setSessionCookie(r.token, r.expires);
    target = homeFor(r.actor, locale); // staff -> /portal (dashboard), customer -> /account
  } catch (e) {
    if (e instanceof PortalError) return fail(e);
    console.error("[portal] login failed:", e instanceof Error ? e.message : "unknown");
    return { error: "NOT_CONFIGURED", nonce: Date.now() };
  }
  redirect(target);
}

/** Public sign-up: always creates a "customer". Staff accounts can only be created by an administrator (createUserAction). */
export async function signupAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    if (!isDbConfigured()) throw new PortalError("NOT_CONFIGURED");
    const ip = await clientIp();
    if (!rateLimit(`signup:${ip}`, 5, 60 * 60_000).ok) throw new PortalError("TOO_MANY");
    if (str(fd, "website")) throw new PortalError("VALIDATION"); // honeypot: real people leave it empty
    const r = await registerCustomer({ fullName: str(fd, "fullName"), email: str(fd, "email"), password: str(fd, "password"), confirm: str(fd, "confirm") }, ip);
    await setSessionCookie(r.token, r.expires);
  } catch (e) {
    if (e instanceof PortalError) return fail(e);
    console.error("[auth] signup failed:", e instanceof Error ? e.message : "unknown");
    return { error: "NOT_CONFIGURED", nonce: Date.now() };
  }
  redirect(`/${locale}/account`);
}

export async function logoutAction(fd: FormData) {
  const locale = localeOf(fd);
  const token = await getSessionToken();
  if (token) await deleteSession(token).catch(() => {});
  await clearSessionCookie();
  redirect(`/${locale}${fd.get("from") === "site" ? "" : "/portal"}/login`);
}

export async function changePasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  let wasForced = false;
  let customer = false;
  try {
    const me = await requireActor(locale, { allowMustChange: true, allowCustomer: true });
    wasForced = me.mustChangePassword;
    customer = me.role === "customer";
    await users.changeOwnPassword(me, str(fd, "current"), str(fd, "next"), str(fd, "confirm"), await getSessionToken());
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  if (wasForced) redirect(customer ? `/${locale}/account` : `/${locale}/portal`);
  return done();
}

/* ---------------- users (admin) ---------------- */

export async function createUserAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    const me = await requireAdmin(locale);
    const r = await users.createUser(me, { username: str(fd, "username"), fullName: str(fd, "fullName"), role: str(fd, "role") });
    refresh(locale);
    return done({ temp: { username: str(fd, "username").trim().toLowerCase(), password: r.tempPassword } });
  } catch (e) {
    return fail(e);
  }
}

export async function resetPasswordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    const me = await requireAdmin(locale);
    const password = await users.resetPassword(me, str(fd, "id"));
    refresh(locale);
    return done({ temp: { username: str(fd, "username"), password } });
  } catch (e) {
    return fail(e);
  }
}

export async function renameUserAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await users.renameUser(await requireAdmin(locale), str(fd, "id"), str(fd, "fullName"));
    refresh(locale);
    return done();
  } catch (e) {
    return fail(e);
  }
}

export async function setActiveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await users.setActive(await requireAdmin(locale), str(fd, "id"), str(fd, "active") === "true");
    refresh(locale);
    return done();
  } catch (e) {
    return fail(e);
  }
}

export async function deleteUserAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await users.deleteUser(await requireAdmin(locale), str(fd, "id"));
    refresh(locale);
    return done();
  } catch (e) {
    return fail(e);
  }
}

/* ---------------- jobs (admin) ---------------- */

const jobInput = (fd: FormData): jobs.JobInput => ({
  title: str(fd, "title"), description: str(fd, "description"), location: str(fd, "location"), client: str(fd, "client"),
  status: (str(fd, "status") || "new") as jobs.JobInput["status"], priority: (str(fd, "priority") || "normal") as jobs.JobInput["priority"], startDate: str(fd, "startDate"), dueDate: str(fd, "dueDate"),
  open: str(fd, "open") === "on",
  workers: fd.getAll("workerIds").filter((v): v is string => typeof v === "string").map((id) => ({ id, share: parseShare(str(fd, `share_${id}`)) })),
  ...audienceOf(fd),
});

export async function createJobAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  let id = "";
  try {
    id = await jobs.createJob(await requireAdmin(locale), jobInput(fd));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  redirect(`/${locale}/portal/jobs/${id}`);
}

export async function updateJobAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await jobs.updateJob(await requireAdmin(locale), str(fd, "id"), jobInput(fd));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function jobStatusAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await jobs.setJobStatus(await requireAdmin(locale), str(fd, "id"), str(fd, "status"));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function deleteJobAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await jobs.deleteJob(await requireAdmin(locale), str(fd, "id"));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  redirect(`/${locale}/portal/jobs`);
}

/* ---------------- job workers and applications ---------------- */

/** Every action below follows the same shape: identify the user, call the library (which checks the rights), refresh. */
async function run(fd: FormData, guard: typeof requireActor | typeof requireAdmin, work: (me: Actor) => Promise<unknown>): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await work(await guard(locale));
  } catch (e) {
    unstable_rethrow(e); // redirects of signed-out users
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function addWorkerAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => jobs.addWorker(me, str(fd, "jobId"), str(fd, "userId"), parseShare(str(fd, "share"))));
}
export async function declineApplicationAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => jobs.declineApplication(me, str(fd, "jobId"), str(fd, "userId")));
}
export async function applyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireActor, (me) => jobs.applyForJob(me, str(fd, "jobId")));
}
export async function withdrawAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireActor, (me) => jobs.withdrawApplication(me, str(fd, "jobId")));
}

/* ---------------- job money ---------------- */

const expenseInput = (fd: FormData): money.ExpenseInput => ({ type: str(fd, "type") as money.ExpenseInput["type"], what: str(fd, "what"), amount: parseAmount(str(fd, "amount")), date: str(fd, "date"), paidBy: str(fd, "paidBy"), receivedBy: str(fd, "receivedBy") });

async function receiptOf(fd: FormData): Promise<money.Upload | null> {
  const f = fd.get("receipt");
  if (!(f instanceof File) || f.size === 0) return null;
  if (f.size > 4 * 1024 * 1024) throw new PortalError("FILE_SIZE");
  return { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
}

export async function addExpenseAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireActor, async (me) => money.addExpense(me, str(fd, "jobId"), expenseInput(fd), await receiptOf(fd)));
}
export async function updateExpenseAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireActor, async (me) => money.updateExpense(me, str(fd, "id"), expenseInput(fd), { file: await receiptOf(fd), removeReceipt: str(fd, "removeReceipt") === "on" }));
}
export async function deleteExpenseAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireActor, (me) => money.deleteExpense(me, str(fd, "id")));
}
/** `seen` holds "id:amount:receiver" for each line, so that only what the admin had on screen is confirmed. */
export async function confirmExpensesAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const seen = fd.getAll("seen").map((v) => String(v).split(":")).map(([id, amount, receivedBy]) => ({ id, amount: Number(amount), receivedBy }));
  return run(fd, requireAdmin, (me) => money.confirmExpenses(me, str(fd, "jobId"), seen));
}
export async function finishJobAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => money.finishJob(me, str(fd, "jobId"), parseAmount(str(fd, "price")), str(fd, "priceTo")));
}
export async function addPaymentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => money.addPayment(me, str(fd, "jobId"), str(fd, "userId"), parseAmount(str(fd, "amount")), str(fd, "date"), str(fd, "paidFrom")));
}
export async function deletePaymentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => money.deletePayment(me, str(fd, "id")));
}

export async function requestCashAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireActor, (me) => money.requestCash(me, str(fd, "id")));
}
export async function payCashAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => money.payCash(me, str(fd, "id"), Number(str(fd, "seen")), str(fd, "source")));
}
export async function declineCashAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => money.declineCash(me, str(fd, "id")));
}
export async function moveVaultAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => money.moveVault(me, { direction: str(fd, "direction"), amount: parseAmount(str(fd, "amount")), userId: str(fd, "userId"), note: str(fd, "note"), date: str(fd, "date") }));
}
export async function deleteVaultMoveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(fd, requireAdmin, (me) => money.deleteVaultMove(me, str(fd, "id")));
}

/** Called when a job page with unread notifications is opened. */
export async function markJobReadAction(locale: Locale, jobId: string) {
  if (!isLocale(locale) || typeof jobId !== "string") return;
  await markJobRead(await requireActor(locale), jobId);
  refresh(locale);
}

/* ---------------- files (admin) ---------------- */

const fileInput = (fd: FormData): files.FileInput => ({
  title: str(fd, "title"), description: str(fd, "description"), category: (str(fd, "category") || "other") as files.FileInput["category"], jobId: str(fd, "jobId"), ...audienceOf(fd),
});

export async function uploadFileAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    const me = await requireAdmin(locale);
    const f = fd.get("file");
    if (!(f instanceof File) || f.size === 0) throw new PortalError("FILE_REQUIRED");
    if (f.size > 4 * 1024 * 1024) throw new PortalError("FILE_SIZE");
    const input = fileInput(fd);
    if (!input.title.trim()) input.title = f.name.replace(/\.[^.]+$/, "");
    await files.createFile(me, input, { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function updateFileAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await files.updateFile(await requireAdmin(locale), str(fd, "id"), fileInput(fd));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function deleteFileAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await files.deleteFile(await requireAdmin(locale), str(fd, "id"));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

/* ---------------- news (all signed-in users) ---------------- */

export async function createPostAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await news.createPost(await requireActor(locale), { title: str(fd, "title"), body: str(fd, "body") });
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function addCommentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await news.addComment(await requireActor(locale), str(fd, "postId"), str(fd, "body"));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function deletePostAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await news.deletePost(await requireActor(locale), str(fd, "id"));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function deleteCommentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await news.deleteComment(await requireActor(locale), str(fd, "id"));
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}

export async function pinPostAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const locale = localeOf(fd);
  try {
    await news.setPinned(await requireAdmin(locale), str(fd, "id"), str(fd, "pinned") === "true");
  } catch (e) {
    return fail(e);
  }
  refresh(locale);
  return done();
}
