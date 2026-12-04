/**
 * Request-body schemas for the host REST API (mirrors life-timeline-game's
 * src/shared/messages.ts, adapted from WebSocket messages to HTTP bodies).
 * Anything that fails to parse is a 400 in the worker.
 */
import { z } from "zod";

export const createGameBodySchema = z.object({
  /** Optional team names; defaults to ["Equipa 1", "Equipa 2"]. 2-6 teams. */
  teamNames: z.array(z.string().min(1).max(40)).min(2).max(6).optional(),
  /** Optional point goal (the TV show's 300-point finish); game ends when reached. */
  targetScore: z.number().int().min(1).optional(),
  /** How many questions to play (after shuffling). Default: the whole deck. */
  rounds: z.number().int().min(1).max(100).optional(),
  /** Shuffle the survey deck for this game (default true). Pass false for the fixed deck order. */
  shuffle: z.boolean().optional(),
});

export const answerBodySchema = z.object({
  /** What the host heard the team say aloud (typed by the host). */
  answer: z.string().min(1).max(200),
});

export const forceRevealBodySchema = z.object({
  /** Slot index on the current survey board. */
  index: z.number().int().min(0),
});

export const uncoverBodySchema = z.object({
  /** Slot to show after the round; leave out to show every remaining answer. */
  index: z.number().int().min(0).optional(),
});

export const fmStartBodySchema = z.object({
  /** Team index that plays Fast Money; leave out for the winner. */
  team: z.number().int().min(0).optional(),
});

export const fmAnswerBodySchema = z.object({
  question: z.number().int().min(0),
  /** What the current player said; "" = pass. */
  answer: z.string().max(200),
});

export const fmRevealBodySchema = z.object({
  player: z.number().int().min(0).max(1),
  question: z.number().int().min(0),
});

export const fmJudgeBodySchema = fmRevealBodySchema.extend({
  /** Survey answer it counts as; null = no points. */
  slotIndex: z.number().int().min(0).nullable(),
});

export type CreateGameBody = z.infer<typeof createGameBodySchema>;
export type AnswerBody = z.infer<typeof answerBodySchema>;
export type ForceRevealBody = z.infer<typeof forceRevealBodySchema>;

export type BodyParse<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: "invalid-json" | "validation"; message: string } };

/** Read a JSON request body and validate it against a schema. Empty body is allowed for `{}` schemas. */
export const parseJsonBody = async <T>(request: Request, schema: z.ZodType<T>): Promise<BodyParse<T>> => {
  let raw: unknown;
  try {
    const text = await request.text();
    raw = text.trim() === "" ? {} : JSON.parse(text);
  } catch {
    return { ok: false, error: { code: "invalid-json", message: "request body must be valid JSON" } };
  }
  const r = schema.safeParse(raw);
  if (!r.success) return { ok: false, error: { code: "validation", message: z.prettifyError(r.error) } };
  return { ok: true, data: r.data };
};
