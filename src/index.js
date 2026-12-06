import nacl from "tweetnacl";
import { handleInteraction } from "./commands.js";
import { runScheduled, runAll, seedTargets, sendTestAlert } from "./alerts.js";

function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0) {
    return new Uint8Array();
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function verifySignature(request, body, publicKeyHex) {
  const signature = request.headers.get("X-Signature-Ed25519");
  const timestamp = request.headers.get("X-Signature-Timestamp");
  if (!signature || !timestamp) return false;
  try {
    const message = new TextEncoder().encode(timestamp + body);
    return nacl.sign.detached.verify(
      message,
      hexToBytes(signature),
      hexToBytes(publicKeyHex),
    );
  } catch {
    return false;
  }
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(env, controller.scheduledTime));
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/interactions") {
      const body = await request.text();
      if (!verifySignature(request, body, env.DISCORD_PUBLIC_KEY)) {
        return new Response("invalid request signature", { status: 401 });
      }

      let interaction;
      try {
        interaction = JSON.parse(body);
      } catch {
        return new Response("bad request", { status: 400 });
      }

      if (interaction.type === 1) {
        return Response.json({ type: 1 });
      }

      try {
        return Response.json(await handleInteraction(interaction, env));
      } catch (err) {
        console.error("interaction failed", err);
        return Response.json({
          type: 4,
          data: {
            content: "Something went wrong. Please try again.",
            flags: 64,
          },
        });
      }
    }

    if (request.method === "GET" && url.pathname === "/run") {
      if (!env.ADMIN_KEY || url.searchParams.get("key") !== env.ADMIN_KEY) {
        return new Response("Not found", { status: 404 });
      }
      return Response.json(await runAll(env));
    }

    if (request.method === "GET" && url.pathname === "/seed") {
      if (!env.ADMIN_KEY || url.searchParams.get("key") !== env.ADMIN_KEY) {
        return new Response("Not found", { status: 404 });
      }
      return Response.json(await seedTargets(env));
    }

    if (request.method === "GET" && url.pathname === "/test") {
      if (!env.ADMIN_KEY || url.searchParams.get("key") !== env.ADMIN_KEY) {
        return new Response("Not found", { status: 404 });
      }
      const channelId = url.searchParams.get("channel");
      const symbol = (url.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
      const interval = Number(url.searchParams.get("interval")) || 60;
      if (!channelId || !/^\d+$/.test(channelId)) {
        return Response.json({ ok: false, error: "channel required" }, { status: 400 });
      }
      return Response.json(
        await sendTestAlert(env, channelId, symbol, interval),
      );
    }

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("Candle Watch is running.\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    return new Response("Not found", { status: 404 });
  },
};
