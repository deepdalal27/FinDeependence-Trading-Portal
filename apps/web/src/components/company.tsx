"use client";

import { useEffect, useRef, useState } from "react";
import { BUNDLE_OWNER, type StoredFundamentalsAnswer } from "@/lib/company";
import { formatIstTime } from "@/lib/format";
import { ReportBlock } from "./stockscans";

/**
 * The company's stored results, analysed: read when the section first comes into view, because the page itself is
 * cached for everyone and these figures are the owner's alone.
 */
export function StoredFundamentals({ symbol }: { symbol: string }) {
  const [answer, setAnswer] = useState<StoredFundamentalsAnswer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const abort = new AbortController();
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      fetch(`/api/company/fundamentals?symbol=${encodeURIComponent(symbol)}`, { cache: "no-store", signal: abort.signal })
        .then(async (res) => {
          const json = (res.headers.get("content-type") ?? "").includes("application/json");
          setAnswer(json ? ((await res.json()) as StoredFundamentalsAnswer) : { ok: false, message: res.redirected ? "Sign in again to see the company's figures." : "The stored results could not be read just now." });
        })
        .catch((e: Error) => {
          if (e.name !== "AbortError") setAnswer({ ok: false, message: "The portal could not be reached. Check the connection and try again." });
        });
    });
    seen.observe(el);
    return () => {
      seen.disconnect();
      abort.abort();
    };
  }, [symbol, attempt]);

  return (
    <div ref={box} aria-live="polite" className="pb-5">
      {!answer ? (
        <p className="px-4 text-sm text-ink-3 sm:px-5">Reading the stored results…</p>
      ) : !answer.ok ? (
        <div className="space-y-3 px-4 sm:px-5">
          <p role="alert" className="text-sm text-ink-2">{answer.message}</p>
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              setAnswer(null);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : !answer.found ? (
        <p className="max-w-[68ch] px-4 text-sm leading-6 text-ink-2 sm:px-5">
          No results are stored for this company yet. The free sources allow about 20 companies a day, most traded first, so until it is read the
          investment call is insufficient data and no call here rests on fundamentals.
        </p>
      ) : (
        <div className="space-y-3">
          <ReportBlock report={answer.report} price={answer.price} from={BUNDLE_OWNER[answer.source] ?? answer.source} />
          <p className="px-4 text-2xs text-ink-3 sm:px-5">Results read {formatIstTime(answer.assembledAt, true)}. Shown to you only.</p>
        </div>
      )}
    </div>
  );
}
