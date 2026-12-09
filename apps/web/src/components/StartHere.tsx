"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { LogoMark } from "./Logo";

const KEY = "fd:start-here-dismissed";

/**
 * A first-visit pointer to the beginner's guide. Shown until it is closed on this device (remembered in the browser,
 * nothing is sent anywhere); the server never renders it, so a returning visitor never sees it flash.
 */
export function StartHere() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try {
      setShow(localStorage.getItem(KEY) !== "1");
    } catch {
      setShow(false);
    }
  }, []);
  if (!show) return null;
  const dismiss = () => {
    try {
      localStorage.setItem(KEY, "1");
    } catch {
      // Private browsing: it will show again next visit, nothing else lost.
    }
    setShow(false);
  };
  return (
    <aside aria-label="New here?" className="panel flex flex-col gap-3 border-teal/30 px-4 py-4 sm:flex-row sm:items-center sm:gap-5 sm:px-5 sm:py-3.5">
      <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
        <LogoMark size={34} />
        <div className="min-w-0">
          <p className="font-display text-[16px] leading-6 font-semibold text-ink">New here? Start with the ten-minute guide.</p>
          <p className="mt-0.5 text-xs text-ink-2">
            What the market mood means, how to read a trade idea, and what every term on these pages stands for. Any word with a dotted
            underline also explains itself when you tap it.
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 pl-[46px] sm:pl-0">
        <Link href="/guide" className="btn btn-primary">
          Open the guide
        </Link>
        <button type="button" onClick={dismiss} className="btn text-ink-2 hover:text-ink">
          Hide this
        </button>
      </div>
    </aside>
  );
}
