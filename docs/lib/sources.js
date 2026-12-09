// Public data adapters. Work in the browser and in Node 18+ (global fetch).
// Every field read is tolerant of both camelCase and snake_case, because
// Polymarket's data API has changed shape over time.

const PM_DATA = 'https://data-api.polymarket.com';
const PM_GAMMA = 'https://gamma-api.polymarket.com';
const HL = 'https://api.hyperliquid.xyz/info';
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const COINBASE = 'https://api.exchange.coinbase.com';

const pick = (o, ...keys) => { for (const k of keys) if (o?.[k] !== undefined && o[k] !== null) return o[k]; };
const num = (v) => (v === undefined || v === null || v === '' ? NaN : Number(v));

async function getJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { accept: 'application/json', ...(opts.headers || {}) } });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.json();
}
const asList = (j) => (Array.isArray(j) ? j : j?.data || j?.markets || j?.results || []);

// ---------- Polymarket ----------

export function isAddress(s) { return /^0x[0-9a-fA-F]{40}$/.test(String(s).trim()); }

/** Username (or @username) -> proxy wallet. */
export async function polymarketResolve(input) {
  const q = String(input).trim().replace(/^@/, '');
  if (isAddress(q)) return { wallet: q.toLowerCase(), name: null };
  const j = await getJson(`${PM_GAMMA}/public-search?q=${encodeURIComponent(q)}&search_profiles=true&limit_per_type=10`);
  const profiles = j?.profiles || [];
  const exact = profiles.find((p) => String(pick(p, 'name', 'pseudonym') || '').toLowerCase() === q.toLowerCase()) || profiles[0];
  const wallet = pick(exact || {}, 'proxyWallet', 'proxy_wallet');
  if (!wallet) throw new Error(`No Polymarket profile found for "${q}"`);
  return { wallet: wallet.toLowerCase(), name: pick(exact, 'name', 'pseudonym') || q };
}

function normPmTrade(t) {
  return {
    side: String(pick(t, 'side') || '').toUpperCase(),
    market: pick(t, 'conditionId', 'condition_id') || '',
    title: pick(t, 'title') || '',
    outcome: pick(t, 'outcome') || '',
    outcomeIndex: num(pick(t, 'outcomeIndex', 'outcome_index')),
    size: num(pick(t, 'size')),
    price: num(pick(t, 'price')),
    ts: num(pick(t, 'timestamp')) * 1000,
  };
}

function normPmActivity(a) {
  return {
    type: String(pick(a, 'type') || '').toUpperCase(),
    side: String(pick(a, 'side') || '').toUpperCase(),
    market: pick(a, 'conditionId', 'condition_id') || '',
    title: pick(a, 'title') || '',
    outcome: pick(a, 'outcome') || '',
    size: num(pick(a, 'size')),
    price: num(pick(a, 'price')),
    usdc: num(pick(a, 'usdcSize', 'usdc_size')),
    ts: num(pick(a, 'timestamp')) * 1000,
  };
}

async function pmPaged(path, wallet, max, norm, onProgress) {
  const out = [];
  const limit = 500;
  for (let offset = 0; out.length < max; offset += limit) {
    let page;
    try {
      page = asList(await getJson(`${PM_DATA}${path}?user=${wallet}&limit=${limit}&offset=${offset}`));
    } catch (e) {
      if (out.length) break; // offset ceiling reached: keep what we have
      throw e;
    }
    out.push(...page.map(norm));
    onProgress?.(out.length);
    if (page.length < limit) break;
  }
  return out;
}

/** Most recent trades + activity (buys, sells, redeems, merges...) for a wallet. */
export async function polymarketHistory(wallet, { max = 5000, onProgress } = {}) {
  const activity = await pmPaged('/activity', wallet, max, normPmActivity, onProgress);
  let trades = activity.filter((a) => a.type === 'TRADE').map((a) => ({ ...a }));
  if (!trades.length) trades = await pmPaged('/trades', wallet, max, normPmTrade, onProgress);
  return { trades, activity };
}

// ---------- Hyperliquid ----------

async function hl(body) {
  return getJson(HL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

/** Up to ~10k most recent fills plus funding payments. */
export async function hyperliquidHistory(wallet, { maxPages = 5, onProgress } = {}) {
  const user = wallet.toLowerCase();
  let fills = [];
  let end = Date.now();
  for (let i = 0; i < maxPages; i++) {
    const page = await hl({ type: 'userFillsByTime', user, startTime: 0, endTime: end, aggregateByTime: false });
    if (!Array.isArray(page) || !page.length) break;
    fills.push(...page);
    onProgress?.(fills.length);
    const oldest = Math.min(...page.map((f) => f.time));
    if (page.length < 2000 || oldest >= end) break;
    end = oldest - 1;
  }
  // de-duplicate by trade id
  const seen = new Set();
  fills = fills.filter((f) => { const k = `${f.tid}-${f.oid}-${f.time}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((f) => ({
      coin: f.coin, side: f.side === 'B' ? 'BUY' : 'SELL', dir: f.dir || '', price: num(f.px), size: num(f.sz),
      closedPnl: num(f.closedPnl) || 0, fee: num(f.fee) || 0, taker: !!f.crossed, ts: f.time,
    }));
  let funding = [];
  try {
    const since = fills.length ? Math.min(...fills.map((f) => f.ts)) : Date.now() - 90 * 864e5;
    const fj = await hl({ type: 'userFunding', user, startTime: since });
    funding = (Array.isArray(fj) ? fj : []).map((x) => ({ ts: x.time, usdc: num(x.delta?.usdc) || 0, coin: x.delta?.coin }));
  } catch { /* funding is optional */ }
  let state = null;
  try { state = await hl({ type: 'clearinghouseState', user }); } catch { /* optional */ }
  return { fills, funding, state };
}

// ---------- Kalshi (read-only market data) ----------

export function kalshiPrice(m, side) {
  // returns dollars; supports new *_dollars strings and legacy cent integers
  const d = num(m[`${side}_dollars`]);
  if (!Number.isNaN(d)) return d;
  const c = num(m[side]);
  return Number.isNaN(c) ? NaN : c / 100;
}

export async function kalshiMarkets(series, status = 'open') {
  const out = [];
  let cursor = '';
  for (let i = 0; i < 10; i++) {
    const j = await getJson(`${KALSHI}/markets?series_ticker=${series}&status=${status}&limit=1000${cursor ? `&cursor=${cursor}` : ''}`);
    out.push(...(j.markets || []));
    cursor = j.cursor;
    if (!cursor) break;
  }
  return out;
}

export async function kalshiMarket(ticker) {
  const j = await getJson(`${KALSHI}/markets/${ticker}`);
  return j.market || j;
}

// ---------- Coinbase (US-friendly spot price) ----------

export async function coinbaseSpot(product) {
  const j = await getJson(`${COINBASE}/products/${product}/ticker`);
  return num(j.price);
}

/** Hourly closes, oldest first. */
export async function coinbaseHourlyCloses(product, hours = 168) {
  const j = await getJson(`${COINBASE}/products/${product}/candles?granularity=3600`);
  return (Array.isArray(j) ? j : []).slice(0, hours).reverse().map((c) => num(c[4]));
}
