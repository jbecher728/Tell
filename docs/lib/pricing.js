// Option-style pricing for "will the price be above K at time T" markets.
// Zero-drift lognormal model: P(S_T > K) = N(d2).

export function normCdf(x) {
  // Abramowitz-Stegun 7.1.26 via erf
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + sign * y);
}

/** Probability the price finishes above strike. sigma = annualized vol, years = time left. */
export function probAbove(spot, strike, sigma, years) {
  if (years <= 0) return spot > strike ? 1 : 0;
  const s = sigma * Math.sqrt(years);
  if (s <= 0) return spot > strike ? 1 : 0;
  const d2 = (Math.log(spot / strike) - 0.5 * s * s) / s;
  return normCdf(d2);
}

/** Volatility the market price implies (bisection). Returns null when no solution. */
export function impliedVol(spot, strike, years, priceAbove) {
  if (!(priceAbove > 0.01 && priceAbove < 0.99) || years <= 0) return null;
  // probAbove is monotone in sigma on each side of the strike only when spot != strike
  let lo = 0.01, hi = 5;
  const f = (v) => probAbove(spot, strike, v, years) - priceAbove;
  let flo = f(lo), fhi = f(hi);
  if (flo * fhi > 0) return null;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const fm = f(mid);
    if (flo * fm <= 0) { hi = mid; fhi = fm; } else { lo = mid; flo = fm; }
  }
  return (lo + hi) / 2;
}

/** Annualized realized vol from closing prices sampled every `hours` hours. */
export function realizedVol(closes, hours = 1) {
  const r = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > 0 && closes[i - 1] > 0) r.push(Math.log(closes[i] / closes[i - 1]));
  }
  if (r.length < 10) return null;
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v * (24 / hours) * 365);
}

/** Kalshi taker fee per contract: 0.07 * P * (1-P), rounded up to the cent per order. */
export function kalshiFee(price, contracts = 1) {
  return Math.ceil(0.07 * contracts * price * (1 - price) * 100 - 1e-9) / 100;
}
