/** Money helpers shared by the browser and the server. Amounts are whole centimes, percentages are basis points. */

const latin = (s: string) => s.trim().replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/٫/g, ".").replace(/[٬\s\u00a0\u202f]/g, "");

/** "30 000", "30.000", "30000,50" or Arabic digits -> centimes; null when it is not a positive amount. */
export function parseAmount(raw: string): number | null {
  let s = latin(raw);
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, "");
  s = s.replace(",", ".");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(s)) return null;
  const c = Math.round(Number(s) * 100);
  return c > 0 ? c : null;
}

/** "33,33" -> 3333 basis points; 0 when it is not a percentage. */
export function parseShare(raw: string): number {
  const s = latin(raw).replace("%", "").replace(",", ".");
  return /^\d{1,3}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : 0;
}

export const plainAmount = (centimes: number) => String(centimes / 100);

export function fmtAmount(centimes: number): string {
  return (centimes / 100).toLocaleString("fr-FR", { minimumFractionDigits: centimes % 100 ? 2 : 0, maximumFractionDigits: 2 });
}

export type AccountInput = {
  price: number | null;
  workers: { id: string; name: string; share: number }[];
  /** confirmed expenses only */
  paid: { id: string; name: string; amount: number }[];
  received: { id: string; name: string; amount: number }[];
  /** confirmed labour paid to a worker of the job: also listed in `paid` under whoever paid it */
  advances?: { id: string; name: string; amount: number }[];
  /** payments handed over by this person: owed back to them, and not a job cost */
  gave?: { id: string; name: string; amount: number }[];
  /** who received the customer's money; without a name it is in the company vault */
  collector?: { id: string; name: string } | null;
  /** confirmed expenses not paid back through "cash it", oldest first; `id` is the payer. They are part of `paid`. */
  open?: { expense: string; id: string; amount: number }[];
};
export type AccountRow = { id: string; name: string; share: number | null; paid: number; profit: number; received: number; advance: number; gave: number; collected: number; owed: number; unreturned: number; payable: number };
export type Account = { price: number | null; cost: number; profit: number | null; rows: AccountRow[]; company: number; collector: { id: string; name: string } | null; settled: string[] };

/**
 * Everyone first gets back what they paid, then their percentage of the profit, minus what they already received.
 * Labour paid to a worker of the job is an advance on their balance, not a cost: counting it as both would charge it twice.
 * `unreturned` is the part of `owed` made of expenses that only go back through "cash it"; `payable` is the rest.
 * Older payments that went beyond someone's share already gave some expenses back: those are `settled`, so nobody is paid twice.
 * At a loss the shares are zero and the company carries it. Shares round down; the remainder stays with the company.
 */
export function computeAccount(a: AccountInput): Account {
  const advances = a.advances ?? [];
  const given = a.gave ?? [];
  const collector = a.collector ?? null;
  const cost = a.paid.reduce((n, p) => n + p.amount, 0) - advances.reduce((n, p) => n + p.amount, 0);
  const profit = a.price === null ? null : a.price - cost;
  const pool = Math.max(0, profit ?? 0);
  const names = new Map([...a.workers, ...a.paid, ...a.received, ...advances, ...given, ...(collector ? [collector] : [])].map((p) => [p.id, p.name]));
  const settled: string[] = [];
  const rows = [...names].map(([id, name]) => {
    const share = a.workers.find((w) => w.id === id)?.share ?? null;
    const paid = a.paid.filter((p) => p.id === id).reduce((n, p) => n + p.amount, 0);
    const received = a.received.filter((p) => p.id === id).reduce((n, p) => n + p.amount, 0);
    const advance = advances.filter((p) => p.id === id).reduce((n, p) => n + p.amount, 0);
    const gave = given.filter((p) => p.id === id).reduce((n, p) => n + p.amount, 0);
    const collected = collector?.id === id ? (a.price ?? 0) : 0;
    const part = Math.floor((pool * (share ?? 0)) / 10000);
    const owed = paid + gave + part - received - advance - collected;
    const open = (a.open ?? []).filter((e) => e.id === id);
    const openSum = open.reduce((n, e) => n + e.amount, 0);
    let covered = a.open ? received - (paid - openSum) - part - gave : 0;
    let unreturned = 0;
    for (const e of open) {
      if (covered >= e.amount) { covered -= e.amount; settled.push(e.expense); } else unreturned += e.amount;
    }
    return { id, name, share, paid, profit: part, received, advance, gave, collected, owed, unreturned, payable: owed - unreturned };
  });
  return { price: a.price, cost, profit, rows, company: pool - rows.reduce((n, r) => n + r.profit, 0), collector, settled };
}
