import { CONFIG } from "../deck/config";
import { DECK } from "../deck";
import { apply, hashSeed, mulberry32, toHostState, type Action } from "../shared/engine";
import {
  answerBodySchema,
  createGameBodySchema,
  forceRevealBodySchema,
  parseJsonBody,
} from "../shared/messages";
import type { EngineError, GameState } from "../shared/types";

/**
 * Worker entry: serves the static host board (assets) plus the host JSON API.
 *
 * MIGRATION PATH (Durable Objects): games currently live in the in-memory
 * `games` Map below, which is fine for a single dev isolate / one party laptop.
 * To make games durable and multi-isolate, mirror life-timeline-game's
 * src/worker/game-room.ts: one Durable Object per game id holding the GameState
 * in ctx.storage, with POST /api/game creating the DO and /api/game/:id/*
 * forwarded to it (env.GameRoom.idFromName(id).fetch(...)). The engine API
 * (apply/toHostState) does not change — only where the state is stored.
 *
 * /api/config and /api/surveys stay host/debug-only; never expose them on a
 * player screen. GET /api/game/:id contains the hidden answers (the host judges
 * spoken answers against them), so it is host-only too.
 */

const games = new Map<string, GameState>();

const noStore = { "cache-control": "no-store" } as const;

/** API errors are always { code, message, params? }: clients localize by code, message is English debug text. */
type ApiError = EngineError | ({ code: string; message: string; params?: Record<string, string> });
const jsonError = (status: number, error: ApiError): Response => Response.json({ error }, { status, headers: noStore });

/** Run one engine action against a stored game; maps engine rejections to 409. */
const runAction = (id: string, action: Action): Response => {
  const state = games.get(id);
  if (!state) return jsonError(404, { code: "unknown-game", message: `unknown game id "${id}"` });
  const result = apply(state, action);
  if (!result.ok) return jsonError(409, result.error);
  games.set(id, result.state);
  return Response.json({ outcome: result.outcome, state: toHostState(result.state) }, { headers: noStore });
};

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "GET" && path === "/api/config")
      return Response.json(CONFIG, { headers: noStore });
    if (request.method === "GET" && path === "/api/surveys")
      return Response.json({ surveys: DECK }, { headers: noStore });

    // POST /api/game — create a game (optionally { teamNames, targetScore, shuffle }) -> 201 { id }
    if (path === "/api/game" && request.method === "POST") {
      const body = await parseJsonBody(request, createGameBodySchema);
      if (!body.ok) return jsonError(400, body.error);
      const id = crypto.randomUUID();
      const result = apply(undefined, {
        type: "newGame",
        id,
        deck: DECK,
        // The deck is shuffled per game unless shuffle: false — the engine stays pure
        // because the RNG is injected here, seeded from the (random) game id.
        ...(body.data.shuffle === false ? {} : { rng: mulberry32(hashSeed(id)) }),
        ...(body.data.teamNames !== undefined ? { teamNames: body.data.teamNames } : {}),
        ...(body.data.targetScore !== undefined ? { targetScore: body.data.targetScore } : {}),
      });
      if (!result.ok) return jsonError(400, result.error);
      games.set(id, result.state);
      return Response.json({ id }, { status: 201, headers: noStore });
    }

    // /api/game/:id and /api/game/:id/{guess,steal,force-reveal,next}
    const m = path.match(/^\/api\/game\/([A-Za-z0-9_-]+)(?:\/(guess|steal|force-reveal|next))?$/);
    if (m) {
      const [, id, op] = m;
      if (op === undefined) {
        if (request.method !== "GET") return jsonError(405, { code: "method-not-allowed", message: "method not allowed" });
        const state = games.get(id);
        if (!state) return jsonError(404, { code: "unknown-game", message: `unknown game id "${id}"` });
        return Response.json(toHostState(state), { headers: noStore });
      }
      if (request.method !== "POST") return jsonError(405, { code: "method-not-allowed", message: "method not allowed" });
      switch (op) {
        case "guess": {
          const body = await parseJsonBody(request, answerBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          return runAction(id, { type: "guess", answer: body.data.answer });
        }
        case "steal": {
          const body = await parseJsonBody(request, answerBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          return runAction(id, { type: "steal", answer: body.data.answer });
        }
        case "force-reveal": {
          const body = await parseJsonBody(request, forceRevealBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          return runAction(id, { type: "forceReveal", index: body.data.index });
        }
        case "next": {
          return runAction(id, { type: "next" });
        }
      }
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler;
