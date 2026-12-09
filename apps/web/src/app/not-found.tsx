import Link from "next/link";
import { LogoCompact } from "@/components/Logo";

/** Any address the portal does not have, including a stock it does not cover. */
export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-6 py-16">
      <div className="max-w-md text-center">
        <LogoCompact height={54} className="mx-auto" />
        <h1 className="mt-10 text-[28px] leading-[34px] text-ink">This page does not exist</h1>
        <p className="mt-3 text-[15px] leading-6 text-ink-2">
          The address may be mistyped, or the stock may not be one the portal covers. Search for a stock by its NSE symbol or company name from any
          page.
        </p>
        <Link href="/" className="btn btn-primary mt-7">
          Go to Today
        </Link>
      </div>
    </main>
  );
}
