/**
 * The contract every task builds on. Mirrored from life-timeline-game's src/shared/types.ts.
 * Keep this file free of runtime code other than constants.
 */

export type Bilingual = { pt: string; en: string };

export type SurveyAnswer = {
  text: Bilingual;
  /** Survey points, e.g. out of 100 respondents. Drives the score when revealed. */
  points: number;
};

export type Survey = {
  id: string;
  question: Bilingual;
  /** 4-8 answers, sorted by points descending at load time. */
  answers: SurveyAnswer[];
};

export type FeudConfig = {
  title: Bilingual;
  tagline: Bilingual;
  familyName: Bilingual;
  finalMessage: Bilingual;
};

export type Team = {
  id: string;
  name: string;
  score: number;
  /** Number of strikes (X) in the current face-off. */
  strikes: number;
};

export type Phase = "lobby" | "faceoff" | "steal" | "reveal" | "final";

export const MAX_STRIKES = 3;
export const MAX_ANSWERS = 8;
export const MIN_ANSWERS = 4;
