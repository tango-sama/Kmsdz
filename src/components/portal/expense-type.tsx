"use client";

import { useEffect, useRef, useState } from "react";
import { EXPENSE_TYPES, type ExpenseType } from "@/lib/portal/types";
import { usePortal } from "./portal-provider";

type Named = { id: string; fullName: string };

/** The type of an expense. Labour also asks which worker received the money, because it comes off that worker's balance. */
export function ExpenseTypeFields({ type, receivedBy, workers }: { type: ExpenseType | ""; receivedBy: string | null; workers: Named[] }) {
  const w = usePortal().t.work;
  const [chosen, setChosen] = useState(type);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = ref.current?.closest("form");
    const reset = () => setChosen(type);
    form?.addEventListener("reset", reset);
    return () => form?.removeEventListener("reset", reset);
  }, [type]);
  return (
    <div ref={ref} className="space-y-4">
      <fieldset><legend className="label">{w.type}</legend>
        <div className="flex flex-wrap gap-2">
          {([...EXPENSE_TYPES, ""] as const).map((x) => <label key={x} className="chip"><input type="radio" name="type" value={x} defaultChecked={type === x} onChange={() => setChosen(x)} className="sr-only" />{x ? w.types[x] : w.otherType}</label>)}
        </div></fieldset>
      {chosen === "labour" && (
        <fieldset><legend className="label">{w.receiver}</legend>
          {workers.length === 0 ? <p className="text-sm font-semibold text-amber-700">{w.noReceiver}</p> : (
            <div className="flex flex-wrap gap-2">
              {workers.map((p) => <label key={p.id} className="chip"><input type="radio" name="receivedBy" value={p.id} required defaultChecked={receivedBy === p.id} className="sr-only" />{p.fullName}</label>)}
            </div>
          )}
          <p className="mt-1.5 text-xs text-ink-500">{w.labourHint}</p></fieldset>
      )}
    </div>
  );
}
