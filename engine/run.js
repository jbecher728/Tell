// Runs every 5 minutes on GitHub Actions.
//   node engine/run.js --data <folder>
// 1. Settles and places paper trades (Kalshi, coinman2 rules)
// 2. Refreshes the three kings' X-Rays about once an hour
// Results are JSON files the web app reads.

import fs from 'node:fs';
import path from 'node:path';
import { tick, newState, equity } from './strategy.js';
import { polymarketHistory } from '../docs/lib/sources.js';
import { xrayPolymarket, KINGS } from '../docs/lib/xray.js';
import { polymarketLeaders, hyperliquidLeaders } from './leaders.js';

const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : dflt; };
const dataDir = path.resolve(arg('--data', 'data'));
fs.mkdirSync(path.join(dataDir, 'kings'), { recursive: true });

const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } };
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v));

const now = Date.now();
const status = { at: new Date(now).toISOString(), steps: {} };

// 1. paper strategy
const paperFile = path.join(dataDir, 'paper.json');
const state = readJson(paperFile, null) || newState();
try {
  const r = await tick(state, now);
  status.steps.strategy = { ok: true, ...r, open: state.open.length, equity: equity(state) };
} catch (e) {
  state.errors = [...(state.errors || []), { at: now, msg: e.message }].slice(-20);
  status.steps.strategy = { ok: false, error: e.message };
}
writeJson(paperFile, state);

// 2. kings, hourly
for (const k of KINGS) {
  const f = path.join(dataDir, 'kings', `${k.name}.json`);
  const prev = readJson(f, null);
  if (prev && now - prev.builtAt < 55 * 60e3 && !process.argv.includes('--force')) continue;
  try {
    const hist = await polymarketHistory(k.wallet, { max: 5000 });
    const report = xrayPolymarket(hist, now);
    writeJson(f, { ...k, builtAt: now, report });
    status.steps[k.name] = { ok: true, trades: hist.trades.length };
  } catch (e) {
    status.steps[k.name] = { ok: false, error: e.message };
  }
}

// 3. top bots this month, hourly
const leadersFile = path.join(dataDir, 'leaders.json');
const leaders = readJson(leadersFile, { polymarket: [], hyperliquid: [] });
if (!leaders.builtAt || now - leaders.builtAt > 55 * 60e3 || process.argv.includes('--force')) {
  for (const [key, fn] of [['polymarket', polymarketLeaders], ['hyperliquid', hyperliquidLeaders]]) {
    try { leaders[key] = await fn(); status.steps[`leaders-${key}`] = { ok: true, count: leaders[key].length, bots: leaders[key].filter((r) => r.bot).length }; }
    catch (e) { status.steps[`leaders-${key}`] = { ok: false, error: e.message }; }
  }
  leaders.builtAt = now;
  writeJson(leadersFile, leaders);
}

// 4. which sources let a browser (GitHub Pages origin) read them?
const ORIGIN = 'https://jbecher728.github.io';
const probes = [
  ['polymarket-search', 'GET', 'https://gamma-api.polymarket.com/public-search?q=coinman2&search_profiles=true'],
  ['polymarket-activity-v2', 'GET', 'https://data-api.polymarket.com/v2/activity?user=0x55be7aa03ecfbe37aa5460db791205f7ac9ddca3&limit=1'],
  ['hyperliquid', 'OPTIONS', 'https://api.hyperliquid.xyz/info'],
];
status.cors = {};
for (const [name, method, url] of probes) {
  try {
    const headers = { origin: ORIGIN };
    if (method === 'OPTIONS') { headers['access-control-request-method'] = 'POST'; headers['access-control-request-headers'] = 'content-type'; }
    const r = await fetch(url, { method, headers });
    status.cors[name] = { status: r.status, allowOrigin: r.headers.get('access-control-allow-origin') };
  } catch (e) { status.cors[name] = { error: e.message }; }
}

writeJson(path.join(dataDir, 'status.json'), status);
console.log(JSON.stringify(status, null, 2));
