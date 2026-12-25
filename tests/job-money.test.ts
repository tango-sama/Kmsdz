import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { useTestDb, getDb } from "../src/lib/db/index.ts";
import { SCHEMA_STATEMENTS } from "../src/lib/db/schema.ts";
import { login } from "../src/lib/auth/login.ts";
import { registerCustomer } from "../src/lib/auth/register.ts";
import { createUser, deleteUser, listPayers, setActive } from "../src/lib/portal/users.ts";
import { addWorker, applyForJob, createJob, declineApplication, deleteJob, getJob, getJobShares, hasApplied, listApplications, listJobs, setJobStatus, updateJob, withdrawApplication } from "../src/lib/portal/jobs.ts";
import { addExpense, addPayment, confirmExpenses, declineCash, deleteExpense, deletePayment, deleteVaultMove, finishJob, getJobMoney, getJobTotals, getBalances, getMyExpenses, getMyLabour, getMyMoney, getReceipt, getVault, moveVault, payCash, requestCash, updateExpense, VAULT } from "../src/lib/portal/job-money.ts";
import { countUnread, listNotifications, markJobRead } from "../src/lib/portal/notifications.ts";
import { computeAccount, parseAmount, parseShare } from "../src/lib/portal/money.ts";
import { PortalError, type Actor } from "../src/lib/portal/types.ts";

const rejects = (fn: () => Promise<unknown>, code: string) => assert.rejects(fn, (e: unknown) => e instanceof PortalError && e.code === code, `expected ${code}`);
const DA = 100;
const date = "2026-12-20";
const PDF = { name: "bon.pdf", bytes: new TextEncoder().encode("%PDF-1.4 bon d'achat") };
let admin: Actor, ahmed: Actor, karim: Actor, youcef: Actor, customer: Actor, cashier: Actor;
const row = async (jobId: string, who: Actor) => (await getJobMoney(admin, jobId)).account.rows.find((r) => r.id === who.id);
const newJob = (title: string, extra = {}) => createJob(admin, { title, workers: [{ id: ahmed.id, share: 6000 }, { id: karim.id, share: 4000 }], ...extra });

before(async () => {
  process.env.ADMIN_USERNAME = "boss";
  process.env.ADMIN_PASSWORD = "Sup3rSecret!";
  await useTestDb();
  admin = (await login("boss", "Sup3rSecret!", "9.9.9.9")).actor;
  const make = async (username: string): Promise<Actor> => {
    const u = await createUser(admin, { username, fullName: username, role: "worker" });
    return { id: u.id, role: "worker", username, fullName: username, mustChangePassword: false };
  };
  [ahmed, karim, youcef] = [await make("ahmed"), await make("karim"), await make("youcef")];
  cashier = await make("caissier"); // receives the customers' money, so the other balances stay easy to read
  customer = (await registerCustomer({ fullName: "Client", email: "c@example.com", password: "Str0ngPass!x", confirm: "Str0ngPass!x" })).actor;
});

describe("amounts and percentages", () => {
  it("reads what people type", () => {
    for (const s of ["30000", "30 000", "30.000", "30,000", "٣٠٠٠٠", "30\u202f000"]) assert.equal(parseAmount(s), 30000 * DA, s);
    assert.equal(parseAmount("12,50"), 1250);
    for (const s of ["", "0", "-5", "abc", "1.2.3", "1e9"]) assert.equal(parseAmount(s), null, s);
    assert.equal(parseShare("33,33"), 3333);
    assert.equal(parseShare("60 %"), 6000);
    assert.equal(parseShare("x"), 0);
  });
  it("rounds down and leaves the remainder to the company; a loss gives zero shares", () => {
    const three = ["a", "b", "c"].map((id) => ({ id, name: id, share: 3333 }));
    const a = computeAccount({ price: 10001, workers: three, paid: [{ id: "a", name: "a", amount: 1 }], received: [] });
    assert.equal(a.rows.reduce((n, r) => n + r.owed, 0) + a.company, 10001);
    const loss = computeAccount({ price: 100, workers: three, paid: [{ id: "a", name: "a", amount: 300 }], received: [] });
    assert.deepEqual([loss.profit, loss.company, ...loss.rows.map((r) => r.owed)], [-200, 0, 300, 0, 0]);
  });
});

describe("workers on a job", () => {
  it("every job needs a worker with a percentage, unless it is open and not started", async () => {
    await rejects(() => createJob(admin, { title: "Sans ouvrier" }), "NO_WORKER");
    await rejects(() => createJob(admin, { title: "Sans ouvrier", open: true, status: "in_progress" }), "NO_WORKER_START");
    await rejects(() => createJob(admin, { title: "Sans part", workers: [{ id: ahmed.id, share: 0 }] }), "SHARE");
    await rejects(() => createJob(admin, { title: "Trop", workers: [{ id: ahmed.id, share: 6000 }, { id: karim.id, share: 4001 }] }), "SHARE_TOTAL");
    await rejects(() => createJob(admin, { title: "Client ouvrier", workers: [{ id: customer.id, share: 100 }] }), "VALIDATION");
    const id = await createJob(admin, { title: "Poste ouvert", open: true });
    await rejects(() => setJobStatus(admin, id, "in_progress"), "NO_WORKER_START");
    await rejects(() => finishJob(admin, id, 100, cashier.id), "NO_WORKER_START");
    await deleteJob(admin, id);
  });
  it("notifies only newly added workers, and an assigned worker sees a hidden job", async () => {
    const id = await newJob("Chantier discret", { audience: "selected", userIds: [] });
    assert.ok(await getJob(ahmed, id));
    assert.equal(await getJob(youcef, id), null);
    assert.equal(await countUnread(ahmed), 1);
    await markJobRead(ahmed, id);
    const workers = [{ id: ahmed.id, share: 5000 }, { id: youcef.id, share: 5000 }];
    await updateJob(admin, id, { title: "Chantier discret", audience: "selected", workers });
    await updateJob(admin, id, { title: "Chantier discret", audience: "selected", workers });
    assert.equal(await countUnread(ahmed), 0);
    assert.equal(await countUnread(youcef), 1);
    assert.equal(await countUnread(karim), 0, "a removed worker's notification goes away");
    assert.equal(await getJob(karim, id), null);
    assert.deepEqual((await getJobShares(admin, id)).map((s) => s.share), [5000, 5000]);
    await rejects(() => addWorker(admin, id, karim.id, 100), "SHARE_TOTAL");
    await deleteJob(admin, id);
    assert.equal(await countUnread(youcef), 0);
  });
  it("a deactivated worker already on a job does not block editing it", async () => {
    const id = await newJob("Ancien");
    await setActive(admin, karim.id, false);
    await updateJob(admin, id, { title: "Ancien 2", workers: [{ id: ahmed.id, share: 6000 }, { id: karim.id, share: 4000 }] });
    await rejects(() => createJob(admin, { title: "Nouveau", workers: [{ id: karim.id, share: 1 }] }), "VALIDATION");
    await setActive(admin, karim.id, true);
    await deleteJob(admin, id);
  });
});

describe("applications", () => {
  let id = "";
  before(async () => { id = await createJob(admin, { title: "Peinture école", open: true }); });
  it("a worker applies once, the admin is notified, and withdrawing clears it", async () => {
    await applyForJob(ahmed, id);
    await applyForJob(ahmed, id);
    assert.equal((await listNotifications(admin, { unreadOnly: true })).filter((n) => n.kind === "application").length, 1);
    await withdrawApplication(ahmed, id);
    assert.equal(await countUnread(admin), 0);
    assert.equal(await hasApplied(ahmed, id), false);
  });
  it("only an admin can accept, and only then does the worker join", async () => {
    await applyForJob(ahmed, id);
    await applyForJob(karim, id);
    await rejects(() => addWorker(ahmed, id, ahmed.id, 5000), "FORBIDDEN");
    await rejects(() => declineApplication(ahmed, id, karim.id), "FORBIDDEN");
    await rejects(() => addExpense(ahmed, id, { what: "Peinture", amount: 100, date }), "FORBIDDEN");
    await addWorker(admin, id, ahmed.id, 5000);
    await declineApplication(admin, id, karim.id);
    assert.equal((await listApplications(admin, id)).length, 0);
    assert.equal((await listNotifications(ahmed))[0].kind, "app_accepted");
    assert.equal((await listNotifications(karim))[0].kind, "app_declined");
    assert.equal(await countUnread(admin), 0, "answered applications need no attention");
    await rejects(() => applyForJob(ahmed, id), "NOT_OPEN");
  });
  it("closed, hidden and foreign jobs refuse applications", async () => {
    await rejects(() => applyForJob(customer, id), "FORBIDDEN");
    const hidden = await createJob(admin, { title: "Caché", open: true, audience: "selected" });
    await rejects(() => applyForJob(youcef, hidden), "NOT_FOUND");
    await finishJob(admin, id, 1000 * DA, cashier.id);
    await rejects(() => applyForJob(youcef, id), "NOT_OPEN");
    await deleteJob(admin, hidden);
    await deleteJob(admin, id);
  });
});

describe("expenses, profit and payments", () => {
  let id = "", waiting = "";
  before(async () => { id = await newJob("Villa"); });
  it("the example from the plan: 200,000 with 50,000 of expenses, 60/40", async () => {
    await addExpense(admin, id, { what: "Ciment", amount: 30000 * DA, date, paidBy: ahmed.id }, PDF);
    await addExpense(admin, id, { what: "Transport", amount: 20000 * DA, date, paidBy: karim.id });
    assert.equal((await row(id, ahmed))!.owed, 30000 * DA, "before the price: what they paid");
    await finishJob(admin, id, 200000 * DA, cashier.id);
    assert.equal((await getJob(admin, id))!.status, "done");
    assert.equal((await row(id, ahmed))!.owed, 120000 * DA);
    assert.equal((await row(id, karim))!.owed, 80000 * DA);
  });
  it("a worker's expense is theirs, waits, and notifies the admin", async () => {
    waiting = await addExpense(karim, id, { what: "Clous", amount: 2000 * DA, date, paidBy: ahmed.id });
    assert.equal((await getJobMoney(admin, id)).expenses.find((e) => e.id === waiting)!.paidBy, karim.id, "cannot use another name");
    assert.equal((await getJobMoney(admin, id)).account.cost, 50000 * DA);
    assert.equal(await countUnread(admin), 1);
    assert.equal((await getJobTotals(admin, [id])).get(id)!.waiting, 1);
    await rejects(() => addExpense(youcef, id, { what: "Intrus", amount: 100, date }), "FORBIDDEN");
    await rejects(() => addExpense(customer, id, { what: "Intrus", amount: 100, date }), "FORBIDDEN");
    await rejects(() => confirmExpenses(karim, id, [{ id: waiting, amount: 2000 * DA }]), "FORBIDDEN");
    await rejects(() => updateExpense(ahmed, waiting, { what: "Clous", amount: 1, date }), "STALE");
  });
  it("confirms only what the admin saw, then the worker can no longer change it", async () => {
    await updateExpense(karim, waiting, { what: "Clous", amount: 3000 * DA, date });
    assert.equal(await countUnread(admin), 1, "a correction does not notify twice");
    await rejects(() => confirmExpenses(admin, id, [{ id: waiting, amount: 2000 * DA }]), "STALE");
    assert.equal((await getJobMoney(admin, id)).account.cost, 50000 * DA);
    await confirmExpenses(admin, id, [{ id: waiting, amount: 3000 * DA }]);
    assert.equal(await countUnread(admin), 0);
    const { account } = await getJobMoney(admin, id);
    assert.deepEqual([account.cost, account.profit], [53000 * DA, 147000 * DA]);
    await rejects(() => updateExpense(karim, waiting, { what: "Clous", amount: 1, date }), "STALE");
    await rejects(() => deleteExpense(karim, waiting), "STALE");
    await deleteExpense(admin, waiting);
  });
  it("needs written text from admins and workers; a type alone is not enough", async () => {
    for (const what of ["", "   ", "\n"]) {
      await rejects(() => addExpense(admin, id, { type: "materials", what, amount: 100, date, paidBy: admin.id }), "EXPENSE_TEXT");
      await rejects(() => addExpense(karim, id, { type: "materials", what, amount: 100, date }), "EXPENSE_TEXT");
    }
    await rejects(() => addExpense(admin, id, { type: "bogus" as never, what: "Fer", amount: 100, date, paidBy: admin.id }), "VALIDATION");
  });
  it("validates expenses and the payer", async () => {
    await rejects(() => addExpense(admin, id, { what: "Fer", amount: 100, date, paidBy: "" }), "PAYER");
    await rejects(() => addExpense(admin, id, { what: "Fer", amount: 100, date, paidBy: customer.id }), "PAYER");
    await rejects(() => addExpense(admin, id, { what: "Fer", amount: null, date, paidBy: admin.id }), "AMOUNT");
    await rejects(() => addExpense(admin, id, { what: "Fer", amount: 100, date: "2026-02-31", paidBy: admin.id }), "VALIDATION");
    await rejects(() => addExpense(admin, id, { what: "Fer", amount: 100, date, paidBy: admin.id }, { name: "x.docx", bytes: new Uint8Array([0x50, 0x4b, 3, 4]) }), "FILE_TYPE");
    assert.ok((await listPayers(admin)).some((p) => p.id === admin.id));
    assert.ok(!(await listPayers(admin)).some((p) => p.id === customer.id));
  });
  it("a receipt opens only for admins and its payer, and can be replaced or removed", async () => {
    const e = (await getJobMoney(admin, id)).expenses.find((x) => x.what === "Ciment")!;
    assert.ok(e.hasReceipt);
    assert.equal((await getReceipt(admin, e.id))!.mime, "application/pdf");
    assert.deepEqual(new Uint8Array((await getReceipt(ahmed, e.id))!.data), PDF.bytes);
    assert.equal(await getReceipt(karim, e.id), null);
    assert.equal(await getReceipt(customer, e.id), null);
    const same = { what: e.what, amount: e.amount, date: e.date, paidBy: e.paidBy };
    await updateExpense(admin, e.id, same);
    assert.ok(await getReceipt(admin, e.id), "kept when nothing is chosen");
    await updateExpense(admin, e.id, same, { removeReceipt: true });
    assert.equal(await getReceipt(admin, e.id), null);
  });
  it("payments reduce what is owed and cannot exceed it", async () => {
    await rejects(() => addPayment(admin, id, ahmed.id, 90001 * DA, date, admin.id), "OVERPAY"); // the 30,000 expense waits for "cash it"
    await rejects(() => addPayment(ahmed, id, ahmed.id, 100, date, admin.id), "FORBIDDEN");
    await addPayment(admin, id, ahmed.id, 90000 * DA, date, admin.id);
    assert.deepEqual([(await row(id, ahmed))!.owed, (await row(id, ahmed))!.payable], [30000 * DA, 0]);
    await rejects(() => addPayment(admin, id, ahmed.id, 1, date, admin.id), "OVERPAY");
    const twice = await Promise.allSettled([1, 2].map(() => addPayment(admin, id, karim.id, 60000 * DA, date, admin.id)));
    assert.equal(twice.filter((r) => r.status === "fulfilled").length, 1, "a double click pays once");
    const p = (await getJobMoney(admin, id)).payments.find((x) => x.userId === karim.id)!;
    await deletePayment(admin, p.id);
    assert.equal((await row(id, karim))!.owed, 80000 * DA);
  });
  it("workers get their own amounts and nothing about price, profit or percentages", async () => {
    await rejects(() => getJobMoney(ahmed, id), "FORBIDDEN");
    await rejects(() => getJobTotals(ahmed, [id]), "FORBIDDEN");
    await rejects(() => getJobShares(ahmed, id), "FORBIDDEN");
    assert.deepEqual((await getMyMoney(ahmed, [id])).get(id), { paid: 30000 * DA, received: 90000 * DA, collected: 0, owed: 30000 * DA });
    assert.deepEqual((await getMyExpenses(ahmed, id)).map((e) => e.what), ["Ciment"]);
    assert.equal((await getMyMoney(youcef, [id])).size, 0);
    const seen = JSON.stringify([await getJob(ahmed, id), await listJobs(ahmed)]);
    assert.ok(!/price|share|profit|20000000/i.test(seen), seen);
  });
  it("someone outside the job who paid can see it and is paid back", async () => {
    const hidden = await newJob("Caché payé", { audience: "selected" });
    await addExpense(admin, hidden, { what: "Avance", amount: 500, date, paidBy: youcef.id });
    assert.ok(await getJob(youcef, hidden));
    assert.equal((await getMyMoney(youcef, [hidden])).get(hidden)!.owed, 500);
  });
  it("money history cannot be deleted", async () => {
    await rejects(() => deleteJob(admin, id), "HAS_MONEY");
    await rejects(() => deleteUser(admin, ahmed.id), "HAS_MONEY");
    assert.ok(await getJob(admin, id));
  });
});

describe("labour paid to a worker of the job", () => {
  let id = "";
  const labour = (extra = {}) => ({ type: "labour" as const, what: "Pose du carrelage", amount: 20000 * DA, date, ...extra });
  before(async () => { id = await newJob("Carrelage"); });
  it("must name a worker of this job who is not the payer", async () => {
    for (const receivedBy of ["", admin.id, youcef.id, customer.id]) await rejects(() => addExpense(admin, id, labour({ paidBy: admin.id, receivedBy })), "LABOUR_WORKER");
    await rejects(() => addExpense(karim, id, labour({ receivedBy: karim.id })), "LABOUR_WORKER");
  });
  it("comes off the receiver's balance, not the profit, and the payer gets it back", async () => {
    await addExpense(admin, id, { type: "materials", what: "Carreaux", amount: 50000 * DA, date, paidBy: karim.id });
    await addExpense(admin, id, labour({ paidBy: admin.id, receivedBy: ahmed.id }));
    assert.equal((await row(id, ahmed))!.owed, -20000 * DA, "an advance before the price is known");
    await finishJob(admin, id, 200000 * DA, cashier.id);
    const { account } = await getJobMoney(admin, id);
    assert.deepEqual([account.cost, account.profit], [50000 * DA, 150000 * DA]);
    assert.deepEqual([(await row(id, ahmed))!.owed, (await row(id, karim))!.owed, (await row(id, admin))!.owed], [70000, 110000, 20000].map((n) => n * DA));
    assert.equal(account.rows.reduce((n, r) => n + r.owed, 0) + account.company, 0, "every dinar is accounted for once");
    assert.deepEqual((await getMyMoney(ahmed, [id])).get(id), { paid: 0, received: 20000 * DA, collected: 0, owed: 70000 * DA });
    assert.deepEqual((await getMyLabour(ahmed, id)).map((x) => x.amount), [20000 * DA]);
    assert.equal((await getMyLabour(karim, id)).length, 0);
    await rejects(() => addPayment(admin, id, ahmed.id, 70001 * DA, date, admin.id), "OVERPAY");
    await addPayment(admin, id, ahmed.id, 70000 * DA, date, admin.id);
    assert.equal((await row(id, ahmed))!.owed, 0);
  });
  it("from a worker it changes nothing until confirmed, and only for the receiver the admin saw", async () => {
    const e = await addExpense(karim, id, labour({ amount: 1000 * DA, receivedBy: ahmed.id }));
    assert.equal((await row(id, ahmed))!.owed, 0);
    assert.equal((await getMyLabour(ahmed, id)).length, 1);
    await rejects(() => confirmExpenses(admin, id, [{ id: e, amount: 1000 * DA, receivedBy: karim.id }]), "STALE");
    await confirmExpenses(admin, id, [{ id: e, amount: 1000 * DA, receivedBy: ahmed.id }]);
    assert.equal((await row(id, ahmed))!.owed, -1000 * DA, "received too much");
    await updateExpense(admin, e, { type: "tools", what: "Location", amount: 1000 * DA, date, paidBy: karim.id, receivedBy: ahmed.id });
    assert.equal((await getJobMoney(admin, id)).account.cost, 51000 * DA, "no longer labour: a cost again");
  });
  it("labour saved before this rule stays a job cost until a worker is named", async () => {
    const db = await getDb();
    const job = await newJob("Ancienne main-d'oeuvre");
    const [e] = await db.query("insert into job_expenses (job_id, type, what, amount, spent_on, paid_by, confirmed) values ($1, 'labour', 'Maçon', 500, $2, $3, true) returning id", [job, date, admin.id]);
    assert.equal((await getJobMoney(admin, job)).account.cost, 500);
    await updateExpense(admin, e.id, { type: "labour", what: "Maçon", amount: 500, date, paidBy: admin.id, receivedBy: ahmed.id });
    assert.equal((await getJobMoney(admin, job)).account.cost, 0);
  });
});

describe("balances", () => {
  it("adds up every job, positive or negative, without waiting expenses", async () => {
    const make = async (username: string) => { const u = await createUser(admin, { username, fullName: username, role: "worker" }); return { ...ahmed, id: u.id, username, fullName: username }; };
    const [x, y] = [await make("xavier"), await make("yacine")];
    const workers = [{ id: x.id, share: 5000 }, { id: y.id, share: 5000 }];
    const of = async (who: Actor) => (await getBalances(admin)).find((b) => b.id === who.id)!;
    assert.deepEqual([(await of(x)).balance, (await of(x)).jobs.length], [0, 0], "everyone is listed, even at zero");
    const [a, b] = [await createJob(admin, { title: "Job A", workers }), await createJob(admin, { title: "Job B", workers })];
    const wasAdmin = (await of(admin)).balance;
    await addExpense(admin, a, { type: "labour", what: "Pose", amount: 700, date, paidBy: admin.id, receivedBy: x.id });
    assert.equal((await of(x)).balance, -700);
    assert.equal((await of(admin)).balance, wasAdmin + 700, "the money came from the admin");
    await addExpense(x, b, { what: "Clous", amount: 300, date });
    assert.equal((await of(x)).balance, -700, "waiting");
    const e = (await getMyExpenses(x, b))[0];
    await confirmExpenses(admin, b, [{ id: e.id, amount: 300 }]);
    await finishJob(admin, b, 2300, cashier.id);
    assert.deepEqual([(await of(x)).balance, (await of(y)).balance], [600, 1000]);
    await addPayment(admin, b, y.id, 400, date, admin.id);
    assert.equal((await of(y)).balance, 600);
    assert.deepEqual((await of(x)).jobs.map((j) => [j.title, j.owed]), [["Job B", 1300], ["Job A", -700]]);
  });
  it("a payment names who gave the money and adds it to their balance; profit is unchanged", async () => {
    const job = await newJob("Versement");
    await finishJob(admin, job, 1000, cashier.id);
    for (const from of ["", customer.id, ahmed.id]) await rejects(() => addPayment(admin, job, ahmed.id, 600, date, from), "PAYER");
    await addPayment(admin, job, ahmed.id, 600, date, youcef.id);
    const { account, payments } = await getJobMoney(admin, job);
    assert.deepEqual([account.cost, account.profit, payments[0].fromName], [0, 1000, "youcef"]);
    assert.deepEqual([(await row(job, ahmed))!.owed, (await row(job, youcef))!.owed], [0, 600]);
    assert.equal(account.rows.reduce((n, r) => n + r.owed, 0) + account.company, 0);
    assert.ok(await getJob(youcef, job));
    assert.deepEqual((await getMyMoney(youcef, [job])).get(job), { paid: 600, received: 0, collected: 0, owed: 600 });
    await deletePayment(admin, payments[0].id);
    assert.equal(await row(job, youcef), undefined);
  });
  it("payments recorded before names were asked still count, as company money", async () => {
    const db = await getDb();
    const job = await newJob("Ancien versement");
    await finishJob(admin, job, 1000, cashier.id);
    await db.query("insert into job_payments (job_id, user_id, amount, paid_on, created_by) values ($1, $2, 200, $3, $4)", [job, ahmed.id, date, admin.id]);
    assert.equal((await row(job, ahmed))!.owed, 400);
    assert.equal(await row(job, admin), undefined);
    assert.equal((await getJobMoney(admin, job)).payments[0].fromName, null);
  });
  it("whoever received the customer's money holds it, and paying the workers brings them back", async () => {
    const job = await newJob("Encaissement", { audience: "selected", workers: [{ id: ahmed.id, share: 6000 }, { id: karim.id, share: 3000 }] });
    for (const to of ["", customer.id]) await rejects(() => finishJob(admin, job, 1000, to), "PAYER");
    assert.equal((await getJobMoney(admin, job)).account.price, null, "nothing saved without a name");
    await finishJob(admin, job, 1000, admin.id);
    assert.equal((await row(job, admin))!.owed, -1000);
    await addPayment(admin, job, ahmed.id, 600, date, admin.id);
    await addPayment(admin, job, karim.id, 300, date, admin.id);
    const { account } = await getJobMoney(admin, job);
    assert.deepEqual([account.profit, account.company, account.collector?.id], [1000, 100, admin.id]);
    assert.equal((await row(job, admin))!.owed, -100, "only the company's share is left with them");
    await finishJob(admin, job, 1000, youcef.id);
    assert.deepEqual([(await row(job, admin))!.owed, (await row(job, youcef))!.owed], [900, -1000], "corrected to someone else");
    assert.ok(await getJob(youcef, job));
    assert.deepEqual((await getMyMoney(youcef, [job])).get(job), { paid: 0, received: 0, collected: 1000, owed: -1000 });
    await rejects(() => deleteUser(admin, youcef.id), "HAS_MONEY");
  });
  it("a price entered before this was asked stays with the company until a name is chosen", async () => {
    const db = await getDb();
    const job = await newJob("Ancien prix");
    await db.query("update jobs set price_centimes = 1000, status = 'done' where id = $1", [job]);
    const { account } = await getJobMoney(admin, job);
    assert.deepEqual([account.collector, account.rows.map((r) => r.owed)], [null, [600, 400]]);
    await finishJob(admin, job, 1000, admin.id);
    assert.equal((await row(job, admin))!.owed, -1000);
  });
  it("a worker gets their own balance only; customers none", async () => {
    const mine = await getBalances(karim);
    assert.deepEqual(mine.map((b) => b.id), [karim.id]);
    assert.equal(mine[0].balance, (await getBalances(admin)).find((b) => b.id === karim.id)!.balance);
    await rejects(() => getBalances(customer), "FORBIDDEN");
  });
});

describe('"cash it" and the company vault', () => {
  let id = "", cement = "", boss2: Actor;
  const vault = async () => (await getVault(admin)).total;
  const state = async (e: string) => (await getJobMoney(admin, id)).expenses.find((x) => x.id === e)!.state;
  const balance = async (who: Actor) => (await getBalances(admin)).find((b) => b.id === who.id)!.balance;
  const move = (direction: string, amount: number | null, userId = "") => moveVault(admin, { direction, amount, userId, note: "", date });
  before(async () => {
    const u = await createUser(admin, { username: "boss2", fullName: "boss2", role: "admin" });
    boss2 = { ...admin, id: u.id, username: "boss2", fullName: "boss2" };
    id = await newJob("Remboursement");
    const v = await vault(); // left over from the older prices and payments above
    if (v) await move(v > 0 ? "out" : "in", Math.abs(v));
    assert.equal(await vault(), 0);
  });
  it("money goes in and out of the vault, with the person it came from or went to", async () => {
    for (const who of [ahmed, customer]) {
      await rejects(() => getVault(who), "FORBIDDEN");
      await rejects(() => moveVault(who, { direction: "in", amount: 1, userId: "", note: "", date }), "FORBIDDEN");
    }
    await rejects(() => move("in", null), "AMOUNT");
    await rejects(() => move("sideways", 5), "VALIDATION");
    await rejects(() => move("in", 5, customer.id), "PAYER");
    await rejects(() => move("out", 1), "VAULT_EMPTY");
    const was = await balance(boss2);
    await move("in", 1000);
    await move("in", 500, boss2.id);
    assert.deepEqual([await vault(), await balance(boss2)], [1500, was + 500]);
    await move("out", 700, boss2.id);
    assert.deepEqual([await vault(), await balance(boss2)], [800, was - 200]);
    await rejects(() => deleteUser(admin, boss2.id), "HAS_MONEY");
    for (const l of (await getVault(admin)).lines.filter((x) => x.person === "boss2")) await deleteVaultMove(admin, l.id);
    assert.deepEqual([await vault(), await balance(boss2)], [1000, was]);
  });
  it("a confirmed expense stays on the payer's balance until the payer asks for it", async () => {
    cement = await addExpense(ahmed, id, { what: "Ciment", amount: 600, date });
    assert.equal(await state(cement), "waiting");
    await rejects(() => requestCash(ahmed, cement), "STALE");
    await confirmExpenses(admin, id, [{ id: cement, amount: 600 }]);
    assert.equal(await state(cement), "unpaid");
    assert.equal((await row(id, ahmed))!.owed, 600);
    await rejects(() => payCash(admin, cement, 600, VAULT), "STALE");
    await rejects(() => addPayment(admin, id, ahmed.id, 1, date, admin.id), "OVERPAY");
    for (const who of [karim, admin]) await rejects(() => requestCash(who, cement), "FORBIDDEN");
    await rejects(() => requestCash(customer, cement), "FORBIDDEN");
  });
  it("asking notifies every admin; declining tells the payer and changes no balance", async () => {
    const before = await countUnread(admin);
    await requestCash(ahmed, cement);
    await rejects(() => requestCash(ahmed, cement), "STALE");
    assert.equal(await state(cement), "requested");
    assert.deepEqual([await countUnread(admin), await countUnread(boss2)], [before + 1, 1]);
    assert.equal((await listNotifications(boss2))[0].kind, "cash_request");
    assert.equal((await row(id, ahmed))!.owed, 600);
    await rejects(() => declineCash(ahmed, cement), "FORBIDDEN");
    await declineCash(admin, cement);
    assert.equal((await listNotifications(ahmed))[0].kind, "cash_declined");
    assert.deepEqual([await state(cement), (await row(id, ahmed))!.owed, await countUnread(boss2)], ["unpaid", 600, 0]);
    await requestCash(ahmed, cement);
    assert.equal(await countUnread(boss2), 1, "asking again replaces the old notification");
  });
  it("accepting from the vault pays once, and the paid-back expense is locked", async () => {
    await rejects(() => payCash(ahmed, cement, 600, VAULT), "FORBIDDEN");
    await rejects(() => payCash(admin, cement, 600, ""), "CASH_SOURCE");
    await rejects(() => payCash(admin, cement, 599, VAULT), "STALE");
    const twice = await Promise.allSettled([payCash(admin, cement, 600, VAULT), payCash(boss2, cement, 600, "own")]);
    assert.equal(twice.filter((r) => r.status === "fulfilled").length, 1);
    const [p, ...more] = (await getJobMoney(admin, id)).payments;
    assert.equal(more.length, 0);
    if (p.fromName) { await deletePayment(admin, p.id); await requestCash(ahmed, cement); await payCash(admin, cement, 600, VAULT); }
    assert.deepEqual([await state(cement), await vault(), (await row(id, ahmed))!.owed], ["returned", 400, 0]);
    assert.equal((await getMyExpenses(ahmed, id))[0].returnedBy, null);
    assert.equal((await listNotifications(ahmed))[0].kind, "cash_paid");
    assert.equal((await getJobMoney(admin, id)).account.cost, 600, "still a cost of the job");
    await rejects(() => requestCash(ahmed, cement), "PAID_BACK");
    await rejects(() => updateExpense(admin, cement, { what: "Ciment", amount: 1, date, paidBy: ahmed.id }), "PAID_BACK");
    await rejects(() => deleteExpense(admin, cement), "PAID_BACK");
    await deletePayment(admin, (await getJobMoney(admin, id)).payments[0].id);
    assert.deepEqual([await state(cement), await vault(), (await row(id, ahmed))!.owed], ["unpaid", 1000, 600]);
  });
  it("accepting from their own balance adds the amount to the admin; nobody pays themselves that way", async () => {
    const was = await balance(boss2);
    await requestCash(ahmed, cement);
    await payCash(boss2, cement, 600, "own");
    assert.deepEqual([await balance(boss2), await vault(), (await row(id, ahmed))!.owed], [was + 600, 1000, 0]);
    const sand = await addExpense(admin, id, { what: "Sable", amount: 900, date, paidBy: admin.id });
    await requestCash(admin, sand);
    await rejects(() => payCash(admin, sand, 900, "own"), "CASH_SOURCE");
    await payCash(admin, sand, 900, VAULT);
    assert.deepEqual([await state(sand), await vault()], ["returned", 100]);
  });
  it("an empty vault pays nothing, and changing the amount cancels the request", async () => {
    const e = await addExpense(admin, id, { what: "Peinture", amount: 101, date, paidBy: karim.id });
    await requestCash(karim, e);
    await rejects(() => payCash(admin, e, 101, VAULT), "VAULT_EMPTY");
    assert.equal(await state(e), "requested");
    await updateExpense(admin, e, { what: "Peinture blanche", amount: 101, date, paidBy: karim.id });
    assert.equal(await state(e), "requested", "a new text keeps it");
    await updateExpense(admin, e, { what: "Peinture blanche", amount: 90, date, paidBy: karim.id });
    assert.equal(await state(e), "unpaid");
    await deleteExpense(admin, e);
  });
  it("a price can go into the vault and payments can come out of it", async () => {
    await finishJob(admin, id, 11500, VAULT);
    assert.equal(await vault(), 11600);
    assert.equal((await getJobMoney(admin, id)).account.collector, null);
    assert.equal((await row(id, ahmed))!.payable, 6000);
    await addPayment(admin, id, ahmed.id, 6000, date, VAULT);
    await rejects(() => addPayment(admin, id, karim.id, 4000, date, "nobody"), "PAYER");
    assert.equal(await vault(), 5600);
    await move("out", 5000);
    await rejects(() => addPayment(admin, id, karim.id, 4000, date, VAULT), "VAULT_EMPTY");
    await addPayment(admin, id, karim.id, 600, date, VAULT);
    assert.equal(await vault(), 0);
    assert.deepEqual((await getVault(admin)).lines.filter((l) => l.jobId === id).map((l) => l.amount).sort((a, b) => a - b), [-6000, -900, -600, 11500]);
  });
  it("expenses already covered by an older, larger payment are not paid twice", async () => {
    const db = await getDb();
    const job = await newJob("Ancien paiement complet");
    const old = await addExpense(admin, job, { what: "Fer", amount: 300, date, paidBy: ahmed.id });
    await finishJob(admin, job, 1300, cashier.id);
    await db.query("insert into job_payments (job_id, user_id, amount, paid_on, paid_from) values ($1, $2, 900, $3, $4)", [job, ahmed.id, date, admin.id]);
    assert.equal((await getMyExpenses(ahmed, job))[0].state, "returned");
    await rejects(() => requestCash(ahmed, old), "PAID_BACK");
    const next = await addExpense(admin, job, { what: "Bois", amount: 100, date: "2026-12-21", paidBy: ahmed.id });
    assert.deepEqual((await getMyExpenses(ahmed, job)).map((e) => [e.id === next, e.state]), [[false, "returned"], [true, "unpaid"]]);
  });
});

describe("upgrading the live database", () => {
  it("adds the new tables to an existing one and keeps its jobs; running it again changes nothing", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite();
    const before = SCHEMA_STATEMENTS.slice(0, SCHEMA_STATEMENTS.findIndex((q) => q.includes("create table job_workers")));
    for (const q of before) await pg.query(q);
    await pg.query("insert into jobs (title, status) values ('Ancien chantier', 'in_progress')");
    for (let i = 0; i < 2; i++) for (const q of SCHEMA_STATEMENTS) await pg.query(q);
    const r = await pg.query<{ title: string; open: boolean; price_centimes: null }>("select title, open, price_centimes from jobs");
    assert.deepEqual(r.rows, [{ title: "Ancien chantier", open: false, price_centimes: null }]);
    assert.ok(await getDb());
  });
  it("turns on cash requests and the vault in a database that already has jobs with money", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite();
    for (const q of SCHEMA_STATEMENTS.filter((q) => !q.includes("vault_moves"))) await pg.query(q);
    await pg.query("insert into users (id, username, full_name, role, password_hash) values ('00000000-0000-4000-8000-000000000001', 'a', 'A', 'admin', 'x')");
    await pg.query("insert into jobs (id, title) values ('00000000-0000-4000-8000-000000000002', 'Chantier')");
    const note = "insert into notifications (user_id, kind, job_id) values ('00000000-0000-4000-8000-000000000001', $1, '00000000-0000-4000-8000-000000000002')";
    await pg.query(note, ["expense"]);
    await assert.rejects(pg.query(note, ["cash_request"]));
    for (let i = 0; i < 2; i++) for (const q of SCHEMA_STATEMENTS) await pg.query(q);
    await pg.query(note, ["cash_request"]);
    await assert.rejects(pg.query(note, ["bogus"]));
    assert.equal((await pg.query("select 1 from notifications")).rows.length, 2);
  });
  it("an expense saved before types existed keeps its text and can still be edited", async () => {
    const db = await getDb();
    const job = await newJob("Avant les types");
    const [e] = await db.query("insert into job_expenses (job_id, what, amount, spent_on, paid_by, confirmed) values ($1, 'Transport', 500, $2, $3, true) returning id", [job, date, ahmed.id]);
    const [old] = (await getJobMoney(admin, job)).expenses;
    assert.deepEqual([old.type, old.what], ["", "Transport"]);
    await updateExpense(admin, e.id, { type: "transport", what: "Camion de sable", amount: 500, date, paidBy: ahmed.id });
    const [now] = (await getJobMoney(admin, job)).expenses;
    assert.deepEqual([now.type, now.what], ["transport", "Camion de sable"]);
  });
});
