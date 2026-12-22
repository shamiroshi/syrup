import { CACHE_MS, getTvlSnapshot } from "./lib/tvl-compute.mjs";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=15, stale-while-revalidate=30`,
      "Access-Control-Allow-Origin": "*",
    },
  });
}

export default async function handler(request) {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
      },
    });
  }
  if (request.method !== "GET") {
    return json({ error: "Method not allowed" }, 405);
  }
  try {
    const snapshot = await getTvlSnapshot();
    return json({
      ...snapshot,
      cacheTtlMs: CACHE_MS,
    });
  } catch {
    return json({ error: "TVL could not be loaded from chain right now." }, 503);
  }
}
