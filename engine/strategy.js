// coinman2's option-pricing loop, on paper, on Kalshi.
// Rules: model the real chance from live price + realized volatility,
// buy the side priced below that chance (after fees), only 20–95¢,
// skip when the market's volatility and ours disagree by more than 1.5×,
// hold to the end. Never sells.

import { probAbove, impliedVol, realizedVol, kalshiFee } from '../docs/lib/pricing.js';
import { kalshiMarkets, kalshiMarket, kalshiPrice, coinbaseSpot, coinbaseHourlyCloses } from '../docs/lib/sources.js';

export const CONFIG = {
  series: [
    { series: 'KXBTCD', product: 'BTC-USD', asset: 'BTC' },
    { series: 'KXETHD', product: 'ETH-USD', asset: 'ETH' },
  ],
  startingCash: 1000,
  stakePerTrade: 10,
  minPrice: 0.20,
  maxPrice: 0.95,
  minEdge: 0.03, // dollars per contract, after fees
  maxVolRatio: 1.5,
  minHoursLeft: 1,
  maxHoursLeft: 24 * 8,
  maxOpen: 40,
  maxNewPerRun: 5,
};

const HOUR = 36e5;
const YEAR_MS = 365 * 864e5;

export function newState() {
  return { version: 1, startedAt: new Date().toISOString(), cash: CONFIG.startingCash, open: [], closed: [], signals: [], equityLog: [], lastRun: null, errors: [] };
}

/** Pure evaluation of one market. Returns a candidate trade or a skip reason. */
export function evaluate(m, spot, rv, now = Date.now(), cfg = CONFIG) {
  const type = m.strike_type;
  let strike, yesIsAbove;
  if (type === 'greater' || type === 'greater_or_equal') { strike = Number(m.floor_strike); yesIsAbove = true; }
  else if (type === 'less' || type === 'less_or_equal') { strike = Number(m.cap_strike); yesIsAbove = false; }
  else return { skip: 'range market' };
  if (!(strike > 0)) return { skip: 'no strike' };

  const closeTs = Date.parse(m.close_time || m.expected_expiration_time || m.latest_expiration_time);
  const hoursLeft = (closeTs - now) / HOUR;
  if (!(hoursLeft >= cfg.minHoursLeft && hoursLeft <= cfg.maxHoursLeft)) return { skip: 'time window' };
  const years = (closeTs - now) / YEAR_MS;

  const pAbove = probAbove(spot, strike, rv, years);
  const pYes = yesIsAbove ? pAbove : 1 - pAbove;

  const yesAsk = kalshiPrice(m, 'yes_ask');
  const noAsk = kalshiPrice(m, 'no_ask');
  const yesBid = kalshiPrice(m, 'yes_bid');

  // market-implied volatility from the mid price, compared with ours
  let volRatio = null;
  if (yesBid > 0 && yesAsk > 0 && yesAsk < 1) {
    const mid = (yesBid + yesAsk) / 2;
    const midAbove = yesIsAbove ? mid : 1 - mid;
    const iv = impliedVol(spot, strike, years, midAbove);
    if (iv) volRatio = Math.max(iv / rv, rv / iv);
  }
  if (volRatio !== null && volRatio > cfg.maxVolRatio) return { skip: 'volatility disagreement', volRatio };

  const sides = [];
  if (yesAsk > 0) sides.push({ side: 'yes', price: yesAsk, p: pYes });
  if (noAsk > 0) sides.push({ side: 'no', price: noAsk, p: 1 - pYes });
  let best = null;
  for (const s of sides) {
    if (s.price < cfg.minPrice || s.price > cfg.maxPrice) continue;
    const fee = kalshiFee(s.price, 1);
    const edge = s.p - s.price - fee;
    if (!best || edge > best.edge) best = { ...s, fee, edge };
  }
  if (!best) return { skip: 'price outside 20–95¢' };
  const base = { ticker: m.ticker, title: m.title || m.ticker, strike, yesIsAbove, closeTs, hoursLeft, pYes, volRatio, ...best };
  if (best.edge < cfg.minEdge) return { skip: 'edge too small', ...base };
  return { trade: base };
}

async function marketsWithContext(cfg) {
  const out = [];
  for (const s of cfg.series) {
    const [markets, spot, closes] = await Promise.all([
      kalshiMarkets(s.series, 'open'), coinbaseSpot(s.product), coinbaseHourlyCloses(s.product, 168),
    ]);
    const rv = realizedVol(closes, 1);
    if (!rv || !spot) throw new Error(`No price/volatility for ${s.product}`);
    out.push({ ...s, markets, spot, rv });
  }
  return out;
}

export async function settle(state, now = Date.now(), fetchMarket = kalshiMarket) {
  const still = [];
  for (const pos of state.open) {
    if (now < pos.closeTs + 5 * 60e3) { still.push(pos); continue; }
    try {
      const m = await fetchMarket(pos.ticker);
      const result = String(m.result || '').toLowerCase();
      if (result !== 'yes' && result !== 'no') { still.push(pos); continue; }
      const won = result === pos.side;
      const payout = won ? pos.contracts : 0;
      state.cash += payout;
      state.closed.push({ ...pos, result, won, payout, pnl: payout - pos.cost, settledAt: now });
    } catch (e) {
      still.push(pos);
      state.errors.push({ at: now, msg: `settle ${pos.ticker}: ${e.message}` });
    }
  }
  state.open = still;
}

export function place(state, candidates, now = Date.now(), cfg = CONFIG) {
  const held = new Set(state.open.map((p) => p.ticker));
  const picks = candidates.filter((c) => !held.has(c.ticker)).sort((a, b) => b.edge - a.edge);
  let placed = 0;
  for (const c of picks) {
    if (placed >= cfg.maxNewPerRun || state.open.length >= cfg.maxOpen) break;
    const contracts = Math.floor(cfg.stakePerTrade / c.price);
    if (contracts < 1) continue;
    const fee = kalshiFee(c.price, contracts);
    const cost = contracts * c.price + fee;
    if (cost > state.cash) break;
    state.cash -= cost;
    state.open.push({ ...c, contracts, fee, cost, openedAt: now });
    placed++;
  }
  return placed;
}

export function equity(state) {
  // open positions valued at cost (conservative: no mark-to-market)
  return state.cash + state.open.reduce((a, p) => a + p.cost, 0);
}

export async function tick(state, now = Date.now(), cfg = CONFIG) {
  state.errors = (state.errors || []).slice(-20);
  await settle(state, now);
  const groups = await marketsWithContext(cfg);
  const candidates = [];
  const near = [];
  for (const g of groups) {
    for (const m of g.markets) {
      const r = evaluate(m, g.spot, g.rv, now, cfg);
      if (r.trade) candidates.push({ ...r.trade, asset: g.asset });
      else if (r.edge !== undefined) near.push({ ...r, asset: g.asset });
    }
  }
  const placed = place(state, candidates, now, cfg);
  state.signals = [...candidates, ...near].sort((a, b) => b.edge - a.edge).slice(0, 15)
    .map(({ ticker, title, asset, strike, yesIsAbove, side, price, p, edge, hoursLeft, volRatio, skip }) => ({ ticker, title, asset, strike, yesIsAbove, side, price, p, edge, hoursLeft, volRatio, skip: skip || null }));
  state.market = groups.map((g) => ({ asset: g.asset, spot: g.spot, vol: g.rv, open: g.markets.length }));
  state.lastRun = new Date(now).toISOString();
  state.equityLog.push({ t: now, equity: Math.round(equity(state) * 100) / 100 });
  if (state.equityLog.length > 3000) state.equityLog = state.equityLog.filter((_, i) => i % 2 === 0);
  state.closed = state.closed.slice(-1000);
  return { placed, candidates: candidates.length };
}
