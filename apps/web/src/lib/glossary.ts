/**
 * Plain-language meanings of the words the portal uses, for the "what does this mean?" tips and the beginner's guide.
 * Every number here is the rule the engine actually applies (packages/quant: regime/market.ts, scoring/score.ts,
 * signals/signal.ts); change both together.
 */

export type GlossaryGroup = "market" | "calls" | "plan" | "stock" | "results" | "data";

export interface GlossaryEntry {
  term: string;
  text: string;
  group: GlossaryGroup;
}

export const GLOSSARY_GROUPS: Array<{ key: GlossaryGroup; title: string }> = [
  { key: "market", title: "The market" },
  { key: "calls", title: "Calls and scores" },
  { key: "plan", title: "Trade plans" },
  { key: "stock", title: "Reading a stock" },
  { key: "results", title: "Testing the rules" },
  { key: "data", title: "Data and timing" },
];

export const GLOSSARY = {
  regime: {
    group: "market",
    term: "Market mood",
    text: "The direction of the whole market (the market regime), judged every evening from Nifty 50's trend and how many stocks take part. Uptrend, or bullish: the trend score is 60 or more and participation 50 or more. Downtrend, or bearish: 40 or less and 50 or less. Anything else is sideways. The mood limits the calls: no buy calls in a downtrend, and strong buys only in an uptrend.",
  },
  moodScore: {
    group: "market",
    term: "Mood score",
    text: "Trend and participation blended into one number out of 100 (trend counts 60%, participation 40%). Higher means the evidence points up more strongly. The label (uptrend, sideways, downtrend) comes from the two parts, not from this number alone.",
  },
  trend: {
    group: "market",
    term: "Trend",
    text: "Whether Nifty 50 is rising over weeks and months, scored out of 100 from six checks: the close against its 50- and 200-session averages, the 50-session average against the 200, whether the 200-session average is rising, the directional strength (ADX) and the three-month return.",
  },
  participation: {
    group: "market",
    term: "Participation (breadth)",
    text: "How many stocks join in. A rise carried by a few heavyweights is weaker than one most stocks share. Scored out of 100 from the share of stocks above their 50- and 200-session averages, advances against declines over 10 sessions, and new 52-week highs against lows over 20 sessions.",
  },
  volatility: {
    group: "market",
    term: "Volatility",
    text: "How much prices are swinging, read from India VIX against its own past year: calm in its lowest quarter, elevated above three quarters of the year, extreme above 90%. In a volatile market stops are hit more often.",
  },
  vix: {
    group: "market",
    term: "India VIX",
    text: "NSE's measure of how much traders expect Nifty 50 to move over the next 30 days, from option prices. Higher means a more nervous market. It is not a direction: it can rise in a fall or a sharp rally.",
  },
  leadership: {
    group: "market",
    term: "Leadership",
    text: "Which company sizes rose most over the last three months (63 sessions). Broad: mid and small caps both beat large caps by 2 points or more, a healthy sign. Large caps lead: the reverse, often a cautious market. Mixed: neither.",
  },
  movingAverage: {
    group: "market",
    term: "Moving average",
    text: "The average closing price over the last N sessions, such as 50 or 200. A price above its 200-session average is in a long-term uptrend; above the 50-session average, a medium-term one.",
  },
  advancesDeclines: {
    group: "market",
    term: "Advances and declines",
    text: "How many stocks closed higher and how many closed lower on the day. More advances than declines means most stocks rose.",
  },
  high52: {
    group: "market",
    term: "52-week high and low",
    text: "The highest and lowest close of the past year. Many stocks at new highs is a sign of a strong market; many at new lows, a weak one.",
  },
  sectorRotation: {
    group: "market",
    term: "Sector rotation",
    text: "Each NSE sector index against Nifty 50. Leading: stronger than the market and gaining. Weakening: still stronger but fading. Lagging: weaker and still losing ground. Improving: weaker but catching up. Money tends to move around this circle.",
  },
  relativeStrength: {
    group: "market",
    term: "Relative strength",
    text: "How a stock or sector did against Nifty 50 over the same period. +3% means it beat the index by 3 percentage points; a negative number means it did worse.",
  },

  call: {
    group: "calls",
    term: "Call",
    text: "What the rules say for one holding period: strong buy, buy, hold, reduce, sell, avoid, or insufficient data. Each holding period (swing, positional) has its own call; they are never mixed.",
  },
  score: {
    group: "calls",
    term: "Score",
    text: "The evidence for one holding period added up out of 100: trend, momentum, volume, price action, strength against the market, and the market mood, each with a set weight (positional also counts company quality and valuation once fundamentals are connected). 75 or more is in the strong buy band, 62 buy, 45 hold, 35 reduce, below 35 sell. Risk checks can then lower the call, never raise it.",
  },
  confidence: {
    group: "calls",
    term: "Confidence",
    text: "How much of the evidence agrees with the call, out of 100, lowered when data is missing or the score sits close to the edge of its band. It is not a chance of profit: the rules are not validated yet, so no probability is shown.",
  },
  strongBuy: {
    group: "calls",
    term: "Strong buy",
    text: "A score of 75 or more, a firm uptrend in the stock, confidence of 60 or more, and the market in an uptrend. Every risk check passed.",
  },
  buy: {
    group: "calls",
    term: "Buy",
    text: "A score of 62 or more with the stock's own trend confirmed, and a first target at least 1.5 times as far away as the stop. Capped here (no strong buy) when the market is sideways, the sector is lagging or the stock is risky.",
  },
  hold: {
    group: "calls",
    term: "Hold",
    text: "No clear edge: keep a position you already have while its stop holds, but do not start one. A buy becomes a hold in a downtrend, without a confirmed uptrend, or when the target is too close for the risk.",
  },
  reduce: {
    group: "calls",
    term: "Reduce",
    text: "The evidence has weakened (a score of 35 to 45): consider taking some of a position off.",
  },
  sell: {
    group: "calls",
    term: "Sell",
    text: "A score under 35: the evidence points down and the rules would exit.",
  },
  avoid: {
    group: "calls",
    term: "Avoid",
    text: "A hard filter failed, so no call is made whatever the score: the stock trades too thinly, swings too wildly, is in the trade-for-trade segment, has no close on the latest session, or (once fundamentals are connected) shows a critical red flag.",
  },
  insufficient: {
    group: "calls",
    term: "Insufficient data",
    text: "Not enough price history (or no way to set a stop) to judge this stock for this holding period.",
  },
  hardFilters: {
    group: "calls",
    term: "Hard filters",
    text: "Checks that block a call whatever the score: a median traded value of at least ₹1 crore a day, volatility under 80% a year and a daily range under 7% of the price, not in the trade-for-trade segment, a close on the latest session, no critical red flag where the company's results have been read, and no serious adverse event reported by two news sites.",
  },
  swing: {
    group: "calls",
    term: "Swing",
    text: "Trades held for 2 to 15 sessions, judged from daily prices. If the first target is not reached within 15 sessions, the plan says to review the trade.",
  },
  positional: {
    group: "calls",
    term: "Positional",
    text: "Trades held for 2 to 12 weeks, with wider stops and targets than swing trades. If the first target is not reached within 60 sessions, the plan says to review it.",
  },
  investment: {
    group: "calls",
    term: "Investment",
    text: "Holdings of 6 to 24 months, scored mostly on company fundamentals (results, debt, cash flow, valuation). Insufficient data for a company whose results have not been read yet.",
  },
  unvalidated: {
    group: "calls",
    term: "Not validated",
    text: "The rules have not yet shown, in a test on past prices after costs and over enough trades, that they make money. Treat the calls as ideas to research, not as proven.",
  },

  entryZone: {
    group: "plan",
    term: "Entry zone",
    text: "The price range in which the plan buys. Above it the stop would be too far away for the targets; well below it the setup may have failed.",
  },
  pullback: {
    group: "plan",
    term: "Pullback entry",
    text: "Buy within the zone around the last close: the stock is in an uptrend and close to support, so the stop can sit near.",
  },
  breakout: {
    group: "plan",
    term: "Breakout entry",
    text: "Buy only after a daily close above the level shown (a resistance or the 52-week high just overhead). No close above it within 10 sessions means no trade.",
  },
  forHolders: {
    group: "plan",
    term: "For holders",
    text: "A plan for shares you already own: the stop to exit at and the targets, measured from the last close. Not a reason to buy.",
  },
  stop: {
    group: "plan",
    term: "Stop-loss",
    text: "The level where the idea is wrong: a daily close below it means exit. It is set from the stock's normal daily range (ATR) and nearby support, and caps the loss, though a gap down can still open below it.",
  },
  targets: {
    group: "plan",
    term: "Targets",
    text: "Where the plan takes profit: a first target, then a second further out. They are set as multiples of the risk, adjusted to nearby resistance.",
  },
  rewardRisk: {
    group: "plan",
    term: "Reward to risk (R)",
    text: "How far a target is from the entry, counted in units of the distance to the stop. 2R means the target would gain twice what the stop would lose. A buy needs a first target of at least 1.5R.",
  },
  positionSize: {
    group: "plan",
    term: "Position size",
    text: "How many shares to buy so that a stop-out loses no more than the share of capital you are willing to risk on one trade (your limit is in Settings). A high score should never make a position bigger.",
  },

  rsi: {
    group: "stock",
    term: "RSI",
    text: "Relative Strength Index, 0 to 100: how strong the recent gains are against the recent losses (14 sessions). Above 70 is often called overbought, below 30 oversold; in a strong trend it can stay high for long.",
  },
  macd: {
    group: "stock",
    term: "MACD",
    text: "The gap between a 12- and a 26-session exponential average, against its own 9-session average. Above its signal line, momentum is turning up; below, down.",
  },
  adx: {
    group: "stock",
    term: "ADX",
    text: "Average Directional Index: how strong a trend is, whatever its direction. Under 20 there is no real trend; above 25 a clear one.",
  },
  atr: {
    group: "stock",
    term: "ATR",
    text: "Average True Range: how much the price normally moves in a day, in rupees (14 sessions). Stops and targets are set in multiples of it, so a jumpy stock gets a wider stop.",
  },
  relativeVolume: {
    group: "stock",
    term: "Relative volume",
    text: "The day's volume against the stock's recent average. 3× means three times its usual volume: often a sign that large buyers or sellers are active.",
  },
  delivery: {
    group: "stock",
    term: "Delivery %",
    text: "The share of the day's traded shares that changed owner (were delivered) rather than being bought and sold the same day. High delivery on a rise suggests real buying.",
  },
  marketCap: {
    group: "stock",
    term: "Market cap size",
    text: "From NSE's current index lists: Nifty 100 companies are large caps, Nifty Midcap 150 mid caps, Nifty Smallcap 250 small caps and Nifty Microcap 250 micro caps.",
  },
  adjusted: {
    group: "stock",
    term: "Adjusted prices",
    text: "Past prices scaled for splits and bonus issues, so a 1-for-2 split does not look like a 50% fall. Charts and returns use adjusted prices; the close you see for a session is what traded that day.",
  },
  supportResistance: {
    group: "stock",
    term: "Support and resistance",
    text: "Prices where the stock has turned at least twice in the past year. Support is below the price, where falls have stopped before; resistance is above it, where rises have stalled. Stops sit under support and targets are checked against resistance.",
  },
  stockVolatility: {
    group: "stock",
    term: "Volatility of a stock",
    text: "How much the price swings from day to day over the last 20 sessions, scaled to a year. Up to 25% is calm for a stock; above 80% blocks any call (a hard filter).",
  },
  beta: {
    group: "stock",
    term: "Beta",
    text: "How much the stock tends to move when Nifty 50 moves, measured over the past year. 1 means in step with the index; 1.5 means about one and a half times as much, up and down; under 1, less.",
  },
  gaps: {
    group: "stock",
    term: "Gap openings",
    text: "Sessions that open 3% or more away from the previous close. A gap can jump over a stop, so a stock that gaps often can lose more than its plan says.",
  },
  liquidity: {
    group: "stock",
    term: "Liquidity",
    text: "How much of the stock trades in a day, in rupees: the median of the last 20 sessions. Under ₹1 crore a day is too thin to trade well and blocks any call (a hard filter).",
  },
  riskLevel: {
    group: "stock",
    term: "Risk level",
    text: "Six readings from the past year, each scored from calm to risky: volatility, the daily range (ATR), the largest fall from a peak, gap openings, beta, and the value traded a day. Their average out of 100 gives the level: under 25 low, under 50 moderate, under 75 high, above that extreme. A high or extreme level keeps a call from being a strong buy.",
  },
  mansfield: {
    group: "stock",
    term: "Mansfield relative strength",
    text: "The stock's price against Nifty 50, compared with the average of that same comparison over the past 250 sessions. Above zero, the stock is doing better against the market than it usually does: a sign of leadership.",
  },

  backtest: {
    group: "results",
    term: "Backtest",
    text: "The rules run on past prices as if trading then, using only what was known each day, with brokerage, taxes, stamp duty and slippage taken off every trade.",
  },
  paperRecord: {
    group: "results",
    term: "Paper record",
    text: "Every new buy call from the daily runs, followed as if it had been taken, with the backtest's fill rules and costs. It shows how the live calls really do. No money is involved.",
  },
  winRate: {
    group: "results",
    term: "Win rate",
    text: "The share of closed trades that made money after costs. A low win rate can still be profitable if the wins are much bigger than the losses.",
  },
  profitFactor: {
    group: "results",
    term: "Profit factor",
    text: "Money made on winning trades divided by money lost on losing ones. Above 1 the rules made money; 1.5 or more is good.",
  },
  expectancy: {
    group: "results",
    term: "Expectancy",
    text: "What an average trade made after costs, as a percentage. The number that matters most: it must be above zero, with enough trades to be sure.",
  },
  drawdown: {
    group: "results",
    term: "Maximum drawdown",
    text: "The deepest fall from a high point of the portfolio to a later low. It is how much pain you would have had to sit through.",
  },
  cagr: {
    group: "results",
    term: "CAGR",
    text: "Compound annual growth rate: the steady yearly return that would turn the starting value into the end value.",
  },
  sharpe: {
    group: "results",
    term: "Sharpe ratio",
    text: "Return per unit of ups and downs (volatility). Higher is better; above 1 is good for a trading strategy.",
  },
  confidenceInterval: {
    group: "results",
    term: "95% interval",
    text: "The range the true average trade result probably lies in, given how many trades there were and how much they varied. If it includes zero, the test cannot tell whether the rules make money.",
  },

  endOfDay: {
    group: "data",
    term: "End of day",
    text: "Calls, scores and charts use NSE's official closing prices, loaded every weekday evening after NSE publishes them. During market hours some pages also show NSE's live price next to them, delayed 1–3 minutes and marked with its time; it is not used for the calls.",
  },
  session: {
    group: "data",
    term: "Session",
    text: "One trading day on NSE (9:15 to 15:30 IST). 250 sessions is about a year.",
  },
  stale: {
    group: "data",
    term: "Stale data",
    text: "The latest prices are more than four days old, so the daily load has probably failed. Do not act on the calls until it runs again.",
  },
} satisfies Record<string, GlossaryEntry>;

export type TermKey = keyof typeof GLOSSARY;
