"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import type { FundamentalReport, Metric, MetricSection } from "@fd/quant";
import { CautionIcon } from "@/components/icons";
import { NA, formatCrore, formatDate, formatInr, formatIstTime, formatNumber, formatPct } from "@/lib/format";
import { CONNECT_OUTCOMES, type ConnectStart, type CorporateEvents, type LatestResult, type StockScansAnswer, type StockScansRead } from "@/lib/stockscans";

/**
 * "Connect StockScans" in Settings: asks the portal for StockScans' sign-in address, then opens it. StockScans sends
 * the user back to Settings with the outcome.
 */
export function ConnectStockScans({ label, primary }: { label: string; primary: boolean }) {
  const [going, setGoing] = useState(false);
  const [error, setError] = useState<{ text: string; detail?: string; address?: string } | null>(null);

  async function go() {
    setGoing(true);
    setError(null);
    try {
      const res = await fetch("/api/stockscans/connect", { method: "POST", cache: "no-store" });
      const body = (res.headers.get("content-type") ?? "").includes("application/json") ? ((await res.json()) as ConnectStart) : null;
      if (body && "url" in body) {
        window.location.assign(body.url);
        return; // the page is leaving: keep the button busy
      }
      if (res.status === 401 || body?.outcome === "signed_out" || res.redirected) {
        window.location.assign("/login?next=%2Fsettings");
        return;
      }
      const outcome = body?.outcome ?? "unavailable";
      setError({
        text: CONNECT_OUTCOMES[outcome],
        detail: body?.detail,
        address: outcome === "refused" ? new URL("/api/stockscans/callback", window.location.origin).href : undefined,
      });
    } catch {
      setError({ text: "The portal could not be reached. Check the connection and try again." });
    }
    setGoing(false);
  }

  return (
    <div className="space-y-2">
      <button type="button" onClick={go} disabled={going} aria-busy={going} className={`btn ${primary ? "btn-primary" : "btn-quiet"}`}>
        {going ? "Opening StockScans…" : label}
      </button>
      {error ? (
        <div role="alert" className="max-w-[68ch] space-y-1.5 text-sm leading-6 text-ink-2">
          <p>{error.text}</p>
          {error.detail ? <p>StockScans says: “{error.detail}”</p> : null}
          {error.address ? (
            <p>
              The portal&apos;s address to allow: <code className="break-all text-ink">{error.address}</code>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The StockScans panel of a stock page. Nothing is read until the user asks (each read spends about eight requests
 * of their StockScans allowance), and what comes back lives in this component's state only: leaving the page drops
 * it. Nothing read here is saved.
 */
export function StockScansReader({ symbol }: { symbol: string }) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<StockScansAnswer | null>(null);

  async function read() {
    setBusy(true);
    try {
      const res = await fetch("/api/stockscans/company", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ symbol }),
        cache: "no-store",
      });
      const type = res.headers.get("content-type") ?? "";
      setAnswer(
        type.includes("application/json")
          ? ((await res.json()) as StockScansAnswer)
          : { ok: false, problem: res.status === 401 || res.redirected ? "signed_out" : "unavailable", message: res.redirected ? "Sign in again to read StockScans." : "The portal could not ask StockScans just now." },
      );
    } catch {
      setAnswer({ ok: false, problem: "unavailable", message: "The portal could not be reached. Check the connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  const button = (label: string, quiet = false) => (
    <button type="button" onClick={read} disabled={busy} aria-busy={busy} className={`btn ${quiet ? "btn-quiet" : "btn-primary"}`}>
      {busy ? "Reading from StockScans…" : label}
    </button>
  );

  return (
    <div aria-live="polite">
      {!answer || (busy && !answer.ok) ? (
        <div className="space-y-3 px-4 pb-5 sm:px-5">
          <p className="max-w-[68ch] text-sm leading-6 text-ink-2">
            The latest quarterly result, corporate actions and the company&apos;s financial statements, read from StockScans through your own login when
            you ask. Nothing is saved: the figures stay on this page until you leave it.
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {button("Read from StockScans")}
            <span className="text-xs text-ink-3">{busy ? "This takes about 5 to 20 seconds." : "Uses about 8 requests of your StockScans daily allowance."}</span>
          </div>
        </div>
      ) : !answer.ok ? (
        <div className="space-y-3 px-4 pb-5 sm:px-5">
          <p role="alert" className="flex max-w-[68ch] gap-2.5 text-sm leading-6 text-ink-2">
            <CautionIcon className="mt-[5px] shrink-0 text-warn" />
            <span>{answer.message}</span>
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {answer.problem === "not_connected" || answer.problem === "reconnect" || answer.problem === "not_ready" ? (
              <Link href="/settings#stockscans" className="btn btn-primary">
                {answer.problem === "reconnect" ? "Connect again in Settings" : "Connect StockScans in Settings"}
              </Link>
            ) : answer.problem === "signed_out" ? (
              <Link href={`/login?next=${encodeURIComponent(`/stock/${symbol}`)}`} className="btn btn-primary">
                Sign in
              </Link>
            ) : answer.problem === "not_found" || answer.problem === "limit" ? null : (
              button("Try again", true)
            )}
          </div>
        </div>
      ) : (
        <ReadView read={answer} again={button("Read again", true)} />
      )}
    </div>
  );
}

function ReadView({ read, again }: { read: StockScansRead; again: ReactNode }) {
  return (
    <div className="space-y-5 pb-5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 sm:px-5">
        <p className="text-xs text-ink-3">
          Read from StockScans at {formatIstTime(read.readAt)}, not saved.{" "}
          {read.link ? (
            <a href={read.link} target="_blank" rel="noopener noreferrer" className="link">
              Open {read.companyName ?? read.symbol} on StockScans
            </a>
          ) : null}
        </p>
        {again}
      </div>
      {read.gaps.length ? (
        <ul className="mx-4 space-y-1 rounded-panel border border-line px-3.5 py-2.5 text-xs text-ink-3 sm:mx-5">
          {read.gaps.map((g) => (
            <li key={g}>{g}</li>
          ))}
        </ul>
      ) : null}
      {read.result ? <ResultBlock r={read.result} /> : null}
      {read.events ? <EventsBlock e={read.events} /> : null}
      {read.report ? <ReportBlock report={read.report} price={read.price} from="StockScans'" /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- latest result

const resultValue = (v: number | null, unit: string) =>
  v == null ? NA : unit === "pct" ? `${formatNumber(v, 2)}%` : unit === "cr" ? formatNumber(v, 0) : formatNumber(v, 2);

function SubHead({ title, note }: { title: string; note?: ReactNode }) {
  return (
    <div className="px-4 sm:px-5">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {note ? <p className="mt-0.5 text-xs text-ink-3">{note}</p> : null}
    </div>
  );
}

function ResultBlock({ r }: { r: LatestResult }) {
  return (
    <section className="space-y-2">
      <SubHead
        title={`Latest result: ${r.quarter}`}
        note={`${r.basis ? `${r.basis[0]!.toUpperCase()}${r.basis.slice(1)} figures` : "Figures"} as StockScans reports them, ₹ crore unless marked${r.declared ? `; declared ${formatDate(r.declared)}` : ""}.`}
      />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-ink-3">
              <th className="px-4 py-2 font-normal sm:px-5">Line</th>
              {r.periods.map((p) => (
                <th key={p} className="whitespace-nowrap px-2.5 py-2 text-right font-normal">
                  {p}
                </th>
              ))}
              <th className="whitespace-nowrap px-2.5 py-2 text-right font-normal">On last quarter</th>
              <th className="whitespace-nowrap px-4 py-2 text-right font-normal sm:pr-5">On a year ago</th>
            </tr>
          </thead>
          <tbody>
            {r.lines.map((l) => (
              <tr key={l.label} className="border-t border-line first:border-t-0">
                <td className="px-4 py-2 text-ink-2 sm:px-5">{l.label}</td>
                {l.values.map((v, i) => (
                  <td key={r.periods[i]} className={`num px-2.5 py-2 text-right ${i === 0 ? "text-ink" : "text-ink-3"}`}>
                    {resultValue(v, l.unit)}
                  </td>
                ))}
                <td className="num px-2.5 py-2 text-right text-ink-2">{l.qoq ?? NA}</td>
                <td className="num px-4 py-2 text-right text-ink-2 sm:pr-5">{l.yoy ?? NA}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {r.documents.length || r.notes.length ? (
        <div className="space-y-1 px-4 text-xs text-ink-3 sm:px-5">
          {r.documents.length ? (
            <p className="flex flex-wrap gap-x-4 gap-y-1">
              {r.documents.map((d) => (
                <a key={d.url} href={d.url} target="_blank" rel="noopener noreferrer" className="link">
                  {d.label}
                </a>
              ))}
            </p>
          ) : null}
          {r.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------- corporate events

const todayIst = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

function EventsBlock({ e }: { e: CorporateEvents }) {
  const today = todayIst();
  return (
    <section className="space-y-2">
      <SubHead title="Corporate actions and results dates" note={e.since ? `Since ${formatDate(e.since)}, with any announced ahead, newest first.` : undefined} />
      {e.facts.length ? (
        <ul className="space-y-1 px-4 text-sm text-ink-2 sm:px-5">
          {e.facts.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      ) : null}
      {e.tables.map((t, ti) => (
        <div key={ti} className="overflow-x-auto">
          {t.title && t.title !== "Corporate actions" ? <p className="px-4 pt-1 text-xs text-ink-3 sm:px-5">{t.title}</p> : null}
          {t.rows.length ? (
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-3">
                  {t.columns.map((c, i) => (
                    <th key={c} className={i === 0 ? "px-4 py-2 font-normal sm:px-5" : "px-2.5 py-2 font-normal last:pr-5"}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {t.rows.map((row, ri) => {
                  const upcoming = t.dates[ri] != null && t.dates[ri]! > today;
                  return (
                    <tr key={ri} className="border-t border-line align-top first:border-t-0">
                      {row.map((cell, ci) => (
                        <td key={ci} className={ci === 0 ? "num px-4 py-2 whitespace-nowrap text-ink-2 sm:px-5" : "px-2.5 py-2 text-ink-2 last:pr-5"}>
                          {cell || NA}
                          {ci === 0 && upcoming ? <span className="ml-2 rounded-full border border-line-strong px-2 py-px text-2xs text-ink">Upcoming</span> : null}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <p className="px-4 text-sm text-ink-3 sm:px-5">None in this window.</p>
          )}
        </div>
      ))}
      {e.notes.length ? (
        <div className="px-4 text-xs text-ink-3 sm:px-5">
          {e.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------- the portal's analysis of the statements

const SECTION_LABEL: Record<MetricSection, string> = {
  growth: "Growth",
  profitability: "Profitability and returns",
  health: "Debt and cash flow",
  efficiency: "Working capital",
  quality: "Quality of earnings",
  lender: "Lending book",
  ownership: "Shareholding",
  valuation: "Valuation",
};
const SECTION_ORDER: MetricSection[] = ["growth", "profitability", "health", "efficiency", "quality", "lender", "ownership", "valuation"];

export function metricValue(m: Pick<Metric, "value" | "unit">, signed = false): string {
  const v = m.value;
  if (v == null) return NA;
  switch (m.unit) {
    case "pct":
      return signed ? formatPct(v, 1) : `${formatNumber(v, 1)}%`;
    case "pp":
      return `${v > 0 ? "+" : ""}${formatNumber(v, 1)} pp`;
    case "x":
      return `${formatNumber(v, 2)}x`;
    case "inr_cr":
      return formatCrore(v);
    case "inr":
      return formatInr(v, 2);
    case "days":
      return `${formatNumber(v, 0)} days`;
    default:
      return formatNumber(v, 0);
  }
}

const FLAG_STYLE = { CRITICAL: "bg-down-soft text-down", WARNING: "bg-warn-soft text-warn", INFO: "border border-line-strong text-ink-2" } as const;
const FLAG_LABEL = { CRITICAL: "Critical", WARNING: "Warning", INFO: "Note" } as const;

/** The portal's analysis of a company's statements: red flags, the figures by subject, and valuation. `from`: whose statements. */
export function ReportBlock({ report: r, price, from }: { report: FundamentalReport; price: StockScansRead["price"]; from: string }) {
  const sections = SECTION_ORDER.filter((s) => r.sections[s]?.length);
  const basis = r.basis === "STANDALONE" ? "standalone" : "consolidated";
  return (
    <section className="space-y-3">
      <SubHead
        title="Fundamentals"
        note={
          <>
            The portal&apos;s own analysis of {from} {basis} statements
            {r.latestFiscalYear ? ` (latest year ${r.latestFiscalYear}${r.latestQuarter ? `, latest quarter ${r.latestQuarter}` : ""})` : ""}
            {price ? `, valued at NSE's close of ${formatInr(price.close)} on ${formatDate(price.date)}` : ""}. Calculated figures show their formula when
            you point at them.
          </>
        }
      />
      {r.status === "INSUFFICIENT_DATA" ? (
        <p className="mx-4 rounded-panel border border-line px-3.5 py-2.5 text-sm text-ink-2 sm:mx-5">
          Not enough for a full assessment: {r.insufficient.join("; ")}.
        </p>
      ) : null}
      {r.redFlags.length ? (
        <ul className="space-y-2 px-4 sm:px-5">
          {r.redFlags.map((f) => (
            <li key={f.code} className="rounded-panel border border-line px-3.5 py-2.5">
              <p className="flex flex-wrap items-center gap-2 text-sm text-ink">
                <span className={`rounded-full px-2 py-px text-2xs font-semibold ${FLAG_STYLE[f.severity]}`}>{FLAG_LABEL[f.severity]}</span>
                {f.title}
              </p>
              {f.facts.length ? (
                <p className="num mt-1 text-xs text-ink-2">
                  {f.facts.map((x) => `${x.label}${x.period ? ` (${x.period})` : ""}: ${metricValue(x)}`).join(" · ")}
                </p>
              ) : null}
              <p className="mt-1 text-xs text-ink-3">Reading: {f.interpretation}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 text-sm text-ink-3 sm:px-5">No red flag among the checks the statements allow.</p>
      )}
      <div className="grid gap-x-8 gap-y-4 px-4 sm:px-5 lg:grid-cols-2">
        {sections.map((s) => (
          <div key={s}>
            <h4 className="border-b border-line pb-1.5 text-xs text-ink-3">{SECTION_LABEL[s]}</h4>
            <dl className="text-sm">
              {r.sections[s]!.map((k) => {
                const m = r.metrics[k]!;
                return (
                  <div key={k} className="flex items-baseline justify-between gap-4 border-b border-line/60 py-1.5 last:border-b-0" title={`${m.basis === "reported" ? "Reported" : "Calculated"}: ${m.formula}${m.note ? `. ${m.note}` : ""}`}>
                    <dt className="min-w-0 text-ink-2">
                      {m.label}
                      {m.period ? <span className="ml-1.5 text-2xs text-ink-3">{m.period}</span> : null}
                    </dt>
                    <dd className={`num shrink-0 text-right ${m.value == null ? "text-ink-3" : "text-ink"}`}>
                      {m.value == null ? <span title={m.reason ?? undefined}>{NA}</span> : metricValue(m, s === "growth")}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
      </div>
      <Valuation report={r} />
      {r.notAssessed.length ? (
        <details className="group/na mx-4 rounded-panel border border-line sm:mx-5">
          <summary className="cursor-pointer list-none px-3.5 py-2.5 text-xs text-ink-2">Not assessed ({r.notAssessed.length}), and why</summary>
          <ul className="space-y-1 px-3.5 pb-3 text-xs text-ink-3">
            {r.notAssessed.map((n) => (
              <li key={n.item}>
                <span className="text-ink-2">{n.item}:</span> {n.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="px-4 text-2xs text-ink-3 sm:px-5">{r.disclaimer}</p>
    </section>
  );
}

function Valuation({ report }: { report: FundamentalReport }) {
  const { peBand: band, dcf } = report;
  if (!band && dcf.status !== "OK") return null;
  return (
    <div className="mx-4 space-y-2 rounded-panel border border-line px-3.5 py-3 text-sm sm:mx-5">
      {band && band.median != null ? (
        <p className="text-ink-2">
          P/E against its own history: <span className="num text-ink">{band.current != null ? `${formatNumber(band.current, 1)}x` : NA}</span> now, median{" "}
          <span className="num text-ink">{formatNumber(band.median, 1)}x</span> over {band.months} month-ends
          {band.percentile != null ? `; it was at or below today's in ${formatNumber(band.percentile, 0)}% of them` : ""}.
        </p>
      ) : null}
      {dcf.status === "OK" && dcf.assumptions ? (
        <div className="space-y-1">
          <p className="text-ink-2">
            Discounted cash flow, a model value: <span className="num text-ink">{formatInr(dcf.valuePerShare)}</span> a share
            {dcf.upsidePct != null ? ` (${formatPct(dcf.upsidePct, 0)} against the close)` : ""}
            {dcf.impliedInitialGrowthPct != null ? `; the current price implies first-year cash-flow growth of ${formatNumber(dcf.impliedInitialGrowthPct, 1)}%` : ""}.
          </p>
          <p className="num text-xs text-ink-3">
            Assumed: discount rate {formatNumber(dcf.assumptions.discountRatePct, 1)}%, growth from {formatNumber(dcf.assumptions.initialGrowthPct, 1)}% fading to{" "}
            {formatNumber(dcf.assumptions.terminalGrowthPct, 1)}% over {dcf.assumptions.years} years, from free cash flow of {formatCrore(dcf.assumptions.baseFcfCr)}
            {dcf.terminalValueSharePct != null ? `; ${formatNumber(dcf.terminalValueSharePct, 0)}% of the value is beyond year ${dcf.assumptions.years}` : ""}. {dcf.disclaimer}
          </p>
        </div>
      ) : null}
    </div>
  );
}
