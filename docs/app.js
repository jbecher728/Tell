import { polymarketResolve, polymarketHistory, hyperliquidHistory, isAddress } from './lib/sources.js';
import { xrayPolymarket, xrayHyperliquid, KINGS, PATTERNS, PLAYBOOKS, PLAYBOOK_RULES } from './lib/xray.js';
import { probAbove, kalshiFee } from './lib/pricing.js';

const DATA = 'https://raw.githubusercontent.com/jbecher728/Tell/data';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v, d = 0) => (Number.isFinite(v) ? `${v < 0 ? '−' : ''}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d })}` : '—');
const pct = (v, d = 0) => (Number.isFinite(v) ? `${(v * 100).toFixed(d)}%` : '—');
const cents = (v) => (Number.isFinite(v) ? `${Math.round(v * 100)}¢` : '—');
const signCls = (v) => (v > 0 ? 'good-t' : v < 0 ? 'bad-t' : '');
const ago = (ts) => { const m = Math.round((Date.now() - ts) / 60e3); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

// ---------- tabs ----------
document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
function showTab(name) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
  if (name === 'strategy') loadStrategy();
  scrollTo(0, 0);
}

// ---------- X-Ray ----------
let source = 'polymarket';
const hints = {
  polymarket: 'Every Polymarket trade is public. Paste a username (like coinman2) or a wallet.',
  hyperliquid: 'Every Hyperliquid fill is public. Paste a 0x wallet address.',
};
document.querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => {
  source = b.dataset.src;
  document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
  $('#src-hint').textContent = hints[source];
  $('#kings-wrap').style.display = source === 'polymarket' ? '' : 'none';
  renderLeaders();
}));

$('#kings').innerHTML = KINGS.map((k) => `<button type="button" class="chip" data-king="${k.name}">${esc(k.name)}<small>${esc(k.status)}</small></button>`).join('');
$('#kings').addEventListener('click', (e) => {
  const b = e.target.closest('[data-king]');
  if (b) openKing(KINGS.find((k) => k.name === b.dataset.king));
});

// ---------- top bots ----------
let leaders = null;
const compact = (v) => (Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)}k` : Math.round(v));
async function loadLeaders() {
  try {
    const r = await fetch(`${DATA}/leaders.json`, { cache: 'no-cache' });
    if (r.ok) leaders = await r.json();
  } catch { /* offline */ }
  renderLeaders();
}
function renderLeaders() {
  const el = $('#leaders');
  const list = leaders?.[source] || [];
  if (!list.length) { el.innerHTML = leaders ? '' : '<div class="chip-h">Top bots this month: loading…</div>'; return; }
  const bots = list.filter((x) => x.bot).length;
  el.innerHTML = `<div class="chip-h">${bots === list.length ? 'Top 10 bots' : `Top ${list.length} (${bots} bots)`} this month · updated ${ago(leaders.builtAt)}</div>
    <div class="chips">${list.map((x, i) => `<button type="button" class="chip" data-wallet="${esc(x.wallet)}">${i + 1}. ${esc(x.name && !/^0x/.test(x.name) ? x.name : short(x.wallet))}<span class="up">${x.pnl >= 0 ? '+' : '−'}$${compact(Math.abs(x.pnl))}</span>${x.bot ? '<span class="tagb">BOT</span>' : ''}</button>`).join('')}</div>`;
}
$('#leaders').addEventListener('click', (e) => {
  const b = e.target.closest('[data-wallet]');
  if (!b) return;
  $('#xray-input').value = b.dataset.wallet;
  runXray(b.dataset.wallet);
});
loadLeaders();

$('#xray-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#xray-input').value.trim().replace(/^@/, '').toLowerCase();
  const king = source === 'polymarket' && KINGS.find((k) => k.name.toLowerCase() === q || k.wallet === q);
  if (king) openKing(king); else runXray($('#xray-input').value);
});

async function openKing(k) {
  $('#xray-input').value = k.name;
  const out = $('#xray-out');
  out.innerHTML = loading(`Loading ${k.name}…`);
  try {
    const res = await fetch(`${DATA}/kings/${k.name}.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error('not built yet');
    const j = await res.json();
    out.innerHTML = renderReport(j.report, { title: k.name, sub: `Updated ${ago(j.builtAt)}`, king: k });
  } catch {
    runXray(k.wallet, k);
  }
}

async function runXray(input, king) {
  const q = String(input || '').trim();
  if (!q) return;
  const out = $('#xray-out');
  let step = 'reach the data source';
  try {
    if (source === 'hyperliquid') {
      step = 'read Hyperliquid';
      if (!isAddress(q)) throw new Error('Hyperliquid needs a 0x wallet address.');
      out.innerHTML = loading('Reading Hyperliquid fills…');
      const h = await hyperliquidHistory(q, { onProgress: (n) => setLoading(`Read ${n.toLocaleString()} fills…`) });
      if (!h.fills.length) throw new Error('No trades found for that wallet.');
      out.innerHTML = renderReport(xrayHyperliquid(h), { title: short(q), sub: 'Hyperliquid · live' });
    } else {
      step = 'look up that username on Polymarket';
      out.innerHTML = loading('Finding wallet…');
      const { wallet, name } = await polymarketResolve(q);
      step = 'read Polymarket trades';
      setLoading('Reading public trades…');
      const h = await polymarketHistory(wallet, { max: 5000, onProgress: (n) => setLoading(`Read ${n.toLocaleString()} actions…`) });
      if (!h.activity.length) throw new Error('No trades found for that wallet.');
      out.innerHTML = renderReport(xrayPolymarket(h), { title: name || short(wallet), sub: 'Polymarket · live', king });
    }
  } catch (e) {
    const cors = /Failed to fetch|NetworkError|Load failed/i.test(e.message);
    out.innerHTML = `<div class="card"><b>Couldn't X-Ray that.</b><p class="muted">${esc(cors ? `Couldn't ${step}: the source blocked this browser. The three preset bots still work; live lookups for other wallets are being moved to the server.` : e.message)}</p></div>`;
  }
}

const short = (w) => `${w.slice(0, 6)}…${w.slice(-4)}`;
const loading = (msg) => `<div class="card loading"><div class="spin"></div><span id="load-msg">${esc(msg)}</span></div>`;
const setLoading = (msg) => { const el = $('#load-msg'); if (el) el.textContent = msg; };

function spark(daily) {
  if (!daily?.length) return '';
  let c = 0; const pts = daily.map((d) => (c += d.pnl));
  const min = Math.min(0, ...pts), max = Math.max(0, ...pts), span = max - min || 1;
  const W = 300, H = 90;
  const xy = pts.map((v, i) => `${(i / Math.max(1, pts.length - 1)) * W},${H - ((v - min) / span) * (H - 8) - 4}`);
  const zero = H - ((0 - min) / span) * (H - 8) - 4;
  const col = pts[pts.length - 1] >= 0 ? 'var(--good)' : 'var(--bad)';
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" x2="${W}" y1="${zero}" y2="${zero}" stroke="var(--line)" stroke-dasharray="3 3"/><polyline fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke" points="${xy.join(' ')}"/></svg>`;
}

const bars = (items) => `<div class="bars">${items.map((i) => `<div class="bar"><span>${esc(i.label)}</span><span class="pct">${pct(i.share)}</span><div class="track"><div class="fill" style="width:${Math.max(2, i.share * 100)}%"></div></div></div>`).join('')}</div>`;
const stat = (k, v, cls = '') => `<div class="stat"><div class="k">${k}</div><div class="v ${cls}">${v}</div></div>`;

function renderReport(r, { title, sub, king }) {
  const P = r.patternInfo || PATTERNS[r.pattern];
  const s = r.skill, w = r.working;
  const pm = r.source === 'polymarket';
  const profitLabel = pm ? 'Approx. profit' : 'Net profit';
  const what = pm ? `
      ${bars(r.mix)}
      <div class="stats">
        ${stat('Bought both sides', pct(r.bothShare))}
        ${stat('Median pair cost', Number.isFinite(r.medianPairCost) ? `$${r.medianPairCost.toFixed(3)}` : '—')}
        ${stat('Sells before the end', pct(r.sellShare))}
        ${stat('Buys priced 20–95¢', pct(r.priceBuckets.mid))}
      </div>` : `
      ${bars(r.mix)}
      <div class="stats">
        ${stat('Aggressive (taker) fills', pct(r.takerShare))}
        ${stat('Opens long vs short', `${pct(r.longShare)} long`)}
        ${stat('Fees paid', money(r.fees))}
        ${stat('Funding earned', money(r.funding), signCls(r.funding))}
        ${r.accountValue ? stat('Account value now', money(r.accountValue)) : ''}
      </div>`;

  const rules = r.rules?.filter((x) => x.beforeDays && x.afterDays).map((x) => `<tr><td class="t">${esc(x.label)}<br><span class="muted small">${x.date}</span></td><td class="${signCls(x.before)}">${money(x.before)}</td><td class="${signCls(x.after)}">${money(x.after)}</td></tr>`).join('');

  return `
  <div class="card">
    <div class="king-h"><h2>${esc(title)}</h2>${king ? `<span class="pill ${king.status.startsWith('Still') ? 'good' : 'bad'}">${esc(king.status)}</span>` : ''}</div>
    <p class="muted small">${esc(sub)} · ${r.sample.trades.toLocaleString()} trades over ${Math.round(r.sample.spanDays)} days (${Math.round(r.sample.perDay).toLocaleString()}/day)</p>
    <h3>What it does</h3>
    <p><b>${esc(P.name)}.</b> ${esc(P.what)}</p>
    ${what}
  </div>

  <div class="card">
    <h3 style="margin-top:0">Skill or luck</h3>
    <div class="verdict"><span class="big ${s.tone}-t">${esc(s.verdict)}</span></div>
    ${s.days >= 5 ? `
    ${spark(r.daily)}
    <div class="stats">
      ${stat(profitLabel, money(s.total), signCls(s.total))}
      ${stat('Green days', `${pct(s.greenPct)} of ${s.days}`)}
      ${stat('Longest win streak', `${s.longestStreak} days`)}
      ${stat('Odds by coin flip', s.streakOdds < 0.001 ? '<0.1%' : pct(s.streakOdds, 1))}
      ${stat('Worst day', money(s.worstDay), 'bad-t')}
      ${stat('Best day', money(s.bestDay), 'good-t')}
      ${stat('Consistency (t-stat)', s.tStat.toFixed(1))}
      ${stat('Deepest drop', money(s.maxDrawdown), 'bad-t')}
    </div>
    <p class="muted small">A t-stat above 3 means steady profits that luck rarely produces. Below 2, luck can't be ruled out.</p>` : ''}
  </div>

  <div class="card">
    <h3 style="margin-top:0">Still working?</h3>
    <div class="verdict"><span class="big ${w.tone}-t">${esc(w.verdict)}</span></div>
    ${w.windows?.length ? `<table><tr><th>Window</th><th>Active days</th><th>Profit</th></tr>
      ${w.windows.map((x) => `<tr><td>Last ${x.days}d</td><td>${x.activeDays}</td><td class="${signCls(x.total)}">${money(x.total)}</td></tr>`).join('')}
      <tr><td>Lifetime avg</td><td>—</td><td class="${signCls(w.lifetimePerDay)}">${money(w.lifetimePerDay)}/day</td></tr></table>` : ''}
    ${rules ? `<h3>Rule changes (avg per day, 30 days before → after)</h3><table><tr><th>Change</th><th>Before</th><th>After</th></tr>${rules}</table>` : ''}
  </div>

  <div class="card">
    <h3 style="margin-top:0">Trade it elsewhere <span class="pill ${P.convertible === 'good' ? 'good' : P.convertible === 'no' ? 'bad' : 'warn'}">${{ good: 'Converts well', fair: 'Partly converts', poor: 'Converts badly', no: "Doesn't convert" }[P.convertible]}</span></h3>
    <dl class="convert">
      <dt>On Kalshi</dt><dd>${esc(P.kalshi)}</dd>
      <dt>With a broker</dt><dd>${esc(P.other)}</dd>
      <dt>Lost in translation</dt><dd>${esc(P.lost)}</dd>
    </dl>
    ${r.pattern === 'option' ? `<p><button class="ghost" onclick="document.querySelector('[data-tab=strategy]').click()">See it on paper →</button></p>` : ''}
  </div>

  <div class="card pb">
    <h3 style="margin-top:0">Use it yourself</h3>
    ${playbookHtml(r.pattern)}
  </div>
  <p class="disclaimer">Past results say nothing about what anyone makes next. Educational only.</p>`;
}

// ---------- playbooks + calculator ----------
function playbookHtml(pattern) {
  const pb = PLAYBOOKS[pattern];
  if (!pb) return '';
  return `<p><b>${esc(pb.verdict)}</b></p>
    <div class="lbl">Where</div><p>${esc(pb.where)}</p>
    <div class="lbl">Steps</div><ol>${pb.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    ${pb.tools.length ? `<div class="lbl">You'll need</div><ul>${pb.tools.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <div class="lbl">Watch out for</div><ul>${pb.risks.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    <div class="lbl">Ground rules</div><ul>${PLAYBOOK_RULES.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
}
$('#playbooks').innerHTML = Object.entries(PLAYBOOKS).map(([k, pb]) => `<details class="pb"><summary>${esc(PATTERNS[k].name)}</summary>${playbookHtml(k)}</details>`).join('');

const numIn = (id) => Number(String($(id).value).replace(/[,$%¢\s]/g, ''));
function calc() {
  const spot = numIn('#c-spot'), strike = numIn('#c-strike'), hours = numIn('#c-hours'), vol = numIn('#c-vol') / 100, ask = numIn('#c-ask') / 100;
  const out = $('#c-out');
  if (!(spot > 0 && strike > 0 && hours > 0 && vol > 0)) { out.innerHTML = 'Fill in the boxes.'; return; }
  const fair = probAbove(spot, strike, vol, hours / 8760);
  let html = `Fair YES price: <b>${cents(fair)}</b> · fair NO: <b>${cents(1 - fair)}</b>`;
  if (ask > 0 && ask < 1) {
    const yesEdge = fair - ask - kalshiFee(ask, 1);
    const noAsk = 1 - ask + 0.01; // rough: NO ask ≈ 1 − YES bid
    const verdict = ask < 0.2 || ask > 0.95 ? 'Outside the 20–95¢ rule: skip.'
      : yesEdge >= 0.03 ? `Buy YES: about ${cents(yesEdge)} of edge after the fee.`
      : (1 - fair) - noAsk - kalshiFee(noAsk, 1) >= 0.03 ? 'YES looks expensive. Check the NO ask: NO may be the cheap side.'
      : 'No edge: skip.';
    html += `<br>${verdict}`;
  }
  out.innerHTML = html;
}
['#c-spot', '#c-strike', '#c-hours', '#c-vol', '#c-ask'].forEach((id) => $(id).addEventListener('input', calc));

// ---------- Strategy ----------
let strategyLoaded = 0;
async function loadStrategy() {
  if (Date.now() - strategyLoaded < 60e3) return;
  const out = $('#strategy-out');
  try {
    const res = await fetch(`${DATA}/paper.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error('waiting');
    const s = await res.json();
    strategyLoaded = Date.now();
    out.innerHTML = renderStrategy(s);
  } catch {
    out.innerHTML = `<div class="card"><b>Not running yet.</b><p class="muted">The paper strategy starts after the first scheduled run on GitHub. Check back in a few minutes.</p></div>`;
  }
}

function renderStrategy(s) {
  const openCost = s.open.reduce((a, p) => a + p.cost, 0);
  const eq = s.cash + openCost;
  const start = 1000;
  const closed = s.closed || [];
  const wins = closed.filter((c) => c.won).length;
  const realized = closed.reduce((a, c) => a + c.pnl, 0);
  const daily = []; const byDay = new Map();
  for (const c of closed) { const d = new Date(c.settledAt).toISOString().slice(0, 10); byDay.set(d, (byDay.get(d) || 0) + c.pnl); }
  [...byDay.entries()].sort().forEach(([day, pnl]) => daily.push({ day, pnl }));
  const mkt = (s.market || []).map((m) => `${m.asset} ${money(m.spot)} · vol ${pct(m.vol)}`).join(' &nbsp;·&nbsp; ');
  return `
  <div class="card">
    <div class="king-h"><h2>coinman2 rules on Kalshi</h2><span class="pill warn">Paper</span></div>
    <p class="muted small">Last run ${s.lastRun ? ago(Date.parse(s.lastRun)) : '—'} · ${mkt}</p>
    ${spark(daily)}
    <div class="stats">
      ${stat('Account (paper)', money(eq, 2), signCls(eq - start))}
      ${stat('Realized profit', money(realized, 2), signCls(realized))}
      ${stat('Settled trades', `${closed.length}`)}
      ${stat('Win rate', closed.length ? pct(wins / closed.length) : '—')}
      ${stat('Open positions', `${s.open.length}`)}
      ${stat('Money in open bets', money(openCost, 2))}
    </div>
    <p class="muted small">Started with $1,000 on ${new Date(s.startedAt).toLocaleDateString()}. $10 per trade, sides priced 20–95¢, at least 3¢ of edge after Kalshi fees, held to the end.</p>
  </div>

  <div class="card">
    <h3 style="margin-top:0">Best edges right now</h3>
    ${s.signals?.length ? `<table><tr><th>Market</th><th>Buy</th><th>Fair</th><th>Edge</th></tr>
      ${s.signals.map((x) => `<tr><td class="t">${esc(x.asset)} ${esc(niceTitle(x))}<br><span class="muted small">${Math.round(x.hoursLeft)}h left${x.skip ? ` · ${esc(x.skip)}` : ''}</span></td><td>${x.side.toUpperCase()} ${cents(x.price)}</td><td>${cents(x.side === 'yes' ? x.p : 1 - x.p)}</td><td class="${signCls(x.edge)}">${cents(x.edge)}</td></tr>`).join('')}</table>`
      : '<p class="muted">Nothing priced wrong enough right now.</p>'}
  </div>

  <div class="card">
    <h3 style="margin-top:0">Open bets</h3>
    ${s.open.length ? `<table><tr><th>Market</th><th>Side</th><th>Paid</th><th>Closes</th></tr>
      ${s.open.slice().reverse().map((p) => `<tr><td class="t">${esc(p.asset || '')} ${esc(niceTitle(p))}</td><td>${p.side.toUpperCase()} ${cents(p.price)}</td><td>${money(p.cost, 2)}</td><td>${new Date(p.closeTs).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric' })}</td></tr>`).join('')}</table>`
      : '<p class="muted">None.</p>'}
  </div>

  <div class="card">
    <h3 style="margin-top:0">Settled</h3>
    ${closed.length ? `<table><tr><th>Market</th><th>Side</th><th>Result</th><th>P&L</th></tr>
      ${closed.slice(-30).reverse().map((c) => `<tr><td class="t">${esc(c.asset || '')} ${esc(niceTitle(c))}</td><td>${c.side.toUpperCase()} ${cents(c.price)}</td><td>${c.won ? 'Won' : 'Lost'}</td><td class="${signCls(c.pnl)}">${money(c.pnl, 2)}</td></tr>`).join('')}</table>`
      : '<p class="muted">No bets have settled yet.</p>'}
  </div>
  ${s.errors?.length ? `<div class="card"><h3 style="margin-top:0">Recent errors</h3>${s.errors.slice(-5).map((e) => `<p class="muted small">${esc(e.msg)}</p>`).join('')}</div>` : ''}
  <p class="disclaimer">Paper trading only. No real money is used.</p>`;
}

function niceTitle(x) {
  if (x.strike) return `${x.yesIsAbove ? 'above' : 'below'} ${money(x.strike)}`;
  return x.title || x.ticker;
}

// ---------- installable ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
const deep = new URLSearchParams(location.search).get('x');
if (deep) runXray(deep);
