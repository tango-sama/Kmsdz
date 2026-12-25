import type { ReactNode } from "react";
import { ChevronDown, FileText, Plus } from "lucide-react";
import type { Locale } from "@/i18n/config";
import { algeriaDay, fmtDate, type PortalDict } from "@/i18n/portal";
import type { Expense, MyMoney, Payment } from "@/lib/portal/job-money";
import type { Job } from "@/lib/portal/jobs";
import { plainAmount, type Account } from "@/lib/portal/money";
import {
  addExpenseAction, addPaymentAction, addWorkerAction, applyAction, confirmExpensesAction, declineApplicationAction, declineCashAction, deleteExpenseAction,
  deletePaymentAction, finishJobAction, payCashAction, requestCashAction, updateExpenseAction, withdrawAction,
} from "@/app/[locale]/(portal)/portal/actions";
import { ActionForm } from "./action-form";
import { Money } from "./bits";
import { ExpenseFields } from "./expense-fields";
import { QuickPick } from "./quick-pick";

type Named = { id: string; fullName: string };
const small = "btn btn-outline !min-h-11 !px-3 !py-1.5 !text-sm";
const green = "btn !min-h-11 !bg-green-700 !px-4 !py-1.5 !text-sm text-white hover:!bg-green-800";

function Fold({ label, className = small, children }: { label: ReactNode; className?: string; children: ReactNode }) {
  return (
    <details className="group open:basis-full">
      <summary className={`${className} w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>{label}<ChevronDown className="h-4 w-4 transition group-open:rotate-180" aria-hidden /></summary>
      <div className="mt-3 rounded-2xl border border-ink/10 bg-white p-4 text-ink">{children}</div>
    </details>
  );
}

/* ---------------- workers and applications ---------------- */

const ShareField = ({ t, id, name, left }: { t: PortalDict; id: string; name: string; left: number }) => (
  <input id={id} name="share" required inputMode="decimal" dir="ltr" maxLength={6} aria-label={`${t.work.shareOf} ${name}`} placeholder="%" defaultValue={left > 0 && left < 10000 ? String(left / 100) : ""} className="field !w-24 !px-2 !py-2 text-center" />
);

export function QuickAddWorker({ t, jobId, workers, left }: { t: PortalDict; jobId: string; workers: Named[]; left: number }) {
  if (!workers.length) return null;
  return (
    <div className="mt-6 border-t border-ink/10 pt-4">
      <p className="label">{t.work.addWorker}</p>
      <div className="flex flex-wrap gap-2">
        {workers.map((w) => (
          <Fold key={w.id} label={<><Plus className="h-4 w-4" aria-hidden />{w.fullName}</>}>
            <ActionForm action={addWorkerAction} className="flex flex-wrap items-center gap-3" submitLabel={t.common.add} submitClassName={green}>
              <input type="hidden" name="jobId" value={jobId} /><input type="hidden" name="userId" value={w.id} />
              <label className="text-sm font-bold" htmlFor={`add-${w.id}`}>{t.work.share}</label><ShareField t={t} id={`add-${w.id}`} name={w.fullName} left={left} />
            </ActionForm>
          </Fold>
        ))}
      </div>
    </div>
  );
}

export function Applications({ t, jobId, list, left }: { t: PortalDict; jobId: string; list: Named[]; left: number }) {
  if (!list.length) return null;
  return (
    <section className="card mt-6 p-5 sm:p-6" aria-labelledby="apps">
      <h2 id="apps" className="mb-3 text-lg font-extrabold">{t.work.applications}</h2>
      <ul className="space-y-3">
        {list.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-3 rounded-2xl border-2 border-dashed border-amber-400 bg-amber-50 p-4">
            <span className="flex-1 basis-32 font-extrabold">{a.fullName}</span>
            <ActionForm action={addWorkerAction} className="flex flex-wrap items-center gap-2" submitLabel={t.work.accept} submitClassName={green} inline>
              <input type="hidden" name="jobId" value={jobId} /><input type="hidden" name="userId" value={a.id} />
              <label className="text-sm font-bold" htmlFor={`app-${a.id}`}>{t.work.share}</label><ShareField t={t} id={`app-${a.id}`} name={a.fullName} left={left} />
            </ActionForm>
            <ActionForm action={declineApplicationAction} submitLabel={t.work.decline} submitClassName={small} inline>
              <input type="hidden" name="jobId" value={jobId} /><input type="hidden" name="userId" value={a.id} />
            </ActionForm>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ApplyCard({ t, jobId, applied }: { t: PortalDict; jobId: string; applied: boolean }) {
  return applied ? (
    <section className="mt-6 rounded-2xl border-2 border-dashed border-amber-400 bg-amber-50 p-5">
      <p className="mb-3 font-bold text-amber-900">{t.work.applied}</p>
      <ActionForm key="withdraw" action={withdrawAction} submitLabel={t.work.withdraw} submitClassName={small}><input type="hidden" name="jobId" value={jobId} /></ActionForm>
    </section>
  ) : (
    <section className="card mt-6 p-5">
      <p className="mb-3 font-semibold">{t.work.applyHint}</p>
      <ActionForm key="apply" action={applyAction} submitLabel={t.work.apply}><input type="hidden" name="jobId" value={jobId} /></ActionForm>
    </section>
  );
}

/* ---------------- money ---------------- */

const Figure = ({ label, children, tone = "" }: { label: string; children: ReactNode; tone?: string }) => (
  <div><dt className="text-sm text-white/70">{label}</dt><dd className={`text-xl font-extrabold sm:text-2xl ${tone}`}>{children}</dd></div>
);

/** Yellow waits for an admin, red is money its payer has not got back, green has been paid back. */
const tones: Record<Expense["state"], [box: string, text: string]> = {
  waiting: ["border-2 border-dashed border-amber-400 bg-amber-50", "text-amber-900"],
  unpaid: ["border-2 border-red-400 bg-red-50", "text-red-700"],
  requested: ["border-2 border-red-400 bg-red-50", "text-red-700"],
  returned: ["border border-green-300 bg-green-50", "text-green-800"],
};

function ExpenseList({ t, locale, jobId, meId, vault, expenses, payers, workers }: { t: PortalDict; locale: Locale; jobId: string; meId: string; vault?: number; expenses: Expense[]; payers?: Named[]; workers: Named[] }) {
  const w = t.work;
  if (!expenses.length) return <p className="mt-4 text-sm text-ink-500">{w.noExpenses}</p>;
  return (
    <ul className="mt-4 space-y-3">
      {expenses.map((e) => (
        <li key={e.id} className={`rounded-2xl p-4 ${tones[e.state][0]}`}>
          <div className="flex items-baseline justify-between gap-3"><h3 dir="auto" className="min-w-0 whitespace-pre-line break-words font-extrabold">{e.what}</h3><b className={`text-lg ${e.confirmed ? tones[e.state][1] : ""}`}><Money v={e.amount} t={t} /></b></div>
          <p className={`text-sm font-bold ${tones[e.state][1]}`}>
            {e.state === "waiting" ? w.waiting : e.state === "requested" ? w.requested : e.state === "unpaid" ? (e.paidBy === meId ? w.myUnpaid : w.unpaid) : e.returnedBy === undefined ? w.covered : <>{w.returnedBy}: <bdi>{e.returnedBy ?? w.vault}</bdi></>}
          </p>
          {e.confirmed && <p className="text-sm text-ink-600">{e.receivedBy ? w.deducted : w.counted}</p>}
          {e.receivedBy && <p className="text-sm">{w.receivedBy}: <b>{e.receivedByName}</b></p>}
          <p className="text-sm text-ink-600">{e.type && `${w.types[e.type]} · `}{payers && <>{w.paidBy}: <b className="text-ink">{e.paidByName}</b> · </>}{fmtDate(e.date, locale)}{!e.hasReceipt && ` · ${w.noReceipt}`}</p>
          <div className="mt-3 flex flex-wrap items-start gap-2">
            {payers && !e.confirmed && (
              <ActionForm action={confirmExpensesAction} submitLabel={w.confirm} submitClassName={green} inline>
                <input type="hidden" name="jobId" value={jobId} /><input type="hidden" name="seen" value={`${e.id}:${e.amount}:${e.receivedBy ?? ""}`} />
              </ActionForm>
            )}
            {e.state === "unpaid" && e.paidBy === meId && (
              <ActionForm action={requestCashAction} submitLabel={w.cash} submitClassName={green} inline><input type="hidden" name="id" value={e.id} /></ActionForm>
            )}
            {payers && e.state === "requested" && (
              <>
                <Fold label={w.cashAccept} className={green}>
                  <ActionForm action={payCashAction} className="space-y-3" submitLabel={<>{w.cashAccept} · <Money v={e.amount} t={t} /></>}>
                    <input type="hidden" name="id" value={e.id} /><input type="hidden" name="seen" value={e.amount} />
                    <fieldset><legend className="label">{w.cashSource}</legend>
                      <div className="flex flex-wrap gap-2">
                        <label className="chip"><input type="radio" name="source" value="vault" required className="sr-only" />{w.vault} (<Money v={vault ?? 0} t={t} />)</label>
                        {e.paidBy !== meId && <label className="chip"><input type="radio" name="source" value="own" required className="sr-only" />{w.own}</label>}
                      </div>
                      {e.paidBy !== meId && <p className="mt-1.5 text-xs text-ink-500">{w.cashHint}</p>}</fieldset>
                  </ActionForm>
                </Fold>
                <ActionForm action={declineCashAction} submitLabel={w.decline} submitClassName={small} inline><input type="hidden" name="id" value={e.id} /></ActionForm>
              </>
            )}
            {e.hasReceipt && <a href={`/api/portal/receipts/${e.id}`} target="_blank" rel="noopener" className={small}><FileText className="h-4 w-4" aria-hidden />{w.openReceipt}</a>}
            {(payers ? e.returnedBy === undefined : !e.confirmed) && (
              <>
                <ActionForm action={deleteExpenseAction} submitLabel={t.common.delete} submitClassName={`${small} hover:!border-red-500 hover:!text-red-600`} confirm={w.confirmDeleteExpense} inline>
                  <input type="hidden" name="id" value={e.id} />
                </ActionForm>
                <Fold label={t.common.edit}>
                  <ActionForm action={updateExpenseAction} className="space-y-4" submitLabel={t.common.save} closeOnSuccess>
                    <input type="hidden" name="id" value={e.id} />
                    <ExpenseFields key={JSON.stringify(e)} t={t} expense={e} payers={payers} workers={workers} />
                  </ActionForm>
                </Fold>
              </>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

const AddExpense = ({ t, jobId, payers, workers }: { t: PortalDict; jobId: string; payers?: Named[]; workers: Named[] }) => (
  <Fold label={<><Plus className="h-4 w-4" aria-hidden />{payers ? t.work.addExpense : t.work.addMine}</>} className="btn btn-primary !text-ink">
    <ActionForm action={addExpenseAction} className="space-y-4" submitLabel={t.common.save} resetOnSuccess closeOnSuccess>
      <input type="hidden" name="jobId" value={jobId} />
      <ExpenseFields t={t} payers={payers} workers={workers} />
    </ActionForm>
  </Fold>
);

export function AdminMoney({ t, locale, job, meId, vault, account: a, expenses, payments, payers }: { t: PortalDict; locale: Locale; job: Job; meId: string; vault: number; account: Account; expenses: Expense[]; payments: Payment[]; payers: Named[] }) {
  const w = t.work;
  const waiting = expenses.filter((e) => !e.confirmed);
  const loss = a.profit !== null && a.profit < 0;
  const costPart = a.price ? Math.min(100, (a.cost / a.price) * 100) : 0;
  const finished = job.status === "done" && a.price !== null;
  return (
    <>
      <section className="mt-6 rounded-2xl bg-ink p-5 text-white sm:p-6">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Figure label={w.price}>{a.price === null ? "—" : <Money v={a.price} t={t} />}</Figure>
          <Figure label={w.cost}><Money v={a.cost} t={t} /></Figure>
          <Figure label={loss ? w.loss : w.profit} tone={loss ? "text-red-300" : "text-brand"}>{a.profit === null ? "—" : <Money v={Math.abs(a.profit)} t={t} />}</Figure>
        </dl>
        {a.price !== null && (
          <div className="mt-4 flex h-3 overflow-hidden rounded-full bg-white/20" aria-hidden>
            {loss ? <span className="w-full bg-red-300" /> : <><span className="bg-white" style={{ width: `${costPart}%` }} /><span className="flex-1 bg-brand" /></>}
          </div>
        )}
        <div className="mt-3 space-y-1 text-sm text-white/75">
          {a.price === null && <p>{w.noPrice}</p>}
          {a.price !== null && <p>{w.collectedBy}: <b><bdi>{a.collector?.name ?? w.vault}</bdi></b></p>}
          {loss && <p>{w.lossNote}</p>}
          {a.price !== null && job.status !== "done" && <p>{w.provisional}</p>}
          {waiting.length > 0 && <p className="font-bold text-amber-300">{w.waitingSum}: <Money v={waiting.reduce((n, e) => n + e.amount, 0)} t={t} /></p>}
        </div>
        {job.workers.length > 0 && (
          <div className="mt-4">
            <Fold label={finished ? w.editPrice : w.finish} className="btn btn-primary !text-ink">
              <ActionForm action={finishJobAction} className="space-y-3" submitLabel={t.common.save} closeOnSuccess>
                <input type="hidden" name="jobId" value={job.id} />
                <label className="label" htmlFor="price">{w.priceField}</label>
                <input key={a.price} id="price" name="price" required inputMode="decimal" dir="ltr" maxLength={16} defaultValue={a.price === null ? "" : plainAmount(a.price)} className="field text-start" />
                <fieldset key={a.collector?.id ?? (a.price === null ? "none" : "vault")}><legend className="label">{w.collector}</legend>
                  <div className="flex flex-wrap gap-2">
                    <label className="chip"><input type="radio" name="priceTo" value="vault" required defaultChecked={a.price !== null && !a.collector} className="sr-only" />{w.vault}</label>
                    {(a.collector && !payers.some((p) => p.id === a.collector?.id) ? [...payers, { id: a.collector.id, fullName: a.collector.name }] : payers).map((p) => <label key={p.id} className="chip"><input type="radio" name="priceTo" value={p.id} required defaultChecked={a.collector?.id === p.id} className="sr-only" />{p.fullName}</label>)}
                  </div>
                  <p className="mt-1.5 text-xs text-ink-500">{w.collectorHint}</p></fieldset>
                <p className="text-xs text-ink-500">{w.finishHint}</p>
              </ActionForm>
            </Fold>
          </div>
        )}
      </section>

      <section className="card mt-6 p-5 sm:p-6" aria-labelledby="exp">
        <h2 id="exp" className="mb-3 text-lg font-extrabold">{w.expenses}</h2>
        <div className="flex flex-wrap items-start gap-2">
          <AddExpense t={t} jobId={job.id} payers={payers} workers={job.workers} />
          {waiting.length > 1 && (
            <ActionForm action={confirmExpensesAction} submitLabel={`${w.confirmAll} (${waiting.length})`} submitClassName="btn !bg-green-700 text-white hover:!bg-green-800" inline>
              <input type="hidden" name="jobId" value={job.id} />
              {waiting.map((e) => <input key={e.id} type="hidden" name="seen" value={`${e.id}:${e.amount}:${e.receivedBy ?? ""}`} />)}
            </ActionForm>
          )}
        </div>
        <ExpenseList t={t} locale={locale} jobId={job.id} meId={meId} vault={vault} expenses={expenses} payers={payers} workers={job.workers} />
      </section>

      <section className="card mt-6 p-5 sm:p-6" aria-labelledby="acc">
        <h2 id="acc" className="text-lg font-extrabold">{w.account}</h2>
        <p className="text-sm text-ink-500">{w.accountHint}</p>
        {a.rows.length === 0 ? <p className="mt-3 text-sm text-ink-500">{w.emptyAccount}</p> : (
          <ul className="mt-2 divide-y divide-ink/10">
            {a.rows.map((r) => (
              <li key={r.id} className="py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3"><h3 className="font-extrabold">{r.name}</h3>
                  {r.owed === 0 ? (a.price !== null || r.received > 0 || r.advance > 0) && <b className="text-green-700">{w.settled}</b> : <span className="text-sm text-ink-500">{r.owed >= 0 ? w.owed : r.collected > 0 ? w.holds : a.price === null ? w.advanceLeft : w.over} <b className="text-xl text-ink"><Money v={Math.abs(r.owed)} t={t} /></b></span>}</div>
                <dl className="mt-1 max-w-md text-sm text-ink-600">
                  <div className="flex justify-between gap-3"><dt>{w.paid}</dt><dd><Money v={r.paid} t={t} /></dd></div>
                  {r.collected > 0 && <div className="flex justify-between gap-3"><dt>{w.collected}</dt><dd><Money v={r.collected} t={t} /></dd></div>}
                  {r.gave > 0 && <div className="flex justify-between gap-3"><dt>{w.gave}</dt><dd><Money v={r.gave} t={t} /></dd></div>}
                  <div className="flex justify-between gap-3"><dt>{w.profitShare}{r.share !== null && <> (<span className="ltr-isolate">{r.share / 100}%</span>)</>}</dt><dd>{a.profit === null ? "—" : <Money v={r.profit} t={t} />}</dd></div>
                  <div className="flex justify-between gap-3"><dt>{w.received}</dt><dd><Money v={r.received} t={t} /></dd></div>
                  {r.advance > 0 && <div className="flex justify-between gap-3"><dt>{w.advance}</dt><dd><Money v={r.advance} t={t} /></dd></div>}
                  {r.unreturned > 0 && <div className="flex justify-between gap-3 font-bold text-red-700"><dt>{w.unreturned}</dt><dd><Money v={r.unreturned} t={t} /></dd></div>}
                </dl>
                {r.payable > 0 && (
                  <div className="mt-3">
                    <Fold label={w.pay} className="btn btn-dark !py-2 !text-sm">
                      <ActionForm action={addPaymentAction} className="space-y-3" submitLabel={t.common.save} closeOnSuccess>
                        <input type="hidden" name="jobId" value={job.id} /><input type="hidden" name="userId" value={r.id} />
                        <fieldset><legend className="label">{w.giver}</legend>
                          <div className="flex flex-wrap gap-2">
                            <label className="chip"><input type="radio" name="paidFrom" value="vault" required className="sr-only" />{w.vault}</label>
                            {payers.filter((p) => p.id !== r.id).map((p) => <label key={p.id} className="chip"><input type="radio" name="paidFrom" value={p.id} required className="sr-only" />{p.fullName}</label>)}
                          </div>
                          <p className="mt-1.5 text-xs text-ink-500">{w.giverHint}</p></fieldset>
                        <div key={r.payable}><label className="label" htmlFor={`pay-${r.id}`}>{w.amount}</label>
                          <input id={`pay-${r.id}`} name="amount" required inputMode="decimal" dir="ltr" maxLength={16} defaultValue={plainAmount(r.payable)} className="field text-start" />
                          <QuickPick target={`pay-${r.id}`} options={[{ value: plainAmount(r.payable), label: w.full }, { value: plainAmount(Math.ceil(r.payable / 2)), label: w.half }]} /></div>
                        <div><label className="label" htmlFor={`payd-${r.id}`}>{w.date}</label><input id={`payd-${r.id}`} name="date" type="date" dir="ltr" required defaultValue={algeriaDay()} className="field text-start" /></div>
                      </ActionForm>
                    </Fold>
                  </div>
                )}
              </li>
            ))}
            {a.company > 0 && <li className="flex justify-between gap-3 py-4 font-extrabold"><span>{w.company}</span><Money v={a.company} t={t} /></li>}
          </ul>
        )}
        {payments.length > 0 && (
          <>
            <h3 className="mt-2 border-t border-ink/10 pt-4 font-extrabold">{w.payments}</h3>
            <ul>
              {payments.map((p) => (
                <li key={p.id} className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm">
                  <span><b>{p.name}</b> · <Money v={p.amount} t={t} /> · {fmtDate(p.date, locale)}<span className="block text-ink-500">{w.from}: <bdi>{p.fromName ?? w.vault}</bdi>{p.expense && <> · {w.payback}: <bdi>{p.expense}</bdi></>}</span></span>
                  <ActionForm action={deletePaymentAction} submitLabel={t.common.delete} submitClassName={small} confirm={w.confirmDeletePayment} inline><input type="hidden" name="id" value={p.id} /></ActionForm>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}

/** A worker sees their own amounts only. The price, the profit and everyone else's money never reach this component. */
export function WorkerMoney({ t, locale, job, meId, canAdd, money, expenses, labour }: { t: PortalDict; locale: Locale; job: Job; meId: string; canAdd: boolean; money: MyMoney | null; expenses: Expense[]; labour: { id: string; what: string; amount: number; date: string }[] }) {
  const w = t.work;
  const others = job.workers.filter((x) => x.id !== meId);
  const waiting = expenses.filter((e) => !e.confirmed).reduce((n, e) => n + e.amount, 0);
  return (
    <>
      <section className="mt-6 rounded-2xl bg-ink p-5 text-white sm:p-6">
        <h2 className="mb-3 text-lg font-extrabold">{w.myAccount}</h2>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Figure label={w.myPaid}><Money v={money?.paid ?? 0} t={t} /></Figure>
          <Figure label={w.myReceived}><Money v={money?.received ?? 0} t={t} /></Figure>
          {!!money?.collected && <Figure label={w.myCollected}><Money v={money.collected} t={t} /></Figure>}
          <Figure label={(money?.owed ?? 0) >= 0 ? w.myOwed : money?.collected ? w.myHolds : job.status === "done" ? w.myOver : w.myAdvance} tone="text-brand"><Money v={Math.abs(money?.owed ?? 0)} t={t} /></Figure>
        </dl>
        {waiting > 0 && <p className="mt-3 text-sm font-bold text-amber-300">{w.waitingSum}: <Money v={waiting} t={t} /></p>}
        {job.status !== "done" && <p className="mt-2 text-sm text-white/75">{w.provisional}</p>}
      </section>
      {labour.length > 0 && (
        <section className="card mt-6 p-5 sm:p-6" aria-labelledby="labour">
          <h2 id="labour" className="text-lg font-extrabold">{w.myLabour}</h2>
          <ul className="mt-2 divide-y divide-ink/10">
            {labour.map((x) => <li key={x.id} className="flex items-baseline justify-between gap-3 py-3"><span className="min-w-0 text-sm text-ink-500"><b dir="auto" className="block break-words text-base text-ink">{x.what}</b>{fmtDate(x.date, locale)}</span><b><Money v={x.amount} t={t} /></b></li>)}
          </ul>
        </section>
      )}
      <section className="card mt-6 p-5 sm:p-6" aria-labelledby="mine">
        <h2 id="mine" className="mb-3 text-lg font-extrabold">{w.myExpenses}</h2>
        {canAdd && <AddExpense t={t} jobId={job.id} workers={others} />}
        <ExpenseList t={t} locale={locale} jobId={job.id} meId={meId} expenses={expenses} workers={others} />
      </section>
    </>
  );
}
