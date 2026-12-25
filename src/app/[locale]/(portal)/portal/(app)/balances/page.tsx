import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { getPortalDict } from "@/i18n/portal";
import { isLocale } from "@/i18n/config";
import { requireActor } from "@/lib/auth/server";
import { getBalances, getVault } from "@/lib/portal/job-money";
import { listPayers } from "@/lib/portal/users";
import { VaultCard } from "@/components/portal/vault-card";
import { Balance, Pill, StatusPill, PageTitle } from "@/components/portal/bits";

/** Admins see everyone; a worker gets a single row, their own. */
export default async function BalancesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const me = await requireActor(locale);
  const t = getPortalDict(locale);
  const w = t.work;
  const [people, vault] = await Promise.all([getBalances(me), me.role === "admin" ? Promise.all([getVault(me), listPayers(me)]) : null]);
  return (
    <>
      <PageTitle title={me.role === "admin" ? w.balances : w.myBalance} lead={w.balanceHint} />
      {vault && <VaultCard t={t} locale={locale} vault={vault[0]} payers={vault[1]} />}
      <ul className="space-y-3">
        {people.map((p) => (
          <li key={p.id} className="card">
            <details className="group" open={people.length === 1}>
              <summary className="flex min-h-16 cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 p-5 [&::-webkit-details-marker]:hidden">
                <span className="min-w-0 flex-1 basis-32"><b className="block break-words"><bdi>{p.name}</bdi></b><span className="flex flex-wrap gap-2 text-xs text-ink-500">{t.roles[p.role]}{!p.active && <Pill tone="bg-mist text-ink-600 ring-ink/10">{w.inactive}</Pill>}</span></span>
                <span className="text-xl font-extrabold"><Balance v={p.balance} t={t} /></span>
                <ChevronDown className="h-4 w-4 transition group-open:rotate-180" aria-hidden />
              </summary>
              <div className="border-t border-ink/10 px-5 pb-3">
                {p.vault !== 0 && <p className="flex min-h-12 items-center justify-between gap-3 py-3 text-sm"><b>{w.vault}</b><b><Balance v={p.vault} t={t} /></b></p>}
                {p.jobs.length === 0 ? p.vault === 0 && <p className="py-3 text-sm text-ink-500">{w.noBalance}</p> : (
                  <ul className="divide-y divide-ink/10">
                    {p.jobs.map((j) => (
                      <li key={j.id}>
                        <Link href={`/${locale}/portal/jobs/${j.id}`} className="flex min-h-12 items-center justify-between gap-3 py-3 text-sm hover:text-brand">
                          <span className="min-w-0"><b className="block break-words"><bdi>{j.title}</bdi></b><StatusPill status={j.status} label={t.jobs.status[j.status]} /></span>
                          <b><Balance v={j.owed} t={t} /></b>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}
