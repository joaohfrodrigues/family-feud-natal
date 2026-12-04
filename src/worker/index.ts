import { CONFIG } from "../deck/config";
import { DECK, FAST_MONEY_DECK } from "../deck";
import { hashSeed, mulberry32, shuffleWith, type Action } from "../shared/engine";
import {
  answerBodySchema,
  createGameBodySchema,
  fmAnswerBodySchema,
  fmJudgeBodySchema,
  fmRevealBodySchema,
  fmStartBodySchema,
  forceRevealBodySchema,
  parseJsonBody,
  uncoverBodySchema,
} from "../shared/messages";
import { GameRoom, type RoomResult } from "./game-room";

export { GameRoom };

interface Env {
  GAME_ROOM: DurableObjectNamespace<GameRoom>;
}

/**
 * Worker entry: serves the static host board (assets) plus the host JSON API.
 * Each game lives in its own GameRoom Durable Object (see game-room.ts).
 *
 * /api/config and /api/surveys stay host/debug-only; never expose them on a
 * player screen. GET /api/game/:id contains the hidden answers (the host judges
 * spoken answers against them), so it is host-only too.
 */

const noStore = { "cache-control": "no-store" } as const;

/** API errors are always { code, message, params? }: clients localize by code, message is English debug text. */
type ApiError = { code: string; message: string; params?: Record<string, string> };
const jsonError = (status: number, error: ApiError): Response => Response.json({ error }, { status, headers: noStore });

/** Map a room result to HTTP: unknown game 404, engine rejection 409. */
const respond = (r: RoomResult): Response => {
  if (r.ok) return Response.json({ outcome: r.outcome, state: r.state }, { headers: noStore });
  return jsonError(r.error.code === "unknown-game" ? 404 : 409, r.error);
};

const OPS = ["guess", "steal", "strike", "force-reveal", "uncover", "undo", "next", "fm-start", "fm-answer", "fm-reveal", "fm-judge", "fm-next-player"] as const;
const GAME_PATH = new RegExp(`^/api/game/([A-Za-z0-9_-]{1,64})(?:/(${OPS.join("|")}))?$`);

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "GET" && path === "/api/config") return Response.json(CONFIG, { headers: noStore });
    if (request.method === "GET" && path === "/api/surveys") return Response.json({ surveys: DECK }, { headers: noStore });

    // POST /api/game — create a game (optionally { teamNames, targetScore, rounds, shuffle }) -> 201 { id }
    if (path === "/api/game" && request.method === "POST") {
      const body = await parseJsonBody(request, createGameBodySchema);
      if (!body.ok) return jsonError(400, body.error);
      const id = crypto.randomUUID();
      const room = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(id));
      const result = await room.create({
        type: "newGame",
        id,
        // The deck is shuffled per game unless shuffle: false, seeded from the (random)
        // game id. Done here, not via the engine's rng option: a function cannot be
        // passed to the Durable Object and called synchronously.
        deck: body.data.shuffle === false ? DECK : shuffleWith(DECK, mulberry32(hashSeed(id))),
        ...(body.data.teamNames !== undefined ? { teamNames: body.data.teamNames } : {}),
        ...(body.data.targetScore !== undefined ? { targetScore: body.data.targetScore } : {}),
        ...(body.data.rounds !== undefined ? { rounds: body.data.rounds } : {}),
        // Fast Money questions are always shuffled (a different 5 each game).
        fastMoney: shuffleWith(FAST_MONEY_DECK, mulberry32(hashSeed(`fm:${id}`))),
      });
      if (!result.ok) return jsonError(400, result.error);
      return Response.json({ id }, { status: 201, headers: noStore });
    }

    const m = path.match(GAME_PATH);
    if (m) {
      const [, id, op] = m as unknown as [string, string, (typeof OPS)[number] | undefined];
      const room = env.GAME_ROOM.get(env.GAME_ROOM.idFromName(id));
      if (op === undefined) {
        if (request.method !== "GET") return jsonError(405, { code: "method-not-allowed", message: "method not allowed" });
        const r = await room.get();
        return r.ok ? Response.json(r.state, { headers: noStore }) : respond(r);
      }
      if (request.method !== "POST") return jsonError(405, { code: "method-not-allowed", message: "method not allowed" });
      let action: Exclude<Action, { type: "newGame" }>;
      switch (op) {
        case "guess":
        case "steal": {
          const body = await parseJsonBody(request, answerBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          action = { type: op, answer: body.data.answer };
          break;
        }
        case "force-reveal": {
          const body = await parseJsonBody(request, forceRevealBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          action = { type: "forceReveal", index: body.data.index };
          break;
        }
        case "uncover": {
          const body = await parseJsonBody(request, uncoverBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          action = body.data.index === undefined ? { type: "uncover" } : { type: "uncover", index: body.data.index };
          break;
        }
        case "strike":
          action = { type: "strike" };
          break;
        case "next":
          action = { type: "next" };
          break;
        case "fm-start": {
          const body = await parseJsonBody(request, fmStartBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          action = body.data.team === undefined ? { type: "fmStart" } : { type: "fmStart", team: body.data.team };
          break;
        }
        case "fm-answer": {
          const body = await parseJsonBody(request, fmAnswerBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          action = { type: "fmAnswer", question: body.data.question, answer: body.data.answer };
          break;
        }
        case "fm-reveal": {
          const body = await parseJsonBody(request, fmRevealBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          action = { type: "fmReveal", player: body.data.player, question: body.data.question };
          break;
        }
        case "fm-judge": {
          const body = await parseJsonBody(request, fmJudgeBodySchema);
          if (!body.ok) return jsonError(400, body.error);
          action = { type: "fmJudge", player: body.data.player, question: body.data.question, slotIndex: body.data.slotIndex };
          break;
        }
        case "fm-next-player":
          action = { type: "fmNextPlayer" };
          break;
        case "undo":
          return respond(await room.undo());
      }
      return respond(await room.act(action));
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
