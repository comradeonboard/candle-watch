import { getConfig, putConfig, getState, putState } from "./store.js";

const BYBIT = "https://api.bybit.com/v5/market";
const UA = { "user-agent": "candle-watch/1.0" };
const DEFAULT_SYMBOLS = ["BTCUSDT", "SOLUSDT", "ETHUSDT", "BNBUSDT"];

export const COMMANDS = [
  {
    name: "setup",
    description: "Set the channel where Candle Watch posts price alerts",
    options: [
      {
        type: 7,
        name: "channel",
        description: "The channel for alerts",
        required: true,
        channel_types: [0],
      },
    ],
    default_member_permissions: "32",
    dm_permission: false,
  },
  {
    name: "watch",
    description: "Manage the coins you want to watch",
    options: [
      {
        type: 1,
        name: "add",
        description: "Add or update a coin",
        options: [
          {
            type: 3,
            name: "symbol",
            description: "Coin symbol, e.g. BTC, ETH, SOL, BNB",
            required: true,
          },
          {
            type: 10,
            name: "above",
            description: "Alert when price rises above this",
            required: false,
            min_value: 0,
          },
          {
            type: 10,
            name: "below",
            description: "Alert when price falls below this",
            required: false,
            min_value: 0,
          },
          {
            type: 10,
            name: "change",
            description: "Alert on a 24h move of this percent",
            required: false,
            min_value: 0.1,
            max_value: 100,
          },
        ],
      },
      {
        type: 1,
        name: "remove",
        description: "Remove a coin from the watchlist",
        options: [
          {
            type: 3,
            name: "symbol",
            description: "Coin to remove, e.g. BTC",
            required: true,
          },
        ],
      },
      {
        type: 1,
        name: "list",
        description: "Show the watched coins",
      },
    ],
    default_member_permissions: "32",
    dm_permission: false,
  },
  {
    name: "alerts",
    description: "Turn price alerts on or off for this server",
    options: [
      {
        type: 3,
        name: "state",
        description: "Turn alerts on or off",
        required: true,
        choices: [
          { name: "on", value: "on" },
          { name: "off", value: "off" },
        ],
      },
    ],
    default_member_permissions: "32",
    dm_permission: false,
  },
];

const ephemeral = (content) => ({
  type: 4,
  data: { content, flags: 64 },
});

function toMap(options = []) {
  const map = {};
  for (const option of options) map[option.name] = option.value;
  return map;
}

function subcommand(data) {
  const sub = (data.options || []).find((option) => option.type === 1);
  return sub ? { name: sub.name, options: toMap(sub.options) } : null;
}

function normalizeSymbol(input) {
  let symbol = String(input).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!symbol.endsWith("USDT")) symbol += "USDT";
  return symbol;
}

function displaySymbol(symbol) {
  return symbol.replace(/USDT$/, "");
}

function fmt(number) {
  const value = Number(number);
  if (!Number.isFinite(value)) return String(number);
  return value.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

function isAdmin(interaction, env) {
  const allowed = (env.ADMIN_USER_ID || "1117094061015310376")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const userId = interaction.member?.user?.id || interaction.user?.id;
  return userId && allowed.includes(userId);
}

export async function handleInteraction(interaction, env) {
  if (!interaction.guild_id) {
    return ephemeral("Candle Watch only works inside a server.");
  }

  if (!isAdmin(interaction, env)) {
    return ephemeral(
      "Only the bot owner can change Candle Watch settings. Ask them to configure it.",
    );
  }

  const guildId = interaction.guild_id;
  const data = interaction.data || {};

  if (data.name === "setup") {
    const options = toMap(data.options);
    const channelId = options.channel;
    if (!channelId) return ephemeral("Pick a text channel.");

    const config = await getConfig(env, guildId);
    config.channelId = channelId;
    config.enabled = true;
    config.watches = config.watches || {};
    for (const symbol of DEFAULT_SYMBOLS) {
      if (!config.watches[symbol]) config.watches[symbol] = { change: 5 };
    }
    await putConfig(env, guildId, config);

    return ephemeral(
      `Updates will post in <#${channelId}> for **BTC, SOL, ETH, BNB** every 45 minutes, 3 minutes apart.\nCustomize targets with \`/watch add\`.`,
    );
  }

  if (data.name === "alerts") {
    const options = toMap(data.options);
    const config = await getConfig(env, guildId);
    config.enabled = options.state === "on";

    if (config.enabled && !config.channelId) {
      return ephemeral("Set a channel first with `/setup`.");
    }

    await putConfig(env, guildId, config);
    return ephemeral(`Alerts are now **${config.enabled ? "on" : "off"}**.`);
  }

  if (data.name === "watch") {
    const sub = subcommand(data);
    if (!sub) return ephemeral("Unknown subcommand.");
    if (sub.name === "add") return addWatch(env, guildId, sub.options);
    if (sub.name === "remove") return removeWatch(env, guildId, sub.options);
    if (sub.name === "list") return listWatches(env, guildId);
    return ephemeral("Unknown subcommand.");
  }

  return ephemeral("Unknown command.");
}

async function addWatch(env, guildId, options) {
  const symbol = normalizeSymbol(options.symbol);

  const above = typeof options.above === "number" ? options.above : undefined;
  const below = typeof options.below === "number" ? options.below : undefined;
  const change = typeof options.change === "number" ? options.change : undefined;

  if (above == null && below == null && change == null) {
    return ephemeral("Give at least one target: `above`, `below`, or `change`.");
  }
  if (above != null && below != null && above <= below) {
    return ephemeral("`above` must be higher than `below`.");
  }

  const check = await fetch(
    `${BYBIT}/tickers?category=spot&symbol=${encodeURIComponent(symbol)}`,
    { headers: UA },
  );

  let found = false;
  if (check.ok) {
    const data = await check.json();
    found =
      data.retCode === 0 &&
      Array.isArray(data.result?.list) &&
      data.result.list.length > 0;
  }

  if (!found) {
    return ephemeral(
      `I couldn't find **${symbol}** as a spot pair. Try BTC, ETH, SOL, BNB, XRP...`,
    );
  }

  const config = await getConfig(env, guildId);
  if (!config.channelId) {
    return ephemeral("Set a channel first with `/setup`.");
  }

  config.watches = config.watches || {};
  config.watches[symbol] = { above, below, change };
  await putConfig(env, guildId, config);

  const state = await getState(env, guildId);
  delete state[symbol];
  await putState(env, guildId, state);

  const targets = [];
  if (above != null) targets.push(`above $${fmt(above)}`);
  if (below != null) targets.push(`below $${fmt(below)}`);
  if (change != null) targets.push(`24h move of ${change}%`);

  return ephemeral(
    `Added **${displaySymbol(symbol)}** — alerting on ${targets.join(", ")}.\nI'll post after the next check that crosses a target.`,
  );
}

async function removeWatch(env, guildId, options) {
  const symbol = normalizeSymbol(options.symbol);
  const config = await getConfig(env, guildId);
  config.watches = config.watches || {};

  if (!config.watches[symbol]) {
    return ephemeral(`**${displaySymbol(symbol)}** is not on the watchlist.`);
  }

  delete config.watches[symbol];
  await putConfig(env, guildId, config);

  const state = await getState(env, guildId);
  delete state[symbol];
  await putState(env, guildId, state);

  return ephemeral(`Removed **${displaySymbol(symbol)}**.`);
}

async function listWatches(env, guildId) {
  const config = await getConfig(env, guildId);
  const entries = Object.entries(config.watches || {});

  if (!entries.length) {
    return ephemeral("No coins yet. Add one with `/watch add`.");
  }

  const lines = entries.map(([symbol, watch]) => {
    const parts = [];
    if (watch.above != null) parts.push(`above $${fmt(watch.above)}`);
    if (watch.below != null) parts.push(`below $${fmt(watch.below)}`);
    if (watch.change != null) parts.push(`24h ±${watch.change}%`);
    return `**${displaySymbol(symbol)}** — ${parts.join(", ")}`;
  });

  const channel = config.channelId ? `<#${config.channelId}>` : "not set";
  return ephemeral(
    `Channel: ${channel}\nAlerts: **${config.enabled ? "on" : "off"}**\n${lines.join("\n")}`,
  );
}
