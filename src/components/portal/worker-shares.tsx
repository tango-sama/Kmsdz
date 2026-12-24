"use client";

import { useState } from "react";
import { parseShare } from "@/lib/portal/money";
import { usePortal } from "./portal-provider";

type Worker = { id: string; fullName: string };

/** Who works on the job and each person's percentage of the profit. The server checks the same rules again. */
export function WorkerShares({ workers, current, defaultOpen }: { workers: Worker[]; current: (Worker & { share: number })[]; defaultOpen: boolean }) {
  const { t } = usePortal();
  const w = t.work;
  // someone already on the job stays listed even if the account was deactivated since
  const all = [...workers.map((x) => ({ ...x, active: true })), ...current.filter((c) => !workers.some((x) => x.id === c.id)).map((c) => ({ ...c, active: false }))];
  const [chosen, setChosen] = useState<string[]>(current.map((c) => c.id));
  const [shares, setShares] = useState<Record<string, string>>(Object.fromEntries(current.map((c) => [c.id, String(c.share / 100)])));
  const total = chosen.reduce((n, id) => n + parseShare(shares[id] ?? ""), 0);

  return (
    <fieldset className="rounded-2xl border border-ink/10 p-4">
      <legend className="px-2 text-sm font-bold text-ink-700">{w.who}</legend>
      {all.length === 0 ? <p className="text-sm font-semibold text-amber-700">{t.audience.noWorkers}</p> : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {all.map((x) => {
            const on = chosen.includes(x.id);
            return (
              <li key={x.id} className={`flex min-h-14 items-center gap-3 rounded-xl border-2 px-3 py-1.5 ${on ? "border-brand bg-brand-50" : "border-ink/10"}`}>
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-2 text-sm font-bold">
                  <input type="checkbox" name="workerIds" value={x.id} checked={on} onChange={() => setChosen(on ? chosen.filter((i) => i !== x.id) : [...chosen, x.id])} className="h-5 w-5 accent-brand" />
                  <span className="truncate">{x.fullName}{!x.active && ` (${w.inactive})`}</span>
                </label>
                {on && <input name={`share_${x.id}`} aria-label={`${w.shareOf} ${x.fullName}`} placeholder="%" inputMode="decimal" dir="ltr" maxLength={6} value={shares[x.id] ?? ""} onChange={(e) => setShares({ ...shares, [x.id]: e.target.value })} className="field !w-20 !px-2 !py-2 text-center" />}
              </li>
            );
          })}
        </ul>
      )}
      {chosen.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className={`text-sm font-extrabold ${total > 10000 ? "text-red-600" : ""}`}>{w.total}: <span className="ltr-isolate">{total / 100}%</span></p>
          <button type="button" className="chip" onClick={() => setShares({ ...shares, ...Object.fromEntries(chosen.map((id) => [id, String(Math.floor(10000 / chosen.length) / 100)])) })}>{w.even}</button>
        </div>
      )}
      <p className="mt-2 text-xs text-ink-500">{w.shareHint}</p>
      <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2.5 border-t border-ink/10 pt-3 text-sm font-bold">
        <input type="checkbox" name="open" defaultChecked={defaultOpen} className="h-5 w-5 accent-brand" />{w.openLabel}
      </label>
      <p className="text-xs text-ink-500">{w.openHint}</p>
    </fieldset>
  );
}
