import { z } from "zod";
import type { FeudConfig, Survey } from "./types";
import { MAX_ANSWERS, MIN_ANSWERS } from "./types";

const bilingual = z.object({ pt: z.string().min(1), en: z.string().min(1) });

export const surveyAnswerSchema = z.object({
  text: bilingual,
  points: z.number().int().min(1).max(100),
});

export const surveySchema = z.object({
  id: z.string().min(1),
  question: bilingual,
  answers: z.array(surveyAnswerSchema).min(MIN_ANSWERS).max(MAX_ANSWERS),
});

export const deckSchema = z
  .object({ surveys: z.array(surveySchema) })
  .refine((d) => new Set(d.surveys.map((s) => s.id)).size === d.surveys.length, "Survey ids must be unique");

export const configSchema = z.object({
  title: bilingual,
  tagline: bilingual,
  familyName: bilingual,
  finalMessage: bilingual,
});
export type DeckConfig = z.infer<typeof configSchema>;

/** Validate config.json; a bad config fails the build and tests with the zod message. */
export const parseConfig = (data: unknown): DeckConfig => {
  const r = configSchema.safeParse(data);
  if (!r.success) throw new Error(`Invalid src/deck/config.json: ${z.prettifyError(r.error)}`);
  return r.data;
};

/**
 * Validate questions.json and normalize: answers sorted by points descending.
 */
export const parseDeck = (data: unknown, file = "src/deck/questions.json"): Survey[] => {
  const r = deckSchema.safeParse(data);
  if (!r.success) throw new Error(`Invalid ${file}: ${z.prettifyError(r.error)}`);
  return r.data.surveys.map((s) => ({
    ...s,
    answers: [...s.answers].sort((a, b) => b.points - a.points),
  }));
};

/** Points still hidden on the board for a face-off. */
export const hiddenPoints = (s: Survey, revealed: number[]): number =>
  s.answers.reduce((sum, a, i) => (revealed.includes(i) ? sum : sum + a.points), 0);
