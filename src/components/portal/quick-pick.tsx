"use client";

import { useEffect, useState } from "react";
import { fmtAmount, parseAmount, plainAmount } from "@/lib/portal/money";

const field = (id: string) => document.getElementById(id) as HTMLInputElement | null;
function setField(id: string, value: string) {
  const el = field(id);
  if (!el) return;
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** One-tap buttons that fill the text or date field with this id. Typing something else still works. */
export function QuickPick({ target, options }: { target: string; options: { value: string; label: string }[] }) {
  const [value, setValue] = useState("");
  useEffect(() => {
    const el = field(target);
    if (!el) return;
    const read = () => setValue(el.value);
    const afterReset = () => setTimeout(read);
    read();
    el.addEventListener("input", read);
    el.form?.addEventListener("reset", afterReset);
    return () => { el.removeEventListener("input", read); el.form?.removeEventListener("reset", afterReset); };
  }, [target]);
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {options.map((o) => <button key={o.label} type="button" className="chip" aria-pressed={value === o.value} onClick={() => setField(target, o.value)}>{o.label}</button>)}
    </div>
  );
}

const STEPS = [500, 1000, 5000, 10000];

/** +500, +1 000... add to the amount already typed. */
export function AmountSteps({ target, clear }: { target: string; clear: string }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {STEPS.map((n) => <button key={n} type="button" className="chip" onClick={() => setField(target, plainAmount((parseAmount(field(target)?.value ?? "") ?? 0) + n * 100))}><span className="ltr-isolate">+{fmtAmount(n * 100)}</span></button>)}
      <button type="button" className="chip" onClick={() => setField(target, "")}>{clear}</button>
    </div>
  );
}
