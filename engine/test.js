// Offline tests: no network. `node engine/test.js`
import assert from 'node:assert/strict';
import { probAbove, impliedVol, realizedVol, kalshiFee, normCdf } from '../docs/lib/pricing.js';
import { probRunAtLeast, xrayPolymarket, xrayHyperliquid, classifyMarket, skillStats } from '../docs/lib/xray.js';
import { evaluate, place, settle, newState } from './strategy.js';

let passed = 0;
const t = (name, fn) => { try { fn(); passed++; } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; } };
const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

// pricing
t('normCdf', () => { near(normCdf(0), 0.5); near(normCdf(1.96), 0.975, 1e-3); near(normCdf(-1.96), 0.025, 1e-3); });
t('probAbove at the money ~ 0.5', () => near(probAbove(100, 100, 0.5, 1 / 365), 0.5, 0.01));
t('probAbove far below strike ~ 0', () => assert.ok(probAbove(100, 150, 0.5, 1 / 365) < 0.001));
t('impliedVol round trip', () => { const p = probAbove(100, 104, 0.6, 3 / 365); near(impliedVol(100, 104, 3 / 365, p), 0.6, 1e-3); });
t('realizedVol of flat series is ~0', () => near(realizedVol(new Array(50).fill(100)), 0));
t('kalshi fee', () => { assert.equal(kalshiFee(0.5, 1), 0.02); assert.equal(kalshiFee(0.5, 100), 1.75); });

// stats
t('run odds: 10 heads in 10 flips', () => near(probRunAtLeast(10, 10), 1 / 1024, 1e-6));
t('run odds: run of 1 in 3 flips', () => near(probRunAtLeast(3, 1), 7 / 8, 1e-9));
t('classifier', () => {
  assert.equal(classifyMarket('Bitcoin Up or Down - Nov 20, 10:15AM-10:30AM ET').kind, 'updown');
  assert.equal(classifyMarket('Will the price of Bitcoin be above $62,000 on July 25?').kind, 'threshold');
  assert.equal(classifyMarket('Will Solana dip to $40 by December 31?').kind, 'threshold');
});
t('skill: steady winner looks like skill', () => {
  const daily = Array.from({ length: 60 }, (_, i) => ({ day: `2026-01-${i}`, pnl: 100 + (i % 3) * 10 }));
  assert.equal(skillStats(daily).verdict, 'Looks like skill');
});

// a synthetic pair trader: buys Up and Down in each 15-min market for 97c total
const NOW = Date.parse('2026-12-01T00:00:00Z');
function pairTrader(days) {
  const trades = [], activity = [];
  for (let d = 0; d < days; d++) {
    for (let k = 0; k < 4; k++) {
      const ts = NOW - (days - d) * 864e5 + k * 9e5;
      const m = `m${d}-${k}`;
      const title = 'Bitcoin Up or Down - 10:15AM-10:30AM ET';
      for (const [outcome, price] of [['Up', 0.48], ['Down', 0.49]]) {
        const tr = { type: 'TRADE', side: 'BUY', market: m, title, outcome, size: 100, price, usdc: 100 * price, ts };
        trades.push(tr); activity.push(tr);
      }
      activity.push({ type: 'REDEEM', market: m, title, usdc: 100, ts: ts + 9e5 });
    }
  }
  return { trades, activity };
}
t('xray detects the pair trade', () => {
  const r = xrayPolymarket(pairTrader(40), NOW);
  assert.equal(r.pattern, 'pair');
  near(r.medianPairCost, 0.97);
  assert.ok(r.bothShare > 0.99);
  assert.ok(r.skill.mean > 0);
  assert.equal(r.working.verdict, 'Still working');
});
t('xray hyperliquid basics', () => {
  const fills = Array.from({ length: 30 }, (_, i) => ({ coin: 'BTC', side: 'BUY', dir: 'Open Long', price: 90000, size: 0.01, closedPnl: 20, fee: 1, taker: true, ts: NOW - i * 864e5 }));
  const r = xrayHyperliquid({ fills, funding: [], state: null }, NOW);
  near(r.net, 30 * 19);
  assert.equal(r.longShare, 1);
});

// strategy
const market = (o) => ({ ticker: 'KXBTCD-T', title: 'BTC above 100k', strike_type: 'greater', floor_strike: 100000, close_time: new Date(NOW + 24 * 36e5).toISOString(), ...o });
t('evaluate buys a too-cheap YES', () => {
  // spot well above strike -> fair YES ~0.9; ask 0.70
  const r = evaluate(market({ yes_ask_dollars: '0.70', yes_bid_dollars: '0.68', no_ask_dollars: '0.32' }), 103000, 0.5, NOW, { ...cfg(), maxVolRatio: 99 });
  assert.ok(r.trade, JSON.stringify(r));
  assert.equal(r.trade.side, 'yes');
});
t('evaluate skips outside 20-95c', () => {
  const r = evaluate(market({ yes_ask_dollars: '0.97', yes_bid_dollars: '0.96', no_ask_dollars: '0.04' }), 120000, 0.5, NOW, { ...cfg(), maxVolRatio: 99 });
  assert.ok(r.skip);
});
t('evaluate skips on volatility disagreement', () => {
  // market priced ~coin flip while model says ~0.9 -> implied vol much higher
  const r = evaluate(market({ yes_ask_dollars: '0.52', yes_bid_dollars: '0.50', no_ask_dollars: '0.50' }), 103000, 0.3, NOW);
  assert.equal(r.skip, 'volatility disagreement');
});
function cfg() { return { minPrice: 0.2, maxPrice: 0.95, minEdge: 0.03, maxVolRatio: 1.5, minHoursLeft: 1, maxHoursLeft: 192, maxOpen: 40, maxNewPerRun: 5, stakePerTrade: 10 }; }

const s = newState();
const cand = { ticker: 'X', side: 'yes', price: 0.5, edge: 0.1, closeTs: NOW - 36e5 };
assert.equal(place(s, [cand], NOW, cfg()), 1);
const cost = s.open[0].cost;
await settle(s, NOW, async () => ({ result: 'yes' }));
t('settle pays out a win', () => { assert.equal(s.open.length, 0); near(s.closed[0].pnl, 20 - cost); near(s.cash, 1000 - cost + 20); });

console.log(process.exitCode ? 'TESTS FAILED' : `All ${passed} tests passed`);
