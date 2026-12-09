// Top performing bots this month on Polymarket and Hyperliquid.
// Leaderboards rank traders, not bots, so each top wallet gets a pace check:
// a wallet that averages 100+ trades a day is tagged as a bot.

const BOT_PACE = 100; // trades per day
const pick = (o, ...keys) => { for (const k of keys) if (o?.[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; };

async function getJson(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}${new URL(url).pathname}`);
  return r.json();
}

function pace(timestampsMs) {
  const ts = timestampsMs.filter(Number.isFinite);
  if (ts.length < 2) return 0;
  const days = Math.max((Math.max(...ts) - Math.min(...ts)) / 864e5, 1 / 24);
  return ts.length / days;
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]).catch((e) => ({ error: e.message })); } }));
  return out;
}

function finish(rows) {
  const bots = rows.filter((r) => r.bot).sort((a, b) => b.pnl - a.pnl);
  const humans = rows.filter((r) => !r.bot && !r.error).sort((a, b) => b.pnl - a.pnl);
  return [...bots, ...humans].slice(0, 10);
}

export async function polymarketLeaders() {
  let rows = [];
  for (const category of ['crypto', 'overall']) {
    try {
      const j = await getJson(`https://data-api.polymarket.com/v2/leaderboard?time_period=month&category=${category}&sort_by=PNL&limit=40`);
      rows = (Array.isArray(j) ? j : j.data || []).map((r) => ({
        wallet: String(pick(r, 'proxy_wallet', 'proxyWallet', 'user', 'user_id', 'wallet', 'address') || '').toLowerCase(),
        name: pick(r, 'user_name', 'userName', 'name', 'pseudonym') || null,
        pnl: Number(pick(r, 'pnl', 'amount', 'profit')) || 0,
        volume: Number(pick(r, 'vol', 'volume')) || null,
        category,
      })).filter((r) => /^0x[0-9a-f]{40}$/.test(r.wallet));
      if (rows.length) break;
    } catch (e) { if (category === 'overall') throw e; }
  }
  const checked = await pool(rows.slice(0, 30), 5, async (r) => {
    const j = await getJson(`https://data-api.polymarket.com/v2/activity?user=${r.wallet}&limit=1000&type=TRADE`);
    const list = Array.isArray(j) ? j : j.data || [];
    const p = pace(list.map((a) => Number(pick(a, 'timestamp')) * 1000));
    return { ...r, pace: Math.round(p), bot: p >= BOT_PACE };
  });
  return finish(checked.filter((r) => r && r.wallet));
}

export async function hyperliquidLeaders() {
  const j = await getJson('https://stats-data.hyperliquid.xyz/Mainnet/leaderboard');
  const rows = (j.leaderboardRows || []).map((r) => {
    const w = Object.fromEntries(r.windowPerformances || []);
    return {
      wallet: String(r.ethAddress || '').toLowerCase(), name: r.displayName || null,
      pnl: Number(w.month?.pnl) || 0, roi: Number(w.month?.roi) || 0, volume: Number(w.month?.vlm) || 0,
      accountValue: Number(r.accountValue) || 0,
    };
  }).filter((r) => r.wallet && r.accountValue > 0).sort((a, b) => b.pnl - a.pnl).slice(0, 40);
  const since = Date.now() - 7 * 864e5;
  const checked = await pool(rows, 5, async (r) => {
    const fills = await getJson('https://api.hyperliquid.xyz/info', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'userFillsByTime', user: r.wallet, startTime: since }),
    });
    const ts = (Array.isArray(fills) ? fills : []).map((f) => f.time);
    // a full page (2000) inside 7 days is already bot pace
    const p = ts.length >= 2000 ? pace(ts) : ts.length / 7;
    return { ...r, pace: Math.round(p), bot: p >= BOT_PACE };
  });
  return finish(checked.filter((r) => r && r.wallet));
}
