# Tell

Tell reads the giveaways of top trading bots on Polymarket and Hyperliquid: what they trade, whether it was skill or luck, and whether their edge still works. It then paper trades the strategy that held up on Kalshi, US-friendly and free to run.

**App:** https://jbecher728.github.io/Tell/ (add it to your home screen)

## What's inside

| Tab | What it does |
|---|---|
| **X-Ray** | Paste a Polymarket username or wallet, or a Hyperliquid wallet. Shows the bot's pattern, skill-or-luck stats, last 30/60/90 days vs lifetime, how rule changes hit it, and how to trade it elsewhere. |
| **Strategy** | coinman2's option-pricing rules, paper trading Kalshi's Bitcoin and Ether price markets every 5 minutes. |
| **Guide** | The three kings (coinman2, gabagool22, 0x8dxd): their rules and why two stopped. |

## How it runs

- `docs/` is the web app, served by GitHub Pages. X-Rays run in your browser against public APIs.
- `.github/workflows/tick.yml` runs `engine/run.js` every 5 minutes: settles and places paper trades, and rebuilds the kings' X-Rays hourly. Results are saved to the `data` branch.
- No accounts, no API keys, no real money.

## Strategy rules (paper)

1. Fair chance of "above $X at the time" = lognormal model from Coinbase spot and 7-day realized volatility.
2. Buy the side priced below fair by at least 3¢ after Kalshi's fee.
3. Only sides priced 20–95¢.
4. Skip when the market's implied volatility and ours differ by more than 1.5×.
5. $10 per trade, hold to settlement, never sell. Starts with $1,000.

## Develop

```
node engine/test.js          # offline tests
node engine/run.js --data data   # one live tick (needs internet)
```

Educational only, not financial advice. Past results of any bot say nothing about future results.
