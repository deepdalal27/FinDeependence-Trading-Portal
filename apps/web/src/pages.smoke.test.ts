import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Smoke test of the app as it runs in production (`next build`, then `next start`) on the made-up development data
 * (apps/ingest/scripts/seed-dev.ts). CI's "web" job runs it. It checks that no page opens without a session, that
 * signing in and out works, that every page renders, that unknown pages answer 404, and that nothing the browser
 * receives contains a secret. Skipped unless WEB_SMOKE_URL is set:
 *
 *   WEB_SMOKE_URL=http://localhost:3000 PORTAL_PASSWORD=… SESSION_SECRET=… REVALIDATE_SECRET=… pnpm vitest run --project smoke
 */
const base = process.env.WEB_SMOKE_URL ?? "";
const env = (k: string) => process.env[k] ?? "";
const origin = base ? new URL(base).origin : "";

const get = (path: string, cookie?: string) => fetch(new URL(path, base), { redirect: "manual", headers: cookie ? { cookie } : {} });
const post = (path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(new URL(path, base), { method: "POST", redirect: "manual", body: new URLSearchParams(form), headers: { origin, ...headers } });
/** A redirect's target, relative to the app. */
const location = (res: Response) => {
  const to = res.headers.get("location");
  if (!to) return null;
  const u = new URL(to, base);
  return u.pathname + u.search;
};
const sessionCookie = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith("fd_session="));

/** Each page, and text that only shows when it rendered with data. */
const PAGES: Array<[path: string, expected: string]> = [
  ["/", ">Risks</h2>"],
  ["/ideas", ">Trade ideas</h1>"],
  ["/scanner", ">Scanner</h1>"],
  ["/markets", ">Markets</h1>"],
  ["/backtests", ">Backtests</h1>"],
  ["/methodology", ">How it works</h1>"],
  ["/guide", "Beginner&#x27;s guide</h1>"],
  ["/more", ">More</h1>"],
  ["/stock/DEVIT03", ">DEVIT03</h1>"],
  ["/portfolio", ">Holdings</h2>"],
  ["/watchlists", ">Dev breakouts</h2>"],
  ["/alerts", "DEVHLT02 closed at or below your stop"],
  ["/settings", ">Risk limits</h2>"],
];

/** The unread-alerts badge in the top bar of every page (absent when nothing is unread). */
const UNREAD = /data-unread="\d+"/;

describe.skipIf(!base)("web app smoke test", () => {
  /** Values that must never reach a browser. */
  const secrets = ["PORTAL_PASSWORD", "SESSION_SECRET", "REVALIDATE_SECRET"].map(env).filter((s) => s.length >= 12);
  const dbPassword = (() => {
    try {
      return decodeURIComponent(new URL(env("DATABASE_URL")).password);
    } catch {
      return "";
    }
  })();
  if (dbPassword.length >= 8) secrets.push(dbPassword);

  let cookie = "";
  const bodies = new Map<string, string>();

  beforeAll(async () => {
    expect(env("PORTAL_PASSWORD").length, "PORTAL_PASSWORD must be set for the smoke test").toBeGreaterThanOrEqual(12);
    const res = await post("/api/session", { password: env("PORTAL_PASSWORD"), next: "/markets" });
    expect(res.status).toBe(303);
    expect(location(res)).toBe("/markets");
    const set = sessionCookie(res);
    expect(set).toBeDefined();
    expect(set).toMatch(/;\s*HttpOnly/i);
    expect(set).toMatch(/;\s*SameSite=lax/i);
    expect(set).toMatch(/;\s*Secure/i);
    cookie = set!.split(";")[0]!;
  });

  it("sends a visitor without a session to the sign-in page, from every page", async () => {
    for (const [path] of [...PAGES, ["/backtests/1"], ["/api/symbols"], ["/no-such-page"]]) {
      const res = await get(path!);
      expect(res.status, path).toBe(307);
      expect(location(res), path).toBe(path === "/" ? "/welcome" : `/login?next=${encodeURIComponent(path!)}`);
    }
  });

  it("refuses a forged or expired session cookie", async () => {
    const [name, token] = cookie.split("=") as [string, string];
    const [v, expiry, sig] = token.split(".") as [string, string, string];
    for (const bad of [`${name}=${v}.${expiry}.${sig.slice(0, -2)}xx`, `${name}=${v}.${Number(expiry) + 86_400}.${sig}`, `${name}=${v}.1.${sig}`, `${name}=nonsense`]) {
      const res = await get("/markets", bad);
      expect(res.status, bad).toBe(307);
    }
  });

  it("serves live prices only to a signed-in session, in the shape the pages read", async () => {
    const path = "/api/live?symbols=RELIANCE&indices=Nifty%2050";
    expect((await get(path)).status).toBe(307);
    expect((await get("/api/live?symbols=NOT%3BA%3BSYMBOL", cookie)).status).toBe(400);
    const res = await get(path, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const snap = (await res.json()) as {
      retrievedAt: string;
      quotes: Record<string, { symbol: string; last: number; at: string | null }>;
      unpriced: string[];
      indices: Array<{ name: string; last: number }>;
      error: string | null;
    };
    expect(Number.isNaN(Date.parse(snap.retrievedAt))).toBe(false);
    // NSE's feed is not under the test's control: it answered (CI's runners reach it), or the reply says it could not
    if (snap.error) expect(snap.error).toMatch(/could not be reached/);
    else {
      expect(snap.quotes.RELIANCE ? snap.quotes.RELIANCE.last : snap.unpriced).toBeTruthy();
      if (snap.quotes.RELIANCE) expect(snap.quotes.RELIANCE.last).toBeGreaterThan(0);
      expect(snap.indices.map((i) => i.name)).toEqual(["Nifty 50"]);
      expect(snap.indices[0]!.last).toBeGreaterThan(0);
    }
  });

  it("serves the sign-in page with the security headers", async () => {
    const res = await get("/login");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('name="password"');
    const h = res.headers;
    expect(h.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(h.get("content-security-policy")).toContain("default-src 'self'");
    expect(h.get("x-frame-options")).toBe("DENY");
    expect(h.get("x-content-type-options")).toBe("nosniff");
    expect(h.get("referrer-policy")).toBe("same-origin");
    expect(h.get("x-robots-tag")).toContain("noindex");
    expect(h.get("strict-transport-security")).toContain("max-age=");
    expect(h.get("x-powered-by")).toBeNull();
  });

  it("refuses a sign-in posted from another site", async () => {
    const res = await post("/api/session", { password: env("PORTAL_PASSWORD") }, { origin: "https://elsewhere.example" });
    expect(res.status).toBe(403);
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("refuses a wrong password and keeps the page asked for", async () => {
    const res = await post("/api/session", { password: `${env("PORTAL_PASSWORD")}x`, next: "/scanner" });
    expect(res.status).toBe(303);
    expect(location(res)).toBe("/login?error=password&next=%2Fscanner");
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("never redirects a sign-in to another site", async () => {
    for (const next of ["https://elsewhere.example/", "//elsewhere.example", "/\\elsewhere.example"]) {
      const res = await post("/api/session", { password: env("PORTAL_PASSWORD"), next });
      expect(res.status, next).toBe(303);
      expect(location(res), next).toBe("/");
    }
  });

  it("renders every page from the development data", async () => {
    for (const [path, expected] of PAGES) {
      const res = await get(path, cookie);
      const body = await res.text();
      expect(res.status, path).toBe(200);
      expect(body, path).toContain(expected);
      expect(body, path).toContain("Development data: made-up stocks");
      expect(body, path).not.toContain("Database not connected");
      expect(body, path).not.toContain("No analysed session yet");
      expect(body, path).not.toContain('id="__next_error__"');
      bodies.set(path, body);
    }
  });

  it("puts each stock's evidence behind tabs, and the economy and news on Today", async () => {
    const stock = bodies.get("/stock/DEVIT03") ?? (await (await get("/stock/DEVIT03", cookie)).text());
    for (const tab of ["calls", "technicals", "fundamentals", "actions", "news", "history"]) expect(stock).toContain(`id="tab-${tab}"`);
    expect(stock).toContain("Dev data IT 4 wins a large order (made-up headline)");
    expect(stock).toContain("Dividend - Rs 2 Per Share");
    const today = bodies.get("/") ?? (await (await get("/", cookie)).text());
    expect(today).toContain(">Economy</h2>");
    expect(today).toContain("Brent crude");
    expect(today).toContain("Dev data: the rupee ends little changed (made-up headline)");
    // two sites report a default: blocked, and the page says why
    const blocked = await (await get("/stock/DEVMET00", cookie)).text();
    expect(blocked).toContain("reported a default on debt");
    expect(blocked).toContain("Adverse reports");
  });

  it("answers the stored company figures to the owner only, uncached", async () => {
    const path = "/api/company/fundamentals?symbol=DEVIT03";
    expect((await get(path)).status).toBe(307);
    const res = await get(path, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await res.json()).toEqual({ ok: true, found: false });
    expect((await get("/api/company/fundamentals?symbol=../etc", cookie)).status).toBe(400);
  });

  it("opens a backtest from the list", async () => {
    const list = bodies.get("/backtests") ?? (await (await get("/backtests", cookie)).text());
    const id = /href="\/backtests\/(\d+)"/.exec(list)?.[1];
    expect(id, "the backtests page links to a run").toBeDefined();
    const res = await get(`/backtests/${id}`, cookie);
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).toContain("Portfolio against Nifty 50");
    expect(body).not.toContain('id="__next_error__"');
    bodies.set(`/backtests/${id}`, body);
  });

  it("runs a server action only for a signed-in session", async () => {
    // Action ids are in the public scripts, so anyone can call an action by a direct POST: find one as they would.
    const scripts = new Set<string>();
    for (const m of (bodies.get("/portfolio") ?? "").matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"/g)) scripts.add(m[1]!);
    let id: string | undefined;
    for (const src of scripts) {
      id ??= /createServerReference\)\("([0-9a-f]{20,})",[^)]*?"addTradeAction"/.exec(await (await get(src)).text())?.[1];
    }
    expect(id, "the portfolio page's scripts reference the add-trade action").toBeDefined();
    // The body React sends for useActionState(addTradeAction): [previous state, the form], the form's fields prefixed.
    const call = (path: string, withCookie?: string) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries({ symbol: "ZZZZZ", side: "BUY", date: "2026-01-02", quantity: "1", price: "1" })) fd.append(`_1_${k}`, v);
      fd.append("0", JSON.stringify([null, "$K1"]));
      return fetch(new URL(path, base), { method: "POST", redirect: "manual", body: fd, headers: { "next-action": id!, origin, accept: "text/x-component", ...(withCookie ? { cookie: withCookie } : {}) } });
    };
    // Signed in, the action runs (and refuses the made-up stock, so nothing is written).
    const ran = await call("/portfolio", cookie);
    expect(ran.status).toBe(200);
    expect(await ran.text()).toContain("ZZZZZ is not a stock the portal has data for");
    // Without a session it never runs: the page sends the caller to sign in, and the pages outside the wall ignore it.
    const page = await call("/portfolio");
    expect(page.status).toBe(307);
    for (const path of ["/login", "/api/session"]) {
      expect(await (await call(path)).text(), path).not.toContain("is not a stock the portal has data for");
    }
  });

  it("marks the alerts read only for a signed-in session, after which no page shows them as new", async () => {
    const page = bodies.get("/alerts") ?? "";
    for (const path of ["/markets", "/alerts"]) expect(bodies.get(path), path).toMatch(UNREAD);
    const scripts = new Set<string>();
    for (const m of page.matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"/g)) scripts.add(m[1]!);
    let id: string | undefined;
    for (const src of scripts) {
      id ??= /createServerReference\)\("([0-9a-f]{20,})",[^)]*?"markAllAlertsReadAction"/.exec(await (await get(src)).text())?.[1];
    }
    expect(id, "the alerts page's scripts reference the mark-read action").toBeDefined();
    const call = (withCookie?: string) => {
      const fd = new FormData();
      fd.append("0", JSON.stringify([null, "$K1"]));
      return fetch(new URL("/alerts", base), { method: "POST", redirect: "manual", body: fd, headers: { "next-action": id!, origin, accept: "text/x-component", ...(withCookie ? { cookie: withCookie } : {}) } });
    };
    expect((await call()).status).toBe(307);
    expect(await (await get("/alerts", cookie)).text()).toMatch(UNREAD);
    const ran = await call(cookie);
    expect(ran.status).toBe(200);
    expect(await ran.text()).toMatch(/Marked \d+ alerts? read/);
    // The action rebuilds every page, so the menus of the pages kept for an hour drop the count too.
    for (const path of ["/alerts", "/markets", "/"]) {
      const body = await (await get(path, cookie)).text();
      expect(body, path).not.toMatch(UNREAD);
      expect(body, path).not.toContain('id="__next_error__"');
    }
  });

  it("sends every page dark with the script that applies a saved light theme before the first paint", async () => {
    for (const path of ["/", "/settings", "/login"]) {
      const body = await (await get(path, path === "/login" ? undefined : cookie)).text();
      expect(body, path).toMatch(/<html[^>]* data-theme="dark"/);
      expect(body, path).toContain("fd:theme");
      expect(body, path).toContain('name="theme-color"');
    }
    const settings = await (await get("/settings", cookie)).text();
    expect(settings).toContain(">Appearance<");
    expect(settings).toContain("Match my device");
  });

  it("shows the round logo, whose files and the app icons load before signing in", async () => {
    const login = await (await get("/login")).text();
    expect(login).toContain("/brand/fd-round-");
    expect(login).toMatch(/<link rel="icon" href="\/icon\.png[^"]*"/);
    expect(login).toMatch(/<link rel="apple-touch-icon" href="\/apple-icon\.png[^"]*"/);
    const home = bodies.get("/") ?? (await (await get("/", cookie)).text());
    expect(home).toContain("/brand/fd-round-");
    const files: Array<[path: string, type: string]> = [
      ["/brand/fd-round-128.webp", "image/webp"],
      ["/brand/fd-round-768.webp", "image/webp"],
      ["/icon.png", "image/png"],
      ["/apple-icon.png", "image/png"],
    ];
    for (const [path, type] of files) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toBe(type);
    }
  });

  it("offers StockScans through the owner's login without calling StockScans until asked", async () => {
    const settings = await (await get("/settings", cookie)).text();
    expect(settings).toContain('id="stockscans"');
    expect(settings).toContain("Connect StockScans");
    const stock = bodies.get("/stock/DEVIT03") ?? (await (await get("/stock/DEVIT03", cookie)).text());
    expect(stock).toContain("Read from StockScans");
    const json = (path: string, body: unknown, headers: Record<string, string>) =>
      fetch(new URL(path, base), { method: "POST", redirect: "manual", body: JSON.stringify(body), headers: { origin, "content-type": "application/json", ...headers } });
    // no session: sent to sign in before the route runs; another site: refused
    for (const path of ["/api/stockscans/company", "/api/stockscans/connect", "/api/stockscans/disconnect"]) {
      const res = await json(path, { symbol: "DEVIT03" }, {});
      expect(res.status, path).toBe(307);
      expect(location(res), path).toMatch(/^\/login\?next=/);
      expect((await json(path, { symbol: "DEVIT03" }, { cookie, origin: "https://elsewhere.example" })).status, path).toBe(403);
    }
    // signed in but not connected: the answer says so, and no StockScans address is involved
    const read = await json("/api/stockscans/company", { symbol: "DEVIT03" }, { cookie });
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toContain("no-store");
    expect(await read.json()).toMatchObject({ ok: false, problem: "not_connected" });
    expect((await json("/api/stockscans/company", { symbol: "../etc" }, { cookie })).status).toBe(400);
    // a callback that this browser did not start is refused
    const cb = await get("/api/stockscans/callback?code=x&state=y", cookie);
    expect(cb.status).toBe(303);
    expect(location(cb)).toBe("/settings?stockscans=expired");
  });

  it("names the live build without a session, and pages carry the same build for the reload notice", async () => {
    const res = await get("/api/version");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    const body = (await res.json()) as { build?: unknown };
    expect(typeof body.build).toBe("string");
    // CI builds with FD_BUILD set: the answer is that build, and the code the pages load compares against it.
    const build = env("FD_BUILD");
    if (!build) return;
    expect(body.build).toBe(build);
    const home = bodies.get("/") ?? (await (await get("/", cookie)).text());
    const scripts = [...home.matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"/g)].map((m) => m[1]!);
    const texts = await Promise.all(scripts.map(async (src) => (await get(src)).text()));
    expect(texts.some((js) => js.includes(build))).toBe(true);
  });

  it("carries a stock from its page into the watchlist and trade forms", async () => {
    const stock = bodies.get("/stock/DEVIT03") ?? (await (await get("/stock/DEVIT03", cookie)).text());
    expect(stock).toContain('href="/watchlists?add=DEVIT03#add-to-list"');
    expect(stock).toContain('href="/portfolio?symbol=DEVIT03#add-trade"');
    const lists = await (await get("/watchlists?add=devit03", cookie)).text();
    expect(lists).toContain("Add DEVIT03 to a watchlist");
    expect(lists).not.toContain('id="__next_error__"');
    const trade = await (await get("/portfolio?symbol=DEVIT03", cookie)).text();
    expect(trade).toContain("Add a trade in DEVIT03");
    expect(trade).toMatch(/name="symbol"[^>]*value="DEVIT03"|value="DEVIT03"[^>]*name="symbol"/);
    // Anything that is not a symbol is ignored rather than shown.
    const odd = await (await get("/watchlists?add=%3Cscript%3E", cookie)).text();
    expect(odd).not.toContain("to a watchlist</h2>");
  });

  it("serves the stock list for the search box to a signed-in session", async () => {
    const res = await get("/api/symbols", cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { symbols: Array<[string, string | null, string | null]> };
    expect(body.symbols.some(([symbol]) => symbol === "DEVIT03")).toBe(true);
  });

  it("answers 404 for pages that do not exist", async () => {
    for (const path of ["/stock/NOSUCHSTOCK", "/backtests/999999", "/backtests/abc", "/no-such-page"]) {
      const res = await get(path, cookie);
      expect(res.status, path).toBe(404);
    }
  });

  it("sends no secret to the browser, in a page or in a script", async () => {
    expect(secrets.length).toBeGreaterThanOrEqual(2);
    const scripts = new Set<string>();
    for (const body of bodies.values()) {
      for (const s of secrets) expect(body.includes(s)).toBe(false);
      for (const m of body.matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"/g)) scripts.add(m[1]!);
    }
    expect(scripts.size).toBeGreaterThan(0);
    for (const src of scripts) {
      const res = await get(src);
      expect(res.status, src).toBe(200);
      const js = await res.text();
      for (const s of secrets) expect(js.includes(s), src).toBe(false);
      expect(js, src).not.toMatch(/postgres(ql)?:\/\//);
    }
  });

  it("rebuilds the pages only for a caller with the revalidation secret", async () => {
    expect((await post("/api/revalidate", {})).status).toBe(401);
    expect((await post("/api/revalidate", {}, { authorization: "Bearer wrong-secret-of-the-same-sort-of-length" })).status).toBe(401);
    const res = await post("/api/revalidate", {}, { authorization: `Bearer ${env("REVALIDATE_SECRET")}` });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ revalidated: true });
    const page = await get("/markets", cookie);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(">Markets</h1>");
  });

  it("signs out by deleting the session cookie", async () => {
    const res = await post("/api/session", { intent: "logout" }, { cookie });
    expect(res.status).toBe(303);
    expect(location(res)).toBe("/login?signedOut=1");
    const set = sessionCookie(res);
    expect(set).toBeDefined();
    expect(set).toMatch(/^fd_session=;|Max-Age=0|Expires=Thu, 01 Jan 1970/i);
  });

  it("shows the welcome and plans pages to anyone, with links to sign in", async () => {
    for (const [path, text] of [
      ["/welcome", "Indian equity research you can check line by line"],
      ["/plans", ">Plans and access</h1>"],
    ] as const) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      const body = await res.text();
      expect(body, path).toContain(text);
      expect(body, path).toContain('href="/login"');
      expect(body, path).not.toContain("data-unread");
    }
  });

  it("turns an invite into a member who can read the research pages but not the owner's", async () => {
    const db = new pg.Client({ connectionString: env("DATABASE_URL") });
    await db.connect();
    const token = randomBytes(32).toString("base64url");
    const email = `smoke-${Date.now()}@example.test`;
    try {
      await db.query("insert into member_invites (token_hash, email, name, expires_at) values ($1, $2, 'Smoke Member', now() + interval '1 day')", [
        createHash("sha256").update(token).digest("hex"),
        email,
      ]);
      const page = await get(`/invite/${token}`);
      expect(page.status).toBe(200);
      const invitePage = await page.text();
      expect(invitePage).toContain("You are invited to FinDeependence");
      // a no-referrer policy would make browsers post the form with "Origin: null", which is refused as cross-site
      expect(invitePage).not.toContain('content="no-referrer"');

      expect(location(await post("/api/invite", { token, name: "Smoke Member", password: "short", confirm: "short" }))).toBe(`/invite/${token}?error=short`);
      const made = await post("/api/invite", { token, name: "Smoke Member", password: "smoke member password", confirm: "smoke member password" });
      expect(made.status).toBe(303);
      expect(location(made)).toBe("/");
      const set = sessionCookie(made);
      expect(set).toMatch(/^fd_session=m1\./);
      expect(made.headers.getSetCookie().some((c) => c.startsWith("fd_role=member"))).toBe(true);
      const member = set!.split(";")[0]!;
      expect(await (await get(`/invite/${token}`)).text()).toContain("This invite has been used");

      for (const [path, text] of [
        ["/", ">Risks</h2>"],
        ["/ideas", ">Trade ideas</h1>"],
        ["/stock/DEVIT03", ">DEVIT03</h1>"],
        ["/account", ">Your account</h1>"],
      ] as const) {
        const res = await get(path, member);
        expect(res.status, path).toBe(200);
        expect(await res.text(), path).toContain(text);
      }
      for (const [path, to] of [
        ["/portfolio", "/"],
        ["/watchlists", "/"],
        ["/alerts", "/"],
        ["/settings", "/account"],
      ] as const) {
        const res = await get(path, member);
        expect(res.status, path).toBe(307);
        expect(location(res), path).toBe(to);
      }
      expect((await fetch(new URL("/api/stockscans/company", base), { method: "POST", redirect: "manual", headers: { cookie: member, origin } })).status).toBe(403);
      expect((await get("/api/company/fundamentals?symbol=DEVIT03", member)).status).toBeGreaterThanOrEqual(401);

      // signing in later with the email and password
      const again = await post("/api/session", { email: email.toUpperCase(), password: "smoke member password", next: "/scanner" });
      expect(location(again)).toBe("/scanner");
      expect(sessionCookie(again)).toMatch(/^fd_session=m1\./);
      const wrong = await post("/api/session", { email, password: "not the password" });
      expect(location(wrong)).toBe(`/login?error=password&email=${encodeURIComponent(email)}`);
      // the owner signs in from the same form with the email left empty
      expect(sessionCookie(await post("/api/session", { email: "", password: env("PORTAL_PASSWORD") }))).toMatch(/^fd_session=v1\./);
    } finally {
      await db.query("update members set disabled_at = now(), sessions_from = now() where email = $1", [email]).catch(() => undefined);
      await db.end();
    }
  });
});
