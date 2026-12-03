import { CONFIG } from "../deck/config";
import { DECK } from "../deck";

/**
 * Minimal worker: serves the static host board (assets) plus a JSON API.
 * /api/config and /api/surveys are for the host screen only; never expose them
 * on a public player screen. Game rooms (Durable Object) come next, mirroring
 * life-timeline-game's src/worker/game-room.ts.
 */
export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/config")
      return Response.json(CONFIG, { headers: { "cache-control": "no-store" } });
    if (url.pathname === "/api/surveys")
      return Response.json({ surveys: DECK }, { headers: { "cache-control": "no-store" } });
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler;
