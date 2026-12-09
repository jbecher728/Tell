// The X-Ray: turn a wallet's public history into "what it does",
// "skill or luck" and "is it still working". Pure functions, no network.

const DAY = 864e5;
const dayKey = (ts) => new Date(ts).toISOString().slice(0, 10);
const median = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sum = (a) => a.reduce((x, y) => x + y, 0);

// Polymarket rule changes that hit the short crypto markets (2026).
export const PM_RULE_CHANGES = [
  { date: '2026-01-05', label: 'Taker fees on 15-min crypto' },
  { date: '2026-02-18', label: 'Half-second taker delay removed' },
  { date: '2026-03-30', label: 'Steeper fee curve' },
];

// ---------- shared statistics ----------

/** Probability that n fair coin flips contain a run of at least L heads. */
export function probRunAtLeast(n, L) {
  if (L <= 0) return 1;
  if (L > n) return 0;
  // dp[k] = P(current run == k and no run >= L yet)
  let dp = new Array(L).fill(0); dp[0] = 1;
  for (let i = 0; i < n; i++) {
    const next = new Array(L).fill(0);
    for (let k = 0; k < L; k++) {
      if (!dp[k]) continue;
      next[0] += dp[k] * 0.5;
      if (k + 1 < L) next[k + 1] += dp[k] * 0.5;
    }
    dp = next;
  }
  return 1 - sum(dp);
}

/** events: [{ts, pnl}] -> sorted daily series [{day, pnl}] */
export function dailySeries(events) {
  const m = new Map();
  for (const e of events) {
    if (!Number.isFinite(e.pnl) || !Number.isFinite(e.ts)) continue;
    const k = dayKey(e.ts);
    m.set(k, (m.get(k) || 0) + e.pnl);
  }
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([day, pnl]) => ({ day, pnl }));
}

export function skillStats(daily) {
  const p = daily.map((d) => d.pnl);
  const n = p.length;
  if (n < 5) return { days: n, verdict: 'Not enough history', tone: 'warn' };
  const mean = sum(p) / n;
  const sd = Math.sqrt(sum(p.map((x) => (x - mean) ** 2)) / (n - 1)) || 1e-9;
  let run = 0, best = 0, peak = 0, cum = 0, maxDd = 0;
  for (const x of p) {
    run = x > 0 ? run + 1 : 0; best = Math.max(best, run);
    cum += x; peak = Math.max(peak, cum); maxDd = Math.min(maxDd, cum - peak);
  }
  const green = p.filter((x) => x > 0).length;
  const tStat = (mean / sd) * Math.sqrt(n);
  const streakOdds = probRunAtLeast(n, best);
  let verdict, tone;
  if (mean <= 0) { verdict = 'Losing overall'; tone = 'bad'; }
  else if (tStat >= 3 && green / n >= 0.6) { verdict = 'Looks like skill'; tone = 'good'; }
  else if (tStat >= 2) { verdict = 'Probably skill, could be luck'; tone = 'warn'; }
  else { verdict = "Can't rule out luck"; tone = 'warn'; }
  return {
    days: n, total: sum(p), mean, sd, tStat, sharpe: (mean / sd) * Math.sqrt(365),
    greenPct: green / n, longestStreak: best, streakOdds,
    bestDay: Math.max(...p), worstDay: Math.min(...p), maxDrawdown: maxDd, verdict, tone,
  };
}

export function stillWorking(daily, now = Date.now()) {
  if (daily.length < 5) return { verdict: 'Not enough history', tone: 'warn', windows: [] };
  const life = sum(daily.map((d) => d.pnl)) / daily.length;
  const windows = [30, 60, 90].map((w) => {
    const since = dayKey(now - w * DAY);
    const sub = daily.filter((d) => d.day >= since);
    const total = sum(sub.map((d) => d.pnl));
    return { days: w, activeDays: sub.length, total, perActiveDay: sub.length ? total / sub.length : 0 };
  });
  const lastActive = daily[daily.length - 1].day;
  const idleDays = Math.floor((now - Date.parse(lastActive)) / DAY);
  const w30 = windows[0];
  let verdict, tone;
  if (idleDays > 21) { verdict = `Stopped trading ${idleDays} days ago`; tone = 'bad'; }
  else if (w30.activeDays && w30.total < 0) { verdict = 'Losing over the last 30 days'; tone = 'bad'; }
  else if (life > 0 && w30.perActiveDay < life * 0.5) { verdict = 'Still positive, but fading'; tone = 'warn'; }
  else if (w30.total > 0) { verdict = 'Still working'; tone = 'good'; }
  else { verdict = 'Quiet lately'; tone = 'warn'; }
  return { verdict, tone, windows, lifetimePerDay: life, lastActive, idleDays };
}

function ruleChangeImpact(daily, changes) {
  return changes.map((c) => {
    const before = daily.filter((d) => d.day < c.date).slice(-30);
    const after = daily.filter((d) => d.day >= c.date).slice(0, 30);
    const avg = (a) => (a.length ? sum(a.map((d) => d.pnl)) / a.length : null);
    return { ...c, before: avg(before), after: avg(after), beforeDays: before.length, afterDays: after.length };
  });
}

// ---------- Polymarket ----------

export function classifyMarket(title) {
  const t = title.toLowerCase();
  const asset = /bitcoin|\bbtc\b/.test(t) ? 'BTC' : /ethereum|\beth\b/.test(t) ? 'ETH' : /solana|\bsol\b/.test(t) ? 'SOL' : /\bxrp\b/.test(t) ? 'XRP' : null;
  let kind = 'other';
  if (/up or down/.test(t)) kind = 'updown';
  else if (asset && /(above|below|reach|dip|hit|between|price of|greater|less than)/.test(t)) kind = 'threshold';
  else if (/( vs\.? |win|nba|nfl|nhl|mlb|premier league|champions|ufc|match)/.test(t)) kind = 'sports';
  else if (/(election|president|senate|trump|fed |rate|governor|parliament|prime minister)/.test(t)) kind = 'politics';
  return { asset, kind };
}

const KIND_LABEL = { updown: 'Short crypto "Up or Down"', threshold: 'Crypto price levels', sports: 'Sports', politics: 'Politics & macro', other: 'Other' };

export function xrayPolymarket({ trades, activity }, now = Date.now()) {
  const buys = trades.filter((t) => t.side === 'BUY' && t.price > 0 && t.size > 0);
  const sells = trades.filter((t) => t.side === 'SELL');
  const vol = (t) => (Number.isFinite(t.usdc) ? t.usdc : t.size * t.price);

  // market mix by buy volume
  const mix = {};
  const assets = {};
  for (const t of buys) {
    const c = classifyMarket(t.title);
    mix[c.kind] = (mix[c.kind] || 0) + vol(t);
    if (c.asset) assets[c.asset] = (assets[c.asset] || 0) + vol(t);
  }
  const buyVol = sum(Object.values(mix)) || 1;
  const mixPct = Object.fromEntries(Object.entries(mix).map(([k, v]) => [k, v / buyVol]));

  // both sides + pair cost
  const byMarket = new Map();
  for (const t of buys) {
    const m = byMarket.get(t.market) || { title: t.title, outcomes: new Map() };
    const o = m.outcomes.get(t.outcome) || { cost: 0, size: 0 };
    o.cost += t.size * t.price; o.size += t.size;
    m.outcomes.set(t.outcome, o);
    byMarket.set(t.market, m);
  }
  const markets = [...byMarket.values()];
  const both = markets.filter((m) => m.outcomes.size >= 2);
  const pairCosts = both.map((m) => sum([...m.outcomes.values()].slice(0, 2).map((o) => o.cost / o.size)));

  // price buckets
  const bucket = { under20: 0, mid: 0, over95: 0 };
  for (const t of buys) {
    if (t.price < 0.2) bucket.under20 += vol(t); else if (t.price > 0.95) bucket.over95 += vol(t); else bucket.mid += vol(t);
  }
  const bucketPct = Object.fromEntries(Object.entries(bucket).map(([k, v]) => [k, v / buyVol]));

  // cash flow per day ~ realized profit
  const flow = activity.map((a) => {
    const usdc = Number.isFinite(a.usdc) ? a.usdc : a.size * a.price;
    let pnl = 0;
    if (a.type === 'TRADE') pnl = a.side === 'BUY' ? -usdc : usdc;
    else if (['REDEEM', 'MERGE', 'REWARD', 'YIELD', 'MAKER_REBATE', 'TAKER_REBATE', 'REFERRAL_REWARD'].includes(a.type)) pnl = usdc;
    else if (a.type === 'SPLIT') pnl = -usdc;
    return { ts: a.ts, pnl };
  });
  const daily = dailySeries(flow);
  const tsAll = trades.map((t) => t.ts).filter(Number.isFinite);
  const spanDays = tsAll.length ? Math.max(1, (Math.max(...tsAll) - Math.min(...tsAll)) / DAY) : 0;

  const updown = mixPct.updown || 0;
  const threshold = mixPct.threshold || 0;
  const bothShare = markets.length ? both.length / markets.length : 0;
  const sellShare = trades.length ? sells.length / trades.length : 0;
  const medPair = median(pairCosts);

  let pattern;
  if (updown > 0.6 && bothShare > 0.6) pattern = 'pair';
  else if (updown > 0.6) pattern = 'speed';
  else if (threshold > 0.5) pattern = 'option';
  else if (bucketPct.over95 > 0.5) pattern = 'nearcertain';
  else pattern = 'discretionary';

  return {
    source: 'polymarket',
    sample: { trades: trades.length, activity: activity.length, spanDays, perDay: trades.length / (spanDays || 1), from: tsAll.length ? Math.min(...tsAll) : null },
    mix: Object.entries(mixPct).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: KIND_LABEL[k], share: v })),
    assets: Object.entries(assets).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ label: k, share: v / buyVol })),
    markets: markets.length, bothShare, medianPairCost: medPair, sellShare, holdsToEnd: sellShare < 0.05,
    priceBuckets: bucketPct,
    pattern, patternInfo: PATTERNS[pattern],
    daily, skill: skillStats(daily), working: stillWorking(daily, now),
    rules: ruleChangeImpact(daily, PM_RULE_CHANGES),
  };
}

// ---------- Hyperliquid ----------

export function xrayHyperliquid({ fills, funding, state }, now = Date.now()) {
  const notional = (f) => f.price * f.size;
  const coins = {};
  let takerN = 0, opensLong = 0, opensShort = 0;
  for (const f of fills) {
    coins[f.coin] = (coins[f.coin] || 0) + notional(f);
    if (f.taker) takerN++;
    if (/open long/i.test(f.dir)) opensLong++;
    if (/open short/i.test(f.dir)) opensShort++;
  }
  const totalNotional = sum(Object.values(coins)) || 1;
  const fees = sum(fills.map((f) => f.fee));
  const closed = sum(fills.map((f) => f.closedPnl));
  const fund = sum(funding.map((f) => f.usdc));
  const events = [
    ...fills.map((f) => ({ ts: f.ts, pnl: f.closedPnl - f.fee })),
    ...funding.map((f) => ({ ts: f.ts, pnl: f.usdc })),
  ];
  const daily = dailySeries(events);
  const ts = fills.map((f) => f.ts);
  const spanDays = ts.length ? Math.max(1, (Math.max(...ts) - Math.min(...ts)) / DAY) : 0;
  const takerShare = fills.length ? takerN / fills.length : 0;
  const net = closed - fees + fund;
  const opens = opensLong + opensShort || 1;

  let pattern;
  if (takerShare < 0.3 && fills.length / (spanDays || 1) > 50) pattern = 'hlmaker';
  else if (net > 0 && fund > 0.4 * net) pattern = 'hlfunding';
  else if (fills.length / (spanDays || 1) > 200) pattern = 'hlspeed';
  else pattern = 'hldirectional';

  return {
    source: 'hyperliquid',
    sample: { trades: fills.length, spanDays, perDay: fills.length / (spanDays || 1), from: ts.length ? Math.min(...ts) : null },
    mix: Object.entries(coins).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => ({ label: k, share: v / totalNotional })),
    takerShare, longShare: opensLong / opens, fees, closedPnl: closed, funding: fund, net,
    accountValue: Number(state?.marginSummary?.accountValue) || null,
    openPositions: (state?.assetPositions || []).map((p) => p.position).filter(Boolean).map((p) => ({ coin: p.coin, size: Number(p.szi), pnl: Number(p.unrealizedPnl) })),
    pattern, patternInfo: PATTERNS[pattern],
    daily, skill: skillStats(daily), working: stillWorking(daily, now), rules: [],
  };
}

// ---------- patterns + the converter ----------

export const PATTERNS = {
  pair: {
    name: 'Pair trade',
    what: 'Buys both Up and Down in short crypto markets when the pair costs under $1, then collects $1 at the end no matter which way price moves.',
    kalshi: "Kalshi's 15-minute crypto markets: buy YES and NO together only when YES ask + NO ask + both fees is under $1.00. Tell's scanner checks this, but after fees it almost never happens.",
    other: 'No clean stock or options version. Two-sided pricing gaps like this only exist on prediction markets.',
    lost: "Fees. Kalshi charges about 7% × price × (1 − price) on each side, which eats the 1–3¢ the pair used to leave.",
    convertible: 'poor',
  },
  speed: {
    name: 'Speed trade',
    what: 'Buys one side of short "Up or Down" markets right after the real crypto price moves, before the prediction market catches up.',
    kalshi: "Same idea on Kalshi's 15-minute markets, but it needs a server next to the exchange. From a home connection or a phone, you lose the race.",
    other: 'A crypto exchange version (buy spot after a fast move) is just momentum trading, a different and much weaker edge.',
    lost: 'The whole edge is speed. Platforms now reprice in the same second and charge fees on exactly these trades.',
    convertible: 'no',
  },
  option: {
    name: 'Option-pricing loop',
    what: 'Works out the real chance of "above $X by the date" from the live price and how much the coin usually moves, buys whichever side is too cheap, and holds to the end.',
    kalshi: "Kalshi's Bitcoin and Ether price-level markets (KXBTCD, KXETHD). This is the strategy Tell paper trades: sides priced 20–95¢, at least 3¢ of edge after fees, hold to the end.",
    other: 'A call spread on a Bitcoin or Ether ETF (IBIT, ETHA) pays out like a yes/no bet between two prices. Needs options approval at a broker.',
    lost: 'Different settlement prices (Kalshi uses CF Benchmarks, Polymarket uses Binance or Chainlink), fees, and fewer price levels to choose from.',
    convertible: 'good',
  },
  nearcertain: {
    name: 'Near-certain sweeper',
    what: 'Mostly buys outcomes priced above 95¢ that are already almost decided, earning a few cents each time.',
    kalshi: 'Possible on Kalshi, but its fees take a big bite of a 2–5¢ gain, and one surprise wipes out dozens of wins.',
    other: 'Similar to selling far out-of-the-money options: small steady income, rare big losses.',
    lost: 'Fees and the rare blow-up. Check the worst day before copying.',
    convertible: 'poor',
  },
  discretionary: {
    name: 'Human-style picker',
    what: 'Trades a mix of events (sports, politics, news) with no single mechanical rule. Results depend on judgment or inside information, not a repeatable system.',
    kalshi: 'Kalshi lists many of the same events, but there is no rule to copy, only the person.',
    other: 'Nothing mechanical to convert.',
    lost: 'The person. Copying someone else\'s picks late is usually worse than the picks themselves.',
    convertible: 'no',
  },
  hlmaker: {
    name: 'Market maker',
    what: 'Rests orders on both sides of the order book and earns the spread and maker rebates, trading many times a day.',
    kalshi: 'Not a Kalshi strategy. On US platforms this needs exchange-grade speed and a lot of capital.',
    other: 'Same idea on Coinbase Advanced with limit orders, but rebates are smaller and competition is professional.',
    lost: 'Speed, rebate tiers and inventory risk when price runs.',
    convertible: 'poor',
  },
  hlfunding: {
    name: 'Funding harvester',
    what: 'Most of the profit comes from funding payments: it holds the side of a perpetual that the crowd is paying to be against.',
    kalshi: 'No Kalshi version.',
    other: 'US version: hold spot crypto and short CME micro futures when futures trade above spot (a "cash-and-carry" trade). Lower returns, much lower risk.',
    lost: 'US futures pay their premium differently than Hyperliquid funding, and margin needs are higher.',
    convertible: 'fair',
  },
  hlspeed: {
    name: 'High-frequency taker',
    what: 'Hundreds of aggressive trades a day, paying fees to grab short-lived price moves.',
    kalshi: 'No realistic version from home.',
    other: 'Not practical for a retail account.',
    lost: 'Speed and fee tiers.',
    convertible: 'no',
  },
  hldirectional: {
    name: 'Directional trader',
    what: 'Takes long or short positions and holds them, betting on where prices go.',
    kalshi: "Kalshi's price-level markets can express a view on Bitcoin or Ether with a capped loss.",
    other: 'Spot crypto on Coinbase, or CME micro Bitcoin/Ether futures for shorting.',
    lost: 'Leverage choices and the exact entries. Copying late gives worse prices.',
    convertible: 'fair',
  },
};

// The three bots from the video, with their known rules.
export const KINGS = [
  { name: 'coinman2', source: 'polymarket', wallet: '0x55be7aa03ecfbe37aa5460db791205f7ac9ddca3', status: 'Still trading', pattern: 'option' },
  { name: 'gabagool22', source: 'polymarket', wallet: '0xb27bc932bf8110d8f78e55da7d5f0497a18b5b82', status: 'Stopped 21 Feb 2026', pattern: 'pair' },
  { name: '0x8dxd', source: 'polymarket', wallet: '0x63ce342161250d705dc0b16df89036c8e5f9ba9a', status: 'Stopped 25 Mar 2026', pattern: 'speed' },
];
