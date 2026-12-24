import type { Expense } from "@/lib/portal/job-money";
import { plainAmount } from "@/lib/portal/money";
import { algeriaDay, type PortalDict } from "@/i18n/portal";
import { ExpenseTypeFields } from "./expense-type";
import { FileInput } from "./file-input";
import { AmountSteps, QuickPick } from "./quick-pick";

/** `payers` is given to admins only; a worker's expense is always under their own name. */
export function ExpenseFields({ t, expense, payers, workers }: { t: PortalDict; expense?: Expense; payers?: { id: string; fullName: string }[]; workers: { id: string; fullName: string }[] }) {
  const w = t.work;
  const k = expense?.id ?? "new";
  const names = payers && expense && !payers.some((p) => p.id === expense.paidBy) ? [...payers, { id: expense.paidBy, fullName: expense.paidByName }] : payers;
  // whoever already received this labour money stays listed even after leaving the job
  const receivers = expense?.receivedBy && !workers.some((p) => p.id === expense.receivedBy) ? [...workers, { id: expense.receivedBy, fullName: expense.receivedByName ?? "" }] : workers;
  return (
    <div className="space-y-4">
      <ExpenseTypeFields type={expense?.type ?? ""} receivedBy={expense?.receivedBy ?? null} workers={receivers} />
      <div><label className="label" htmlFor={`what-${k}`}>{w.what}</label>
        <textarea id={`what-${k}`} name="what" required minLength={2} maxLength={500} rows={2} placeholder={w.whatHint} defaultValue={expense?.what} className="field resize-y" /></div>
      <div><label className="label" htmlFor={`amount-${k}`}>{w.amount}</label>
        <input id={`amount-${k}`} name="amount" required inputMode="decimal" dir="ltr" maxLength={16} defaultValue={expense && plainAmount(expense.amount)} className="field text-start" />
        <AmountSteps target={`amount-${k}`} clear={w.clear} /></div>
      {names ? (
        <fieldset><legend className="label">{w.payer}</legend>
          <div className="flex flex-wrap gap-2">
            {names.map((p) => <label key={p.id} className="chip"><input type="radio" name="paidBy" value={p.id} required defaultChecked={expense?.paidBy === p.id} className="sr-only" />{p.fullName}</label>)}
          </div></fieldset>
      ) : <p className="text-sm font-semibold text-ink-600">{w.mineHint}</p>}
      <div><label className="label" htmlFor={`date-${k}`}>{w.date}</label>
        <input id={`date-${k}`} name="date" type="date" dir="ltr" required defaultValue={expense?.date ?? algeriaDay()} className="field text-start" />
        <QuickPick target={`date-${k}`} options={[{ value: algeriaDay(), label: w.today }, { value: algeriaDay(1), label: w.yesterday }]} /></div>
      <div><label className="label" htmlFor={`receipt-${k}`}>{w.receipt}</label>
        <FileInput id={`receipt-${k}`} name="receipt" accept="image/jpeg,image/png,image/webp,application/pdf" required={false} />
        <p className="mt-1.5 text-xs text-ink-500">{w.receiptHint}</p>
        {expense?.hasReceipt && <label className="mt-2 flex min-h-11 items-center gap-2.5 text-sm font-bold"><input type="checkbox" name="removeReceipt" className="h-5 w-5 accent-brand" />{w.removeReceipt}</label>}</div>
    </div>
  );
}
