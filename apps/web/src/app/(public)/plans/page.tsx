import type { Metadata } from "next";
import Link from "next/link";
import { PublicShell } from "@/components/PublicShell";

export const metadata: Metadata = { title: "Plans" };
export const dynamic = "force-static";

type Cell = true | false | string;

const ROWS: Array<{ what: string; visitor: Cell; member: Cell; owner: Cell }> = [
  { what: "About and plans pages", visitor: true, member: true, owner: true },
  { what: "Today: market mood, sectors, ideas and risks", visitor: false, member: true, owner: true },
  { what: "Trade ideas with entry, stop and targets", visitor: false, member: true, owner: true },
  { what: "Scanner of every covered NSE stock", visitor: false, member: true, owner: true },
  { what: "Stock pages: charts, scores, risk and call history", visitor: false, member: true, owner: true },
  { what: "Live prices, delayed 1 to 3 minutes", visitor: false, member: true, owner: true },
  { what: "Backtests, guide and methodology", visitor: false, member: true, owner: true },
  { what: "Portfolio, watchlists and price alerts", visitor: false, member: false, owner: true },
  { what: "Telegram alerts", visitor: false, member: false, owner: true },
  { what: "Company statements read through StockScans", visitor: false, member: false, owner: "Own login" },
  { what: "Inviting people", visitor: false, member: false, owner: true },
];

function Mark({ cell }: { cell: Cell }) {
  if (typeof cell === "string") return <span className="text-sm text-ink-2">{cell}</span>;
  return cell ? (
    <span className="inline-flex items-center gap-1.5 text-sm text-ink">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="text-up">
        <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      Yes
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-sm text-ink-3">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M4.5 8h7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      No
    </span>
  );
}

const PLANS: Array<{ name: string; price: string; who: string; how: string }> = [
  { name: "Visitor", price: "Free", who: "Anyone with the address.", how: "Can read these two pages only." },
  { name: "Invited member", price: "Free", who: "People the owner invites by email.", how: "Open the invite link, choose a password, then sign in with your email." },
  { name: "Owner", price: "Free", who: "The person who runs the portal.", how: "Keeps the personal tools: portfolio, watchlists, alerts and settings." },
];

export default function PlansPage() {
  return (
    <PublicShell current="plans">
      <div className="mx-auto max-w-6xl px-5 pt-14 sm:px-8 lg:pt-20">
        <h1 className="max-w-[20ch] text-[36px] leading-[1.1] text-ink sm:text-[48px]">Plans and access</h1>
        <p className="mt-4 max-w-[62ch] text-[17px] leading-7 text-ink-2">
          There is nothing to buy. The portal is open by invitation and free for everyone who has access. What changes is how much you can open.
        </p>

        <ul className="mt-10 grid gap-4 md:grid-cols-3">
          {PLANS.map((p) => (
            <li key={p.name} className={`panel flex flex-col p-5 sm:p-6 ${p.name === "Invited member" ? "border-gold/50" : ""}`}>
              <h2 className="text-[19px] leading-7 text-ink">{p.name}</h2>
              <p className="mt-3 font-display text-[34px] leading-none font-semibold text-ink">{p.price}</p>
              <p className="mt-4 text-sm leading-6 text-ink-2">{p.who}</p>
              <p className="mt-1 text-sm leading-6 text-ink-3">{p.how}</p>
              {p.name === "Invited member" ? (
                <Link href="/login" className="btn btn-primary mt-6 self-start">
                  Sign in
                </Link>
              ) : null}
            </li>
          ))}
        </ul>

        <section className="mt-14" aria-labelledby="compare">
          <h2 id="compare" className="text-[26px] leading-8 text-ink">
            What each can open
          </h2>
          <div className="panel mt-5 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left">
              <caption className="sr-only">Pages and tools open to visitors, invited members and the owner</caption>
              <thead>
                <tr className="border-b border-line text-xs text-ink-3">
                  <th scope="col" className="px-4 py-3 font-medium sm:px-5">
                    Page or tool
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Visitor
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Invited member
                  </th>
                  <th scope="col" className="px-4 py-3 font-medium">
                    Owner
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {ROWS.map((r) => (
                  <tr key={r.what}>
                    <th scope="row" className="px-4 py-3 text-sm font-normal text-ink sm:px-5">
                      {r.what}
                    </th>
                    <td className="px-4 py-3">
                      <Mark cell={r.visitor} />
                    </td>
                    <td className="px-4 py-3">
                      <Mark cell={r.member} />
                    </td>
                    <td className="px-4 py-3">
                      <Mark cell={r.owner} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="mt-14 grid gap-6 lg:grid-cols-2" aria-label="Questions">
          <div className="border-t border-line pt-5">
            <h2 className="text-[17px] font-semibold text-ink">Why are there no paid plans?</h2>
            <p className="mt-2 text-sm leading-6 text-ink-2">
              In India, selling buy and sell calls is research-analyst work that needs SEBI registration, and the market and company data the portal reads is
              licensed for private use. So access stays free and by invitation.
            </p>
          </div>
          <div className="border-t border-line pt-5">
            <h2 className="text-[17px] font-semibold text-ink">How do I get access?</h2>
            <p className="mt-2 text-sm leading-6 text-ink-2">
              Ask the owner for an invite. The link they send you works once, for seven days: open it, choose a password, and you are in. Later, sign in with your
              email and that password.
            </p>
          </div>
        </section>
      </div>
    </PublicShell>
  );
}
