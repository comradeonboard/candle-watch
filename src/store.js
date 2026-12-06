export async function getConfig(env, guildId) {
  const key = `cfg:${guildId}`;
  const saved = await env.CANDLEWATCH_KV.get(key, "json");
  return saved || { enabled: false, channelId: null, watches: {} };
}

export async function putConfig(env, guildId, config) {
  await env.CANDLEWATCH_KV.put(`cfg:${guildId}`, JSON.stringify(config));
}

export async function getState(env, guildId) {
  const saved = await env.CANDLEWATCH_KV.get(`state:${guildId}`, "json");
  return saved || {};
}

export async function putState(env, guildId, state) {
  await env.CANDLEWATCH_KV.put(`state:${guildId}`, JSON.stringify(state));
}
