import { getConfig, putConfig } from "./store.js";

const BYBIT = "https://api.bybit.com/v5/market";
const DISCORD = "https://discord.com/api/v10";
const UA = { "user-agent": "candle-watch/1.0" };

export const DEFAULT_SYMBOLS = ["BTCUSDT", "SOLUSDT", "ETHUSDT", "BNBUSDT"];

// Within a cycle, coins are staggered 3 minutes apart:
//   BTC at +0, SOL at +3, ETH at +6, BNB at +9 (minutes since the epoch).
// The cron runs every 3 minutes, so these offsets are always hit exactly.
// Each guild stores its own `intervalMinutes` (60 = hourly, 45 = every 45 min).
const SLOT_OFFSETS = {
  0: "BTCUSDT",
  3: "SOLUSDT",
  6: "ETHUSDT",
  9: "BNBUSDT",
};
const DEFAULT_INTERVAL_MINUTES = 60;

function coinForMinute(config, epochMinute) {
  const interval = Number(config.intervalMinutes) || DEFAULT_INTERVAL_MINUTES;
  const slot = ((epochMinute % interval) + interval) % interval;
  return SLOT_OFFSETS[slot] || null;
}

function fmt(number, max = 6) {
  const value = Number(number);
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", { maximumFractionDigits: max });
}

function fmtCompact(number) {
  const value = Number(number);
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (Math.abs(value) >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (Math.abs(value) >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.toFixed(2)}`;
}

function displaySymbol(symbol) {
  return symbol.replace(/USDT$/, "");
}

function roundPrice(value) {
  if (value >= 1000) return Math.round(value / 100) * 100;
  if (value >= 10) return Math.round(value);
  return Math.round(value * 100) / 100;
}

async function listGuildIds(env) {
  const guildIds = [];
  let cursor;
  do {
    const page = await env.CANDLEWATCH_KV.list({ prefix: "cfg:", cursor });
    for (const key of page.keys) guildIds.push(key.name.slice(4));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return guildIds;
}

async function fetchTicker(symbol) {
  const response = await fetch(
    `${BYBIT}/tickers?category=spot&symbol=${encodeURIComponent(symbol)}`,
    { headers: UA },
  );
  if (!response.ok) {
    console.error(
      "ticker fetch failed",
      symbol,
      response.status,
      await response.text(),
    );
    return null;
  }

  const data = await response.json();
  if (data.retCode !== 0) {
    console.error("ticker api error", symbol, data.retMsg);
    return null;
  }

  const ticker = data.result?.list?.[0];
  if (!ticker) return null;

  return {
    symbol,
    lastPrice: ticker.lastPrice,
    priceChangePercent: String(Number(ticker.price24hPcnt) * 100),
    highPrice: ticker.highPrice24h,
    lowPrice: ticker.lowPrice24h,
    quoteVolume: ticker.turnover24h,
  };
}

async function buildChart(symbol, watch) {
  const response = await fetch(
    `${BYBIT}/kline?category=spot&symbol=${encodeURIComponent(symbol)}&interval=60&limit=48`,
    { headers: UA },
  );
  if (!response.ok) return null;

  const data = await response.json();
  if (data.retCode !== 0) return null;

  const klines = (data.result?.list || []).slice().reverse();
  if (!klines.length) return null;

  const candles = klines.map((kline) => ({
    x: Number(kline[0]),
    o: Number(kline[1]),
    h: Number(kline[2]),
    l: Number(kline[3]),
    c: Number(kline[4]),
  }));

  const firstX = candles[0].x;
  const lastX = candles[candles.length - 1].x;

  const green = "#0ecb81";
  const red = "#f6465d";

  const datasets = [
    {
      label: symbol,
      data: candles,
      color: { up: green, down: red, unchanged: "#9aa4b2" },
      borderColor: { up: green, down: red, unchanged: "#9aa4b2" },
    },
  ];

  const line = (value, color) => ({
    type: "line",
    data: [
      { x: firstX, y: value },
      { x: lastX, y: value },
    ],
    borderColor: color,
    borderDash: [6, 4],
    borderWidth: 1.5,
    pointRadius: 0,
    fill: false,
  });

  if (watch.above != null) datasets.push(line(watch.above, green));
  if (watch.below != null) datasets.push(line(watch.below, red));

  const chart = {
    type: "candlestick",
    data: { datasets },
    options: {
      plugins: { legend: { display: false } },
      legend: { display: false },
      scales: {
        x: { type: "time", display: false },
        y: {
          ticks: { color: "#9aa4b2", maxTicksLimit: 6 },
          grid: { color: "rgba(255,255,255,0.06)" },
        },
      },
    },
  };

  const rendered = await fetch("https://quickchart.io/chart", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chart,
      width: 760,
      height: 320,
      backgroundColor: "#161b22",
      format: "png",
      version: "3",
    }),
  });

  if (!rendered.ok) {
    console.error("chart render failed", rendered.status, await rendered.text());
    return null;
  }

  return new Uint8Array(await rendered.arrayBuffer());
}

function buildEmbed(symbol, price, changePercent, ticker, watch, intervalMinutes = 60) {
  const aboveHit = watch.above != null && price >= watch.above;
  const belowHit = watch.below != null && price <= watch.below;
  const color = belowHit ? 0xf6465d : aboveHit ? 0x0ecb81 : 0xf0b90b;

  const targets = [];
  if (watch.above != null) {
    targets.push(`${aboveHit ? "🟢 above" : "⚪ above"} $${fmt(watch.above)}`);
  }
  if (watch.below != null) {
    targets.push(`${belowHit ? "🔴 below" : "⚪ below"} $${fmt(watch.below)}`);
  }
  if (watch.change != null) {
    targets.push(
      `${Math.abs(changePercent) >= watch.change ? "✅" : "•"} 24h ±${watch.change}%`,
    );
  }

  const fields = [
    { name: "24h high", value: `$${fmt(ticker.highPrice)}`, inline: true },
    { name: "24h low", value: `$${fmt(ticker.lowPrice)}`, inline: true },
    { name: "24h volume", value: fmtCompact(ticker.quoteVolume), inline: true },
  ];

  if (targets.length) {
    fields.push({ name: "Targets", value: targets.join("\n"), inline: false });
  }

  return {
    title: `${displaySymbol(symbol)} update`,
    description: `**${displaySymbol(symbol)}** is now **$${fmt(price)}** (24h **${
      changePercent >= 0 ? "+" : ""
    }${changePercent.toFixed(2)}%**).`,
    color,
    fields,
    footer: {
      text: `${
        Number(intervalMinutes) === 60
          ? "Updates hourly"
          : `Updates every ${intervalMinutes} min`
      } • Not financial advice`,
    },
    timestamp: new Date().toISOString(),
  };
}

async function postEmbed(env, channelId, embed, symbol, watch) {
  const png = await buildChart(symbol, watch);
  const headers = { Authorization: `Bot ${env.DISCORD_TOKEN}` };
  let body;

  if (png) {
    embed.image = { url: "attachment://chart.png" };
    const form = new FormData();
    form.append(
      "payload_json",
      JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
    );
    form.append("files[0]", new Blob([png], { type: "image/png" }), "chart.png");
    body = form;
  } else {
    body = JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } });
    headers["content-type"] = "application/json";
  }

  const response = await fetch(`${DISCORD}/channels/${channelId}/messages`, {
    method: "POST",
    headers,
    body,
  });

  if (!response.ok) {
    const text = await response.text();
    console.error("discord send failed", response.status, text);
    return { ok: false, status: response.status, body: text.slice(0, 200) };
  }

  return { ok: true, status: response.status };
}

async function postSymbol(env, symbol) {
  if (!env.DISCORD_TOKEN) return { ok: false, error: "DISCORD_TOKEN missing" };

  const ticker = await fetchTicker(symbol);
  if (!ticker) return { ok: false, symbol, error: "ticker fetch failed" };

  const price = Number(ticker.lastPrice);
  const changePercent = Number(ticker.priceChangePercent);

  const guildIds = await listGuildIds(env);
  const result = {
    symbol,
    price,
    guilds: guildIds.length,
    sent: 0,
    skipped: 0,
    errors: 0,
  };

  for (const guildId of guildIds) {
    try {
      const config = await getConfig(env, guildId);
      const watch = (config.watches || {})[symbol];
      if (!config.enabled || !config.channelId || !watch) {
        result.skipped++;
        continue;
      }

      const embed = buildEmbed(
        symbol,
        price,
        changePercent,
        ticker,
        watch,
        config.intervalMinutes || 60,
      );
      const sent = await postEmbed(env, config.channelId, embed, symbol, watch);
      if (sent.ok) result.sent++;
      else result.errors++;
    } catch (err) {
      console.error("guild post failed", guildId, symbol, err);
      result.errors++;
    }
  }

  return { ok: true, ...result };
}

// Runs from the cron trigger. Each guild uses its own interval, so at a given
// minute different servers may post different coins (or nothing).
export async function runScheduled(env, scheduledTime) {
  if (!env.DISCORD_TOKEN) return { ok: false, error: "DISCORD_TOKEN missing" };

  const epochMinutes = Math.floor(Number(scheduledTime) / 60000);
  const guildIds = await listGuildIds(env);

  const jobs = [];
  for (const guildId of guildIds) {
    try {
      const config = await getConfig(env, guildId);
      if (!config.enabled || !config.channelId) continue;

      const symbol = coinForMinute(config, epochMinutes);
      if (!symbol) continue;

      const watch = (config.watches || {})[symbol];
      if (!watch) continue;

      jobs.push({ config, symbol, watch });
    } catch (err) {
      console.error("schedule lookup failed", guildId, err);
    }
  }

  if (!jobs.length) return { ok: true, skipped: true, epochMinutes };

  const tickers = {};
  for (const symbol of new Set(jobs.map((job) => job.symbol))) {
    const ticker = await fetchTicker(symbol);
    if (ticker) tickers[symbol] = ticker;
  }

  const result = {
    ok: true,
    epochMinutes,
    jobs: jobs.length,
    sent: 0,
    errors: 0,
  };

  for (const job of jobs) {
    const ticker = tickers[job.symbol];
    if (!ticker) {
      result.errors++;
      continue;
    }

    const price = Number(ticker.lastPrice);
    const changePercent = Number(ticker.priceChangePercent);
    const embed = buildEmbed(
      job.symbol,
      price,
      changePercent,
      ticker,
      job.watch,
      job.config.intervalMinutes || 60,
    );
    const sent = await postEmbed(
      env,
      job.config.channelId,
      embed,
      job.symbol,
      job.watch,
    );
    if (sent.ok) result.sent++;
    else result.errors++;
  }

  return result;
}

// Manual admin trigger: post the full BTC -> SOL -> ETH -> BNB cycle now.
export async function runAll(env) {
  const results = [];
  for (const symbol of DEFAULT_SYMBOLS) {
    results.push(await postSymbol(env, symbol));
  }
  return { ok: true, results };
}

export async function sendTestAlert(env, channelId, symbol, intervalMinutes = 60) {
  const ticker = await fetchTicker(symbol);
  if (!ticker) return { ok: false, status: 404, symbol };

  const price = Number(ticker.lastPrice);
  const changePercent = Number(ticker.priceChangePercent);
  const watch = {
    above: roundPrice(price * 1.03),
    below: roundPrice(price * 0.97),
    change: 5,
  };

  const embed = buildEmbed(
    symbol,
    price,
    changePercent,
    ticker,
    watch,
    intervalMinutes,
  );
  const sent = await postEmbed(env, channelId, embed, symbol, watch);
  return { ...sent, symbol, price };
}

// Fill in default above/below targets for every guild that hasn't set them.
export async function seedTargets(env) {
  const guildIds = await listGuildIds(env);
  const prices = {};
  for (const symbol of DEFAULT_SYMBOLS) {
    const ticker = await fetchTicker(symbol);
    if (ticker) prices[symbol] = Number(ticker.lastPrice);
  }

  let updated = 0;
  for (const guildId of guildIds) {
    const config = await getConfig(env, guildId);
    config.watches = config.watches || {};

    for (const symbol of DEFAULT_SYMBOLS) {
      const price = prices[symbol];
      if (!price) continue;
      const existing = config.watches[symbol] || {};
      config.watches[symbol] = {
        above: existing.above ?? roundPrice(price * 1.05),
        below: existing.below ?? roundPrice(price * 0.95),
        change: existing.change ?? 5,
      };
    }

    await putConfig(env, guildId, config);
    updated++;
  }

  return { ok: true, guilds: guildIds.length, updated, prices };
}
