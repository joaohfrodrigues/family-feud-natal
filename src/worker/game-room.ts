import { DurableObject } from "cloudflare:workers";
import { apply, toHostState, type Action, type ApplyResult } from "../shared/engine";
import type { EngineError, GameState, HostState, Outcome } from "../shared/types";

/** How many earlier states the host can step back through with "undo". */
const MAX_HISTORY = 30;

export type RoomResult =
  | { ok: true; outcome: Outcome | null; state: HostState }
  | { ok: false; error: EngineError | { code: "unknown-game" | "nothing-to-undo"; message: string } };

/**
 * One game per Durable Object, so a game survives the worker being restarted or
 * moved between requests (an in-memory Map does not on workers.dev: a dinner
 * break could lose the game). The pure engine is unchanged; this class only
 * stores its state, plus a short history for undo.
 */
export class GameRoom extends DurableObject {
  private async load(): Promise<{ state?: GameState; history: GameState[] }> {
    const [state, history] = await Promise.all([
      this.ctx.storage.get<GameState>("state"),
      this.ctx.storage.get<GameState[]>("history"),
    ]);
    return { ...(state ? { state } : {}), history: history ?? [] };
  }

  private view(state: GameState, history: GameState[]): HostState {
    return { ...toHostState(state), canUndo: history.length > 0 };
  }

  async create(action: Extract<Action, { type: "newGame" }>): Promise<RoomResult> {
    const r: ApplyResult = apply(undefined, action);
    if (!r.ok) return r;
    await this.ctx.storage.put({ state: r.state, history: [] });
    return { ok: true, outcome: r.outcome, state: this.view(r.state, []) };
  }

  async get(): Promise<RoomResult> {
    const { state, history } = await this.load();
    if (!state) return { ok: false, error: { code: "unknown-game", message: "unknown game id" } };
    return { ok: true, outcome: null, state: this.view(state, history) };
  }

  async act(action: Exclude<Action, { type: "newGame" }>): Promise<RoomResult> {
    const { state, history } = await this.load();
    if (!state) return { ok: false, error: { code: "unknown-game", message: "unknown game id" } };
    const r = apply(state, action);
    if (!r.ok) return r;
    const nextHistory = [...history, state].slice(-MAX_HISTORY);
    await this.ctx.storage.put({ state: r.state, history: nextHistory });
    return { ok: true, outcome: r.outcome, state: this.view(r.state, nextHistory) };
  }

  async undo(): Promise<RoomResult> {
    const { state, history } = await this.load();
    if (!state) return { ok: false, error: { code: "unknown-game", message: "unknown game id" } };
    const prev = history.at(-1);
    if (!prev) return { ok: false, error: { code: "nothing-to-undo", message: "nothing to undo" } };
    const rest = history.slice(0, -1);
    await this.ctx.storage.put({ state: prev, history: rest });
    return { ok: true, outcome: null, state: this.view(prev, rest) };
  }
}
