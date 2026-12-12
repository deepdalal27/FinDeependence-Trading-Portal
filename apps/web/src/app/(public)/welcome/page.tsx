import type { Metadata } from "next";
import Link from "next/link";
import { PublicShell } from "@/components/PublicShell";

export const metadata: Metadata = { title: "Welcome" };
export const dynamic = "force-static";

const PAGES: Array<{ name: string; what: string }> = [
  { name: "Today", what: "The market's mood, the strongest sectors, the best-placed ideas and the main risks, after every close." },
  { name: "Trade ideas", what: "Each buy and exit call with its entry zone, stop, two targets and what would prove it wrong." },
  { name: "Scanner", what: "Every covered NSE stock with its scores and calls, to filter by size, sector, trend, momentum and volume." },
  { name: "Stock pages", what: "Candles with averages, the score broken into its rules, risk, levels, and every past change of call." },
  { name: "Markets", what: "Nifty 50, Nifty Bank and the other NSE indices, sector strength, breadth and the day's biggest movers." },
  { name: "Backtests", what: "How the rules did on past prices after brokerage, taxes and slippage, against Nifty 50." },
];

/** A call's plan as the portal lays it out, drawn without numbers: the shape every idea follows. */
function PlanSketch() {
  const rows: Array<{ label: string; note: string; y: number; tone: string }> = [
    { label: "Target 2", note: "the further aim", y: 34, tone: "var(--color-up)" },
    { label: "Target 1", note: "first place to take profit", y: 92, tone: "var(--color-up)" },
    { label: "Entry zone", note: "where the call holds", y: 168, tone: "var(--color-gold)" },
    { label: "Stop", note: "where the idea is wrong", y: 262, tone: "var(--color-down)" },
  ];
  return (
    <figure className="panel relative overflow-hidden p-5 sm:p-6">
      <figcaption className="mb-4 text-sm text-ink-2">Every call carries the same plan</figcaption>
      <svg viewBox="0 0 360 300" className="h-auto w-full" role="img" aria-label="A trade plan: stop at the bottom, the entry zone above it, then target 1 and target 2 at the top.">
        <rect x="70" y="150" width="270" height="36" rx="4" fill="var(--color-gold-soft)" />
        {rows.map((r) => (
          <g key={r.label}>
            <line x1="70" x2="340" y1={r.y} y2={r.y} stroke={r.tone} strokeWidth="2" strokeDasharray={r.label === "Entry zone" ? "0" : "6 5"} />
            <text x="0" y={r.y + 4} fill="var(--color-ink)" fontSize="12.5" fontWeight="600">
              {r.label}
            </text>
            <text x="78" y={r.y - 8} fill="var(--color-ink-3)" fontSize="11.5">
              {r.note}
            </text>
          </g>
        ))}
        <polyline points="70,238 120,214 160,226 205,172 250,180 300,120 340,104" fill="none" stroke="var(--color-teal)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <p className="mt-3 text-xs leading-5 text-ink-3">An outline, not a real call. Real calls also give the risk to reward, the holding period and the reasons for and against.</p>
    </figure>
  );
}

export default function WelcomePage() {
  return (
    <PublicShell current="welcome">
      <section className="relative overflow-hidden">
        <svg className="pointer-events-none absolute inset-x-0 bottom-0 h-[70%] w-full opacity-[0.08]" viewBox="0 0 1000 400" preserveAspectRatio="none" aria-hidden="true">
          <polyline points="0,380 250,250 480,300 720,110 1000,90" fill="none" stroke="var(--color-teal)" strokeWidth="3" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-5 pt-14 pb-16 sm:px-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:pt-20">
          <div>
            <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-line-strong px-3 py-1 text-xs text-ink-2">
              <span className="h-1.5 w-1.5 rounded-full bg-teal" aria-hidden="true" />
              Invite only, free for the people invited
            </p>
            <h1 className="max-w-[16ch] text-[40px] leading-[1.08] text-ink sm:text-[56px]">Indian equity research you can check line by line</h1>
            <p className="mt-5 max-w-[56ch] text-[17px] leading-7 text-ink-2">
              FinDeependence reads NSE prices after every close and works out, for each stock it covers, a score out of 100 and a call with a full plan. Every
              number shows where it came from and when, and every call shows the rules behind it.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link href="/login" className="btn btn-primary px-5">
                Sign in
              </Link>
              <Link href="/plans" className="btn btn-quiet px-5">
                See what is included
              </Link>
            </div>
            <p className="mt-4 text-sm text-ink-3">Have an invite? Open the link you were sent to choose your password.</p>
          </div>
          <PlanSketch />
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 pt-6 sm:px-8" aria-labelledby="inside">
        <h2 id="inside" className="text-[26px] leading-8 text-ink">
          What is inside
        </h2>
        <ul className="mt-6 grid gap-x-10 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
          {PAGES.map((p) => (
            <li key={p.name} className="border-t border-line pt-4">
              <h3 className="text-[15px] font-semibold text-ink">{p.name}</h3>
              <p className="mt-1.5 text-sm leading-6 text-ink-2">{p.what}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="mx-auto max-w-6xl px-5 pt-16 sm:px-8" aria-labelledby="how">
        <h2 id="how" className="text-[26px] leading-8 text-ink">
          How a call is made
        </h2>
        <ol className="mt-6 grid gap-6 lg:grid-cols-4">
          {[
            ["Prices", "Each weekday evening the day's NSE closing prices are loaded and checked, with splits and bonuses adjusted for."],
            ["Scores", "Trend, momentum, volume, price action, relative strength, quality and valuation are each scored from fixed rules."],
            ["The market first", "The market's mood and the sector's strength weigh on every stock: a strong stock in a falling market is not a buy on its own."],
            ["Risk checks", "Thin trading, wild swings, stale data and red flags in the results block a call, whatever its score."],
          ].map(([title, text], i) => (
            <li key={title} className="panel p-5">
              <span className="num text-sm text-gold">{i + 1}</span>
              <h3 className="mt-2 text-[15px] font-semibold text-ink">{title}</h3>
              <p className="mt-1.5 text-sm leading-6 text-ink-2">{text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mx-auto max-w-6xl px-5 pt-16 sm:px-8" aria-labelledby="not">
        <div className="panel grid gap-6 p-6 sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <h2 id="not" className="text-[26px] leading-8 text-ink">
            What it is not
          </h2>
          <ul className="space-y-3 text-[15px] leading-6 text-ink-2">
            <li>Not advice. The calls come from rules applied to everyone alike; they do not know your money, goals or taxes.</li>
            <li>Not registered with SEBI as a research analyst or adviser, and not for sale.</li>
            <li>Not a broker. It places no orders; the portfolio pages are for paper trading and record keeping.</li>
            <li>Not real time. Prices are end of day, or delayed 1 to 3 minutes where marked live.</li>
            <li>Not proven. A score is not a probability, and each strategy says how far it has been tested.</li>
          </ul>
        </div>
      </section>
    </PublicShell>
  );
}
