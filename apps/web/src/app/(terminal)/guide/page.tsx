import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Recommendation } from "@fd/quant";
import { NavIcon, type IconName } from "@/components/icons";
import { PageHeader } from "@/components/Panel";
import { PriceLadder } from "@/components/PriceLadder";
import { Rec } from "@/components/Rec";
import { Swatch } from "@/components/signals";
import { GLOSSARY, GLOSSARY_GROUPS, type TermKey } from "@/lib/glossary";

export const metadata: Metadata = { title: "Beginner's guide" };

const CALLS: Array<[Recommendation, TermKey]> = [
  ["STRONG_BUY", "strongBuy"],
  ["BUY", "buy"],
  ["HOLD", "hold"],
  ["REDUCE", "reduce"],
  ["SELL", "sell"],
  ["AVOID", "avoid"],
  ["INSUFFICIENT_DATA", "insufficient"],
];

function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-t`} className="scroll-mt-24 border-t border-line pt-7">
      <h2 id={`${id}-t`} className="text-[22px] leading-7 text-ink">
        {title}
      </h2>
      <div className="mt-3 space-y-3 text-[15px] leading-[1.65] text-ink-2">{children}</div>
    </section>
  );
}

/** A plain-language tour of the portal for someone who has never used a trading terminal, and the glossary. */
export default function GuidePage() {
  return (
    <div className="max-w-[860px]">
      <PageHeader
        title="Beginner's guide"
        lede="What this portal does, how to find your way around, a ten-minute daily routine, how to read a trade idea, and what every term means. Any word with a dotted underline elsewhere in the portal opens its meaning from this page."
      />

      <nav aria-label="On this page" className="mb-8 flex flex-wrap gap-2">
        {[
          ["what", "What it does"],
          ["around", "Getting around"],
          ["routine", "A daily routine"],
          ["idea", "Reading an idea"],
          ["calls", "The calls"],
          ["limits", "What it cannot do"],
          ["glossary", "Glossary"],
        ].map(([id, label]) => (
          <a key={id} href={`#${id}`} className="rounded-full border border-line px-3 py-1 text-sm text-ink-2 transition-colors hover:border-gold hover:text-ink">
            {label}
          </a>
        ))}
      </nav>

      <div className="space-y-9">
        <Block id="what" title="What the portal does">
          <p>
            Every weekday evening, after NSE publishes the day&apos;s closing prices, the portal loads them and does three things. It judges the{" "}
            <strong className="font-semibold text-ink">market mood</strong>: is the whole market rising, falling or going nowhere? It scores about 3,000
            listed stocks on trend, momentum, volume and price action. And it turns those scores into <strong className="font-semibold text-ink">calls</strong>{" "}
            (buy, hold, sell and so on), each with a written reason and, for a buy, a complete plan.
          </p>
          <p>
            It is a research and paper-trading tool. It never places an order, it is not investment advice, and its rules have not yet been proven to
            make money. Use it to find and study ideas, not to follow blindly.
          </p>
        </Block>

        <Block id="around" title="Getting around">
          <ul className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
            {(
              [
                [
                  "search",
                  "One box finds everything",
                  <>
                    The search at the top finds a stock by symbol or name, any page, and the main tasks: type &ldquo;trade&rdquo; to add a trade, or
                    &ldquo;light&rdquo; to switch the theme. Before you type, it lists the stocks you opened lately.
                  </>,
                ],
                [
                  "watchlists",
                  "Act from a stock's page",
                  <>Every stock page has &ldquo;Add to a watchlist&rdquo; and &ldquo;Add a trade&rdquo; buttons under its name, so you never retype the symbol.</>,
                ],
                [
                  "sun",
                  "Light or dark",
                  <>
                    The sun or moon at the top switches the theme. Light suits bright rooms, dark suits evenings, and &ldquo;Match my device&rdquo;
                    follows your phone or computer. Each device keeps its own choice.
                  </>,
                ],
                [
                  "guide",
                  "Words explain themselves",
                  <>Any word with a dotted underline opens its meaning when you tap or click it, with a link to the full entry in the glossary below.</>,
                ],
                [
                  "more",
                  "On a phone",
                  <>The bar at the bottom holds Today, Ideas, Markets and Portfolio; every other page, Settings included, is under More.</>,
                ],
                [
                  "keyboard",
                  "With a keyboard",
                  <>
                    Press <kbd className="kbd">/</kbd> to search, <kbd className="kbd">g</kbd> then a letter to change page (<kbd className="kbd">g</kbd>{" "}
                    <kbd className="kbd">t</kbd> for Today), and <kbd className="kbd">?</kbd> for the full list.
                  </>,
                ],
              ] as Array<[IconName, string, ReactNode]>
            ).map(([icon, head, body]) => (
              <li key={head} className="flex gap-3.5">
                <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-control border border-line bg-raised/60 text-gold">
                  <NavIcon name={icon} size={18} />
                </span>
                <span>
                  <span className="block font-medium text-ink">{head}</span>
                  {body}
                </span>
              </li>
            ))}
          </ul>
        </Block>

        <Block id="routine" title="A ten-minute daily routine">
          <ol className="space-y-3">
            {[
              [
                "Check the market mood on Today.",
                "In an uptrend buy ideas are allowed; in a downtrend the rules give none, because one strong stock rarely beats a falling market.",
              ],
              ["Read the risks next to the ideas.", "Stale data, nervous markets and untested rules are all listed there, most serious first."],
              [
                "Look at today's best ideas, then open a stock.",
                "Its page shows the chart, every piece of evidence for and against, and the plan. If the reasons do not convince you, skip it.",
              ],
              [
                "If you decide to follow one, write it down in Portfolio.",
                "Enter the trade as you would take it. The portfolio checks it against your risk limits from Settings.",
              ],
              [
                "Check Alerts, or let Telegram tell you.",
                "During market hours a stop or target reached at the live price is reported within about 15 minutes; each evening, the closes and the calls that changed on your stocks. Everything is listed on the Alerts page, and sent to Telegram if you turned that on.",
              ],
            ].map(([head, body], i) => (
              <li key={head} className="flex gap-4">
                <span className="figure grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line-strong text-[15px] font-semibold text-gold">{i + 1}</span>
                <span>
                  <span className="block font-medium text-ink">{head}</span>
                  {body}
                </span>
              </li>
            ))}
          </ol>
        </Block>

        <Block id="idea" title="How to read a trade idea">
          <p>Every buy idea comes with a plan drawn on one line, so you can see the risk and the reward before reading a single number.</p>
          <figure className="panel p-4 sm:p-5">
            <PriceLadder levels={{ stop: 95, entryLow: 100, entryHigh: 102, close: 101, target1: 110, target2: 119 }} />
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="flex items-center gap-1.5 text-ink-3">
                  <Swatch kind="stop" />
                  Stop ₹95
                </dt>
                <dd className="mt-0.5 text-xs leading-5">Exit if it closes below. You lose about 6%.</dd>
              </div>
              <div>
                <dt className="flex items-center gap-1.5 text-ink-3">
                  <Swatch kind="entry" />
                  Entry ₹100–102
                </dt>
                <dd className="mt-0.5 text-xs leading-5">Buy only inside this range. The diamond is the last close.</dd>
              </div>
              <div>
                <dt className="flex items-center gap-1.5 text-ink-3">
                  <Swatch kind="target" />
                  Target 1 ₹110
                </dt>
                <dd className="mt-0.5 text-xs leading-5">Take some profit. About 1.5 times what the stop risks (1.5R).</dd>
              </div>
              <div>
                <dt className="flex items-center gap-1.5 text-ink-3">
                  <Swatch kind="target" />
                  Target 2 ₹119
                </dt>
                <dd className="mt-0.5 text-xs leading-5">Take the rest, at about 3R.</dd>
              </div>
            </dl>
            <figcaption className="mt-3 border-t border-line pt-2.5 text-2xs text-ink-3">An example with round numbers, not a real stock.</figcaption>
          </figure>
          <p>
            The red side is what you can lose, the green side what you can make. A good plan has a short red side and a long green one. Next to every
            idea you will also see its <strong className="font-semibold text-ink">score</strong> (how strong the evidence is, out of 100) and its{" "}
            <strong className="font-semibold text-ink">confidence</strong> (how much of the evidence agrees). Neither is a chance of profit.
          </p>
          <p>
            Ideas come in two holding periods that are never mixed: <strong className="font-semibold text-ink">swing</strong> trades last 2 to 15 trading
            days, <strong className="font-semibold text-ink">positional</strong> trades 2 to 12 weeks. A stock can be a buy for one and a hold for the other.
          </p>
        </Block>

        <Block id="calls" title="What the calls mean">
          <ul className="divide-y divide-line">
            {CALLS.map(([rec, key]) => (
              <li key={rec} className="grid gap-x-5 gap-y-1.5 py-3 sm:grid-cols-[150px_minmax(0,1fr)]">
                <span>
                  <Rec rec={rec} />
                </span>
                <span className="text-sm leading-6">{GLOSSARY[key].text}</span>
              </li>
            ))}
          </ul>
        </Block>

        <Block id="limits" title="What the portal cannot do">
          <ul className="list-disc space-y-2 pl-5 marker:text-ink-3">
            <li>
              <strong className="font-semibold text-ink">Its calls are not live.</strong> They are worked out from the official closes, loaded in the
              evening. During market hours the pages also show NSE&apos;s live price, delayed 1–3 minutes, so you can see where a stock is against its
              plan; the calls themselves change only after the evening load.
            </li>
            <li>
              <strong className="font-semibold text-ink">Its rules are not validated.</strong> The backtests have not yet shown that they beat simply holding
              Nifty 50 after costs. The <Link href="/backtests" className="link">Backtests</Link> page shows exactly where they stand.
            </li>
            <li>
              <strong className="font-semibold text-ink">It has read the accounts of only some companies.</strong> The free sources allow a limited
              number a day, so more are added each evening. Where a company&apos;s results have been read, its calls use them; where they have not,
              the Fundamentals tab says so and there is no 6-to-24-month investment call.
            </li>
            <li>
              <strong className="font-semibold text-ink">Its news is headlines, not filings.</strong> They are matched to companies by name, so some are
              missed and a few may be wrong. Open the article before relying on one.
            </li>
            <li>
              <strong className="font-semibold text-ink">It covers NSE only.</strong> SENSEX and BSE-only stocks are not shown.
            </li>
            <li>
              <strong className="font-semibold text-ink">It is not advice.</strong> It is not a SEBI-registered service and places no orders. The details are
              in <Link href="/methodology" className="link">How it works</Link>.
            </li>
          </ul>
        </Block>

        <Block id="glossary" title="Glossary">
          <p>Every term the portal uses, in plain words. The numbers are the ones the rules actually apply.</p>
          {GLOSSARY_GROUPS.map((g) => (
            <div key={g.key} className="pt-3">
              <h3 className="text-[17px] text-ink">{g.title}</h3>
              <dl className="mt-1 divide-y divide-line">
                {(Object.entries(GLOSSARY) as Array<[TermKey, (typeof GLOSSARY)[TermKey]]>)
                  .filter(([, e]) => e.group === g.key)
                  .map(([key, e]) => (
                    <div key={key} id={key} className="scroll-mt-24 py-3 target:rounded-lg target:bg-gold-soft target:px-3">
                      <dt className="font-medium text-ink">{e.term}</dt>
                      <dd className="mt-0.5 text-sm leading-6">{e.text}</dd>
                    </div>
                  ))}
              </dl>
            </div>
          ))}
        </Block>
      </div>
    </div>
  );
}
