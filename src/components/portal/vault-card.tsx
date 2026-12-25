import Link from "next/link";
import { ArrowDownToLine, ArrowUpFromLine } from "lucide-react";
import type { Locale } from "@/i18n/config";
import { algeriaDay, fmtDate, type PortalDict } from "@/i18n/portal";
import type { getVault } from "@/lib/portal/job-money";
import { deleteVaultMoveAction, moveVaultAction } from "@/app/[locale]/(portal)/portal/actions";
import { ActionForm } from "./action-form";
import { Balance } from "./bits";

type Vault = Awaited<ReturnType<typeof getVault>>;

/** The company's money (admins only): what it holds, putting money in or taking it out, and the latest movements. */
export function VaultCard({ t, locale, vault, payers }: { t: PortalDict; locale: Locale; vault: Vault; payers: { id: string; fullName: string }[] }) {
  const w = t.work;
  return (
    <section className="mb-6 rounded-2xl bg-ink p-5 text-white sm:p-6" aria-labelledby="vault">
      <h2 id="vault" className="font-bold text-white/75">{w.vault}</h2>
      <p className="mt-1 w-fit rounded-xl bg-white px-3 py-1 text-3xl font-extrabold"><Balance v={vault.total} t={t} /></p>
      <div className="mt-4 flex flex-wrap items-start gap-2">
        {(["in", "out"] as const).map((dir) => (
          <details key={dir} className="group open:basis-full">
            <summary className={`btn ${dir === "in" ? "btn-primary !text-ink" : "!bg-white !text-ink"} w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
              {dir === "in" ? <ArrowDownToLine className="h-4 w-4" aria-hidden /> : <ArrowUpFromLine className="h-4 w-4" aria-hidden />}{dir === "in" ? w.vaultIn : w.vaultOut}
            </summary>
            <div className="mt-3 rounded-2xl bg-white p-4 text-ink">
              <ActionForm action={moveVaultAction} className="space-y-4" submitLabel={t.common.save} resetOnSuccess closeOnSuccess>
                <input type="hidden" name="direction" value={dir} />
                <div><label className="label" htmlFor={`va-${dir}`}>{w.amount}</label><input id={`va-${dir}`} name="amount" required inputMode="decimal" dir="ltr" maxLength={16} className="field text-start" /></div>
                <fieldset><legend className="label">{dir === "in" ? w.vaultFrom : w.vaultTo}</legend>
                  <div className="flex flex-wrap gap-2">
                    {[{ id: "", fullName: w.nobody }, ...payers].map((p) => <label key={p.id} className="chip"><input type="radio" name="userId" value={p.id} defaultChecked={!p.id} className="sr-only" />{p.fullName}</label>)}
                  </div>
                  <p className="mt-1.5 text-xs text-ink-500">{dir === "in" ? w.vaultInHint : w.vaultOutHint}</p></fieldset>
                <div><label className="label" htmlFor={`vn-${dir}`}>{w.note}</label><input id={`vn-${dir}`} name="note" dir="auto" maxLength={200} className="field" /></div>
                <div><label className="label" htmlFor={`vd-${dir}`}>{w.date}</label><input id={`vd-${dir}`} name="date" type="date" dir="ltr" required defaultValue={algeriaDay()} className="field text-start" /></div>
              </ActionForm>
            </div>
          </details>
        ))}
      </div>
      {vault.lines.length > 0 && (
        <details className="mt-4">
          <summary className="min-h-11 cursor-pointer py-2 font-bold">{w.vaultMoves}</summary>
          <ul className="mt-2 divide-y divide-ink/10 rounded-2xl bg-white px-4 text-ink">
            {vault.lines.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3 text-sm">
                <span className="min-w-0 flex-1 basis-40">
                  <b className="block break-words">{l.kind === "price" ? w.vaultPrice : l.kind === "payment" ? <>{w.vaultPayment} <bdi>{l.person}</bdi></> : <>{l.amount > 0 ? w.vaultIn : w.vaultOut}{l.person && <>: <bdi>{l.person}</bdi></>}</>}</b>
                  <span className="text-ink-500">{l.title && <>{l.jobId ? <Link className="underline" href={`/${locale}/portal/jobs/${l.jobId}`}><bdi>{l.title}</bdi></Link> : <bdi>{l.title}</bdi>} · </>}{fmtDate(l.date, locale)}</span>
                </span>
                <b><Balance v={l.amount} t={t} /></b>
                {l.kind === "move" && <ActionForm action={deleteVaultMoveAction} submitLabel={t.common.delete} submitClassName="btn btn-outline !min-h-11 !px-3 !py-1.5 !text-sm" confirm={w.confirmDeleteMove} inline><input type="hidden" name="id" value={l.id} /></ActionForm>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
