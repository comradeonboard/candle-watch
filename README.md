# Candle Watch

A multi-server Discord crypto price-alert bot. It posts staggered candlestick
chart updates for **BTC, SOL, ETH and BNB** to a channel in each server, with
configurable above/below price targets and 24h change alerts.

Runs 24/7 on the **Cloudflare Workers free tier** (no server, no credit card).

## Features

- Spot prices and candles from the Bybit v5 market API (no API key required).
- Candlestick charts rendered as PNG through QuickChart and attached to each post.
- Markers for the server's `above` and `below` price targets.
- Per-server schedule: each server stores its own interval (e.g. hourly or every
  45 minutes). Coins are staggered 3 minutes apart within a cycle.
- Owner-only configuration: only the configured Discord user can change settings.
- Multi-server support: one worker, config stored per guild in Workers KV.

## How it works

| Piece | Role |
| --- | --- |
| Cloudflare Worker (`src/index.js`) | HTTP interactions + cron scheduled handler |
| Cron `*/3 * * * *` | Fires every 3 minutes; the worker decides which coin (if any) is due per server |
| Workers KV (`CANDLEWATCH_KV`) | Per-guild config and alert state |
| Bybit `v5/market` | Tickers and klines |
| QuickChart | Renders the candlestick PNG |
| Discord API | Slash commands and multipart image posts |

Each guild config holds `enabled`, `channelId`, optional `intervalMinutes`
(defaults to 60), and a `watches` map per symbol.

## Setup

### 1. Create the Discord application

1. Create an app at <https://discord.com/developers/applications>.
2. Copy the **Application ID** and **Public Key**.
3. Create a bot and copy its **token** (keep it secret).

### 2. Configure the worker

Create a KV namespace and put its id in `wrangler.toml`:

```bash
npx wrangler kv namespace create CANDLEWATCH_KV
```

Then set the values in `wrangler.toml`:

```toml
[vars]
DISCORD_PUBLIC_KEY = "your_public_key"
APPLICATION_ID = "your_application_id"
ADMIN_USER_ID = "your_discord_user_id"
```

Store the secrets (never commit them):

```bash
npx wrangler secret put DISCORD_TOKEN
npx wrangler secret put ADMIN_KEY
```

### 3. Deploy

```bash
npm install
npm run deploy
```

### 4. Register slash commands

```bash
DISCORD_TOKEN=... APPLICATION_ID=... npm run register
```

### 5. Point Discord at the worker

In the Developer Portal, set **Interactions Endpoint URL** to:

```
https://<your-worker>.workers.dev/interactions
```

### 6. Invite the bot

Use the OAuth2 URL Generator with scopes `bot` and `applications.commands`, and
permissions **View Channels, Send Messages, Embed Links, Attach Files** (52224).
Make sure the bot role can view/send/attach in the target channel.

### 7. Configure the server

Run `/setup` in the server and pick the charts channel. Then adjust targets with
`/watch add`.

## Commands

All commands are restricted to the owner (`ADMIN_USER_ID`, comma-separated for
multiple owners).

- `/setup channel:<#channel>` — set the posting channel and enable alerts.
- `/watch add symbol:<BTC> [above] [below] [change]` — add/update a coin.
- `/watch remove symbol:<BTC>` — stop watching a coin.
- `/watch list` — show the current watchlist.
- `/alerts state:<on|off>` — toggle alerts for the server.

## Admin routes

Protected by the `ADMIN_KEY` secret (`?key=...`):

- `GET /run` — post a full BTC/SOL/ETH/BNB cycle now.
- `GET /seed` — seed default ±5% targets for every watched coin.
- `GET /test?channel=<id>&symbol=<SYM>&interval=<min>` — post one test update.

## Scheduling

The cron fires every 3 minutes. For a given server, the coin for the current
minute is chosen from the epoch minute modulo the server's interval:

| Slot | Coin |
| --- | --- |
| +0 min | BTC |
| +3 min | SOL |
| +6 min | ETH |
| +9 min | BNB |

So with `intervalMinutes: 45`, a server posts BTC at :30, SOL at :33, ETH at :36,
BNB at :39, then repeats at :15, :18, :21, :24. With the default 60, it repeats
hourly.

## Security

- `DISCORD_TOKEN` and `ADMIN_KEY` are Cloudflare secrets, never in this repo.
- `.env`, `.dev.vars`, `.wrangler/` and `node_modules/` are git-ignored.
- If a token is ever exposed, reset it in the Discord Developer Portal and update
  the secret with `npx wrangler secret put DISCORD_TOKEN`.
