"""
Generates packages/quant/src/__fixtures__/reference.json: independent reference values for the indicator
engine, so the TypeScript implementation is checked against code it shares nothing with.

  * TA-Lib (the C library used across the industry) for everything it implements, with its default settings.
  * Plain loop-based Python, written from the published definitions, for what TA-Lib lacks (Supertrend,
    Ichimoku, CMF, Keltner, rolling VWAP, relative volume, relative strength, historical volatility, drawdown,
    beta). Where TA-Lib has an equivalent (beta), both are cross-checked here before writing.

Inputs: the real POLYCAB daily bars in polycab-stockscans-1d.csv, and a seeded synthetic series (400 sessions,
with opening gaps, a crash day, a rally, zero-volume days and a correlated benchmark) long enough for 200-day averages.

Run:  python3 -m venv /tmp/oracle/venv && /tmp/oracle/venv/bin/pip install TA-Lib numpy
      /tmp/oracle/venv/bin/python packages/quant/scripts/gen_reference.py
"""
import csv, json, math, os, sys
import numpy as np
import talib

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, "..", "src", "__fixtures__")


def load_polycab():
    with open(os.path.join(FIX, "polycab-stockscans-1d.csv")) as f:
        rows = list(csv.DictReader(f))
    col = lambda k: np.array([float(r[k]) for r in rows])
    return {"date": [r["date"] for r in rows], "open": col("open"), "high": col("high"), "low": col("low"),
            "close": col("close"), "volume": col("volume")}


def make_synthetic(n=400, seed=20261206):
    rng = np.random.default_rng(seed)
    drift = np.where(np.arange(n) < 150, 0.0008, np.where(np.arange(n) < 260, -0.0012, 0.0015))
    bench_ret = rng.normal(0.0004, 0.009, n)
    stock_ret = drift + 1.3 * bench_ret + rng.normal(0, 0.012, n)
    stock_ret[180] = -0.14   # crash day
    stock_ret[300] = 0.11    # rally day
    close = 1500 * np.exp(np.cumsum(stock_ret))
    bench = 22000 * np.exp(np.cumsum(bench_ret))
    prev = np.concatenate([[close[0]], close[:-1]])
    gap = rng.normal(0, 0.004, n)
    gap[[50, 120, 181, 301]] = [0.03, -0.035, -0.06, 0.05]  # opening gaps
    open_ = prev * np.exp(gap)
    hi = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.006, n)))
    lo = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.006, n)))
    vol = np.round(rng.lognormal(13, 0.5, n))
    vol[[30, 31, 90, 210, 350]] = 0  # no trades
    vol[181] *= 6                     # volume spike on the gap after the crash
    typical = (hi + lo + close) / 3
    traded = np.round(typical * vol * (1 + rng.normal(0, 0.002, n)), 2)
    dates = [str(np.datetime64("2025-01-01") + np.timedelta64(i, "D")) for i in range(n)]
    r2 = lambda a: np.round(a, 2)
    return {"date": dates, "open": r2(open_), "high": r2(hi), "low": r2(lo), "close": r2(close),
            "volume": vol, "tradedValue": traded, "bench": r2(bench)}


# ---------- loop-based references for what TA-Lib lacks ----------

def nan(n):
    return np.full(n, np.nan)


def rolling(x, p, f):
    out = nan(len(x))
    for i in range(p - 1, len(x)):
        w = x[i - p + 1:i + 1]
        if not np.isnan(w).any():
            out[i] = f(w)
    return out


def cmf(h, l, c, v, p=20):
    out = nan(len(c))
    for i in range(p - 1, len(c)):
        num = den = 0.0
        for j in range(i - p + 1, i + 1):
            rng_ = h[j] - l[j]
            mfm = ((c[j] - l[j]) - (h[j] - c[j])) / rng_ if rng_ > 0 else 0.0
            num += mfm * v[j]
            den += v[j]
        out[i] = num / den if den > 0 else np.nan
    return out


def supertrend(h, l, c, atr_period=10, factor=3.0):
    """TradingView's ta.supertrend (Pine reference implementation), on a TA-Lib (Wilder) ATR."""
    atr = talib.ATR(h, l, c, atr_period)
    n = len(c)
    st, direction = nan(n), nan(n)
    up_prev = lo_prev = st_prev = None
    for i in range(n):
        if np.isnan(atr[i]):
            continue
        src = (h[i] + l[i]) / 2
        upper, lower = src + factor * atr[i], src - factor * atr[i]
        if lo_prev is not None:
            lower = lower if (lower > lo_prev or c[i - 1] < lo_prev) else lo_prev
            upper = upper if (upper < up_prev or c[i - 1] > up_prev) else up_prev
        if st_prev is None:
            d = 1  # Pine: first bar with an ATR starts in a downtrend (direction 1)
        elif st_prev == up_prev:
            d = -1 if c[i] > upper else 1
        else:
            d = 1 if c[i] < lower else -1
        s = lower if d == -1 else upper
        st[i], direction[i] = s, d
        up_prev, lo_prev, st_prev = upper, lower, s
    # report direction as +1 = uptrend, -1 = downtrend (Pine uses -1 for up)
    return st, -direction


def donchian_mid(h, l, p):
    out = nan(len(h))
    for i in range(p - 1, len(h)):
        out[i] = (h[i - p + 1:i + 1].max() + l[i - p + 1:i + 1].min()) / 2
    return out


def ichimoku(h, l, c, t=9, k=26, s=52, disp=26):
    """Leading spans are plotted displacement − 1 bars ahead, as on TradingView (the current bar counts as 1)."""
    tenkan, kijun, span_b_now = donchian_mid(h, l, t), donchian_mid(h, l, k), donchian_mid(h, l, s)
    span_a_now = (tenkan + kijun) / 2
    shift = lambda x: np.concatenate([nan(disp - 1), x[:-(disp - 1)]])
    return {"tenkan": tenkan, "kijun": kijun, "spanA": shift(span_a_now), "spanB": shift(span_b_now),
            "spanAAhead": span_a_now, "spanBAhead": span_b_now}


def rvol(v, p=20):
    out = nan(len(v))
    for i in range(p, len(v)):
        m = v[i - p:i].mean()
        out[i] = v[i] / m if m > 0 else np.nan
    return out


def rolling_vwap(tv, v, p=20):
    out = nan(len(v))
    for i in range(p - 1, len(v)):
        sv = v[i - p + 1:i + 1].sum()
        out[i] = tv[i - p + 1:i + 1].sum() / sv if sv > 0 else np.nan
    return out


def hist_vol(c, p=20, ann=252):
    lr = np.concatenate([[np.nan], np.log(c[1:] / c[:-1])])
    out = nan(len(c))
    for i in range(p, len(c)):
        out[i] = np.std(lr[i - p + 1:i + 1], ddof=1) * math.sqrt(ann) * 100
    return out


def drawdown(c):
    peak = np.maximum.accumulate(c)
    return (c / peak - 1) * 100


def rolling_max_drawdown(c, p=60):
    out = nan(len(c))
    for i in range(p - 1, len(c)):
        w = c[i - p + 1:i + 1]
        out[i] = ((w / np.maximum.accumulate(w)) - 1).min() * 100
    return out


def beta(stock, bench, p):
    rs = np.concatenate([[np.nan], stock[1:] / stock[:-1] - 1])
    rb = np.concatenate([[np.nan], bench[1:] / bench[:-1] - 1])
    out = nan(len(stock))
    for i in range(p, len(stock)):
        a, b = rs[i - p + 1:i + 1], rb[i - p + 1:i + 1]
        out[i] = np.cov(a, b, ddof=1)[0, 1] / np.var(b, ddof=1)
    return out


def rel_strength(stock, bench, roc=63, mansfield=250):
    ratio = stock / bench
    rroc = nan(len(ratio))
    rroc[roc:] = (ratio[roc:] / ratio[:-roc] - 1) * 100
    ma = talib.SMA(ratio, mansfield)
    return {"ratio": ratio, "roc": rroc, "mansfield": (ratio / ma - 1) * 100}


def pv_divergence(c, obv, p=20):
    """+1 bullish (close at a p-bar low, OBV above its p-bar low), -1 bearish (mirror), 0 none."""
    out = nan(len(c))
    for i in range(p - 1, len(c)):
        cw, ow = c[i - p + 1:i + 1], obv[i - p + 1:i + 1]
        if c[i] >= cw.max() and obv[i] < ow.max():
            out[i] = -1
        elif c[i] <= cw.min() and obv[i] > ow.min():
            out[i] = 1
        else:
            out[i] = 0
    return out


def compute(s):
    o, h, l, c, v = (np.asarray(s[k], dtype=float) for k in ("open", "high", "low", "close", "volume"))
    e = {}
    for p in (10, 20, 50, 100, 200):
        e[f"sma{p}"] = talib.SMA(c, p)
    for p in (9, 12, 20, 21, 26, 50):
        e[f"ema{p}"] = talib.EMA(c, p)
    # MACD as EMA12 − EMA26, each seeded at its own start (TA-Lib's MACD function seeds the fast EMA late;
    # see the check below), with a 9-period EMA signal line
    macd = talib.EMA(c, 12) - talib.EMA(c, 26)
    sig = talib.EMA(macd, 9)
    e["macd"], e["macdSignal"], e["macdHist"] = macd, sig, macd - sig
    e["rsi14"] = talib.RSI(c, 14)
    e["stochK"], e["stochD"] = talib.STOCH(h, l, c, 14, 3, 0, 3, 0)
    rsi = talib.RSI(c, 14)
    e["stochRsiK"], e["stochRsiD"] = talib.STOCH(rsi, rsi, rsi, 14, 3, 0, 3, 0)
    e["roc10"] = talib.ROC(c, 10)
    e["cci20"] = talib.CCI(h, l, c, 20)
    e["willr14"] = talib.WILLR(h, l, c, 14)
    e["atr14"] = talib.ATR(h, l, c, 14)
    e["trange"] = talib.TRANGE(h, l, c)
    e["adx14"], e["plusDi14"], e["minusDi14"] = talib.ADX(h, l, c, 14), talib.PLUS_DI(h, l, c, 14), talib.MINUS_DI(h, l, c, 14)
    e["bbUpper"], e["bbMiddle"], e["bbLower"] = talib.BBANDS(c, 20, 2, 2, 0)
    e["stddev20"] = talib.STDDEV(c, 20, 1)
    e["obv"] = talib.OBV(c, v)
    e["ad"] = talib.AD(h, l, c, v)
    e["mfi14"] = talib.MFI(h, l, c, v, 14)
    e["volSma20"] = talib.SMA(v, 20)
    e["cmf20"] = cmf(h, l, c, v, 20)
    e["supertrend"], e["supertrendDir"] = supertrend(h, l, c, 10, 3.0)
    for k, val in ichimoku(h, l, c).items():
        e[f"ichimoku_{k}"] = val
    ema20, atr10 = talib.EMA(c, 20), talib.ATR(h, l, c, 10)
    e["kcMiddle"], e["kcUpper"], e["kcLower"] = ema20, ema20 + 2 * atr10, ema20 - 2 * atr10
    e["rvol20"] = rvol(v, 20)
    e["hv20"] = hist_vol(c, 20)
    e["drawdown"] = drawdown(c)
    e["maxDrawdown60"] = rolling_max_drawdown(c, 60)
    e["pvDivergence20"] = pv_divergence(c, talib.OBV(c, v), 20)
    if "tradedValue" in s:
        e["vwap20"] = rolling_vwap(np.asarray(s["tradedValue"], float), v, 20)
    if "bench" in s:
        b = np.asarray(s["bench"], float)
        e["beta60"] = beta(c, b, 60)
        tb = talib.BETA(b, c, 60)  # TA-Lib: beta of the second series against the first
        assert np.nanmax(np.abs(tb[61:] - e["beta60"][61:])) < 1e-9, "loop beta disagrees with TA-Lib BETA"
        for k, val in rel_strength(c, b).items():
            e[f"rs_{k}"] = val
    # self-checks: TA-Lib's own MACD differs only by its late seed, and converges
    m_talib = talib.MACD(c, 12, 26, 9)[0]
    assert np.nanmax(np.abs(m_talib[100:] - macd[100:])) < 1e-3 * np.nanmax(np.abs(macd)), "MACD seeds do not converge"
    return e


def clean(a):
    return [None if (x is None or (isinstance(x, float) and (math.isnan(x) or math.isinf(x)))) else float(f"{x:.12g}") for x in np.asarray(a, dtype=float).tolist()]


def main():
    poly, syn = load_polycab(), make_synthetic()
    out = {
        "meta": {
            "generator": "packages/quant/scripts/gen_reference.py",
            "talib": talib.__version__, "numpy": np.__version__, "python": sys.version.split()[0],
            "note": "Reference values for tests only. POLYCAB inputs come from polycab-stockscans-1d.csv; the synthetic series is generated here.",
        },
        "synthetic": {k: (v if k == "date" else clean(v)) for k, v in syn.items()},
        "expected": {"polycab": {k: clean(v) for k, v in compute(poly).items()},
                     "synthetic": {k: clean(v) for k, v in compute(syn).items()}},
    }
    with open(os.path.join(FIX, "reference.json"), "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote reference.json:", {k: len(v) for k, v in out["expected"].items()}, "indicators")


if __name__ == "__main__":
    main()
