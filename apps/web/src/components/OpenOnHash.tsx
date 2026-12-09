"use client";

import { useEffect } from "react";

/**
 * Opens a closed <details> section when a link points at it, so "Positional" in the calls list both scrolls to the
 * positional plan and shows it. Renders nothing.
 */
export function OpenOnHash() {
  useEffect(() => {
    const open = () => {
      let id = "";
      try {
        id = decodeURIComponent(window.location.hash.slice(1));
      } catch {
        return;
      }
      const el = id ? document.getElementById(id) : null;
      if (el instanceof HTMLDetailsElement && !el.open) {
        el.open = true;
        el.scrollIntoView({ block: "start" });
      }
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);
  return null;
}
