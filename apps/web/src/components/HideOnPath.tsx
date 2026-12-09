"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** Leaves out its content on one page (the content is rendered by the server; this only decides whether to show it). */
export function HideOnPath({ path, children }: { path: string; children: ReactNode }) {
  return usePathname() === path ? null : children;
}
