"use client";

import { useEffect, useState } from "react";
import {
  BUILD_ID,
  UPDATE_CHECK_MS,
  UPDATE_FIRST_CHECK_MS,
  UPDATE_MIN_GAP_MS,
  buildOf,
  liveBuildDiffers,
} from "@/lib/update";
import { NavIcon } from "./icons";

/**
 * Offers a reload when a newer version of the portal went live while this page was open (lib/update.ts says why). It
 * asks /api/version a few seconds after the page opens, when the page is shown again and every ten minutes while it is
 * visible; a hidden page never asks. Once it has seen a newer build it stops asking. "Later" hides it until the page
 * next loads; links reload the page by themselves anyway.
 */
export function UpdateNotice() {
  const [state, setState] = useState<"current" | "newer" | "later">("current");

  useEffect(() => {
    if (!BUILD_ID) return;
    let stopped = false;
    let lastAsked = 0;

    const check = async () => {
      if (stopped || document.visibilityState !== "visible" || Date.now() - lastAsked < UPDATE_MIN_GAP_MS) return;
      lastAsked = Date.now();
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (!res.ok) return;
        const live = buildOf(await res.json());
        if (!stopped && liveBuildDiffers(BUILD_ID, live)) {
          stopped = true;
          setState("newer");
        }
      } catch {
        // Offline, or the answer was not JSON: ask again next time.
      }
    };
    const onShow = () => void check();

    const first = setTimeout(onShow, UPDATE_FIRST_CHECK_MS);
    const every = setInterval(onShow, UPDATE_CHECK_MS);
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    window.addEventListener("pageshow", onShow);
    return () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(every);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
      window.removeEventListener("pageshow", onShow);
    };
  }, []);

  if (state !== "newer") return null;
  return (
    <div
      role="status"
      data-update-notice=""
      className="fixed inset-x-3 bottom-[calc(4.6rem+env(safe-area-inset-bottom))] z-40 mx-auto max-w-[25rem] rounded-panel border border-line-strong bg-raised p-4 text-ink shadow-[var(--shadow-pop)] transition-[opacity,translate] duration-300 ease-out starting:translate-y-3 starting:opacity-0 lg:right-6 lg:bottom-6 lg:left-auto lg:mx-0 lg:w-[24rem]"
    >
      <div className="flex gap-3">
        <NavIcon name="refresh" size={22} className="mt-px text-gold" />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] leading-snug font-semibold">The portal has been updated</p>
          <p className="mt-1 text-sm leading-snug text-ink-2">
            Reload this page to see the latest version. Save anything you&apos;re typing first.
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className="btn btn-quiet" onClick={() => setState("later")}>
              Later
            </button>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
              <NavIcon name="refresh" size={17} />
              Reload
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
