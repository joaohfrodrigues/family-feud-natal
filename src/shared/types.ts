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

export type Phase = "lobby" | "faceoff" | "steal" | "reveal" | "final" | "fastmoney";

/** Fast Money (bonus round): questions per game, the two players' clocks, and the goal. */
export const FAST_MONEY_QUESTIONS = 5;
export const FAST_MONEY_TARGET = 200;
export const FAST_MONEY_SECONDS = [20, 25] as const;

export const MAX_STRIKES = 3;
export const MAX_ANSWERS = 8;
export const MIN_ANSWERS = 4;

// ---------- errors ----------

/**
 * Stable machine-readable codes for every engine rejection. The `message` is
 * English debug text (logs, tests); clients localize by `code` + `params`
 * (the UI is PT-only, so raw messages must never be shown to the user).
 */
export type EngineErrorCode =
  | "wrong-phase"
  | "empty-answer"
  | "no-game"
  | "no-stealing-team"
  | "no-round-winner"
  | "bad-index"
  | "already-revealed"
  | "invalid-new-game"
  | "not-first-action"
  | "no-fast-money"
  | "bad-team"
  | "fm-locked";

export type EngineError = {
  code: EngineErrorCode;
  /** English debug message — never rendered directly by the UI. */
  message: string;
  /** Localizable interpolation values (e.g. wrong-phase: action/allowed/now). */
  params?: Record<string, string>;
};

// ---------- game state (engine) ----------

/**
 * What happened as the result of one action. Stored on GameState.lastOutcome
 * and returned by the worker as `outcome` in every action response.
 *
 * - "game-start":  newGame opened the first face-off.
 * - "match":       a face-off guess hit a hidden survey answer; slot revealed, points banked.
 * - "strike":      a guess missed (or repeated an already-revealed answer), or the host called
 *                  a miss (reason "host"); strikes incremented.
 *                  At MAX_STRIKES the phase moves to "steal" (visible via state.phase).
 * - "force-reveal": host judging override revealed a slot without a guess.
 * - "round-end":   the round is over; phase is now "reveal" and roundWinner is set.
 *                  cause: "board-clear" (all answers revealed, no steal),
 *                  "steal-success" / "steal-fail" (3 strikes then one steal answer),
 *                  "force-reveal" (host override completed the board).
 * - "advance":     next() banked the round and opened the next survey with the other team active.
 * - "game-end":    the deck (or target score) is exhausted; phase is now "final".
 * - "uncover":     after the round, the host showed answers nobody found (no points).
 *                  Not stored as lastOutcome, so the round/game result stays on screen.
 */
export type Outcome =
  | { kind: "game-start"; surveyIndex: number; activeTeam: number; teamNames: string[] }
  | { kind: "match"; guess: string; slotIndex: number; points: number; bank: number }
  | { kind: "strike"; guess: string; reason: "no-match" | "duplicate" | "host"; strikes: number; maxStrikes: number }
  | { kind: "force-reveal"; slotIndex: number; points: number; bank: number }
  | {
      kind: "round-end";
      cause: "board-clear" | "steal-success" | "steal-fail" | "force-reveal";
      roundWinner: number;
      bank: number;
      slotIndex?: number;
      guess?: string;
    }
  | { kind: "advance"; surveyIndex: number; activeTeam: number; roundsPlayed: number }
  | { kind: "game-end"; winner: number | null; tie: boolean; scores: number[] }
  | { kind: "uncover"; slots: number[] }
  /** Fast Money: the round opened for `team`. */
  | { kind: "fm-start"; team: number; questions: number }
  /** Fast Money: an answer (or a pass) was recorded for `player` on `question`, points still hidden. */
  | { kind: "fm-answer"; player: number; question: number; passed: boolean }
  /** Fast Money: player 2 repeated player 1's answer; nothing recorded, they must say another. */
  | { kind: "fm-duplicate"; question: number; guess: string }
  /** Fast Money: an answer's points shown. `done` once every answer of both players is shown. */
  | { kind: "fm-reveal"; player: number; question: number; points: number; total: number; done: boolean; won: boolean }
  /** Fast Money: host overrode which survey answer (or none) a player's answer counts as. */
  | { kind: "fm-judge"; player: number; question: number; points: number; total: number }
  /** Fast Money: player 2's turn begins (player 1's answers get covered). */
  | { kind: "fm-player"; player: number };

/** One player's answer to one Fast Money question. */
export type FastMoneyEntry = {
  /** What the host typed; "" for a pass. */
  answer: string;
  /** Survey answer it counts as (auto-matched, or set by the host), null = no points. */
  slotIndex: number | null;
  revealed: boolean;
};

export type FastMoneyState = {
  /** Team playing the bonus round (index into teams). */
  team: number;
  /** 0 = first player, 1 = second player. */
  player: 0 | 1;
  /** entries[player][question], null until the host records something. */
  entries: (FastMoneyEntry | null)[][];
};

/**
 * Full engine state. Pure data — the engine (src/shared/engine.ts) transitions it
 * without any I/O; the worker keeps one per game id and serializes toHostState().
 *
 * Team indices: activeTeam / stealingTeam / roundWinner / winner are indices into
 * `teams`. Strikes live on the active team (Team.strikes, "the current face-off").
 */
export type GameState = {
  id: string;
  phase: Phase;
  /** The deck in play order (shuffled only if a seeded RNG was injected at newGame). */
  deck: Survey[];
  /** 0-based index of the survey being played; stays on the last survey in "final". */
  surveyIndex: number;
  /** Slot indices of the current survey already revealed (and scored). */
  revealed: number[];
  /** Slots shown after the round ended, for the audience only: never scored. */
  uncovered: number[];
  /** Points banked in the current round (sum of revealed answers' points). */
  bank: number;
  teams: Team[];
  activeTeam: number;
  stealingTeam: number | null;
  roundWinner: number | null;
  lastOutcome: Outcome | null;
  /** Completed rounds. */
  roundsPlayed: number;
  /** Set in "final": index of the winning team, or null on a tie (see engine rules). */
  winner: number | null;
  tie: boolean;
  /** Optional point goal (the TV show's 300-point finish); undefined = play the whole deck. */
  targetScore?: number;
  /** Questions for the Fast Money bonus round (picked at newGame). Missing on older saved games. */
  fastMoneyDeck?: Survey[];
  /** Set while (and after) the bonus round is played. */
  fastMoney?: FastMoneyState;
};

// ---------- host view ----------

export type HostSlot = {
  index: number;
  /** Visible on the board (scored or uncovered after the round). */
  revealed: boolean;
  /** Revealed during play, so its points counted. */
  scored: boolean;
  text: Bilingual;
  points: number;
};

/**
 * The exact JSON shape of GET /api/game/:id. Host screen only — it contains the
 * hidden answers (the host judges spoken answers against them), so it must never
 * be served to a player screen.
 */
export type HostState = {
  id: string;
  phase: Phase;
  surveyIndex: number;
  totalSurveys: number;
  question: Bilingual;
  slots: HostSlot[];
  strikes: number;
  maxStrikes: number;
  bank: number;
  teams: { id: string; name: string; score: number }[];
  activeTeam: number;
  stealingTeam: number | null;
  roundWinner: number | null;
  lastOutcome: Outcome | null;
  roundsPlayed: number;
  winner: number | null;
  /** The worker keeps a history; true when POST /undo has something to undo. */
  canUndo: boolean;
  /** How many Fast Money questions this game has (0 = the bonus round is unavailable). */
  fastMoneyQuestions: number;
  fastMoney: FastMoneyView | null;
};

export type FastMoneyEntryView = {
  answer: string;
  passed: boolean;
  revealed: boolean;
  /** Survey answer it counts as; null = no points. Always sent (host screen), the UI hides it until revealed. */
  slotIndex: number | null;
  points: number;
};

export type FastMoneyView = {
  team: number;
  player: 0 | 1;
  /** Sum of the revealed answers' points (both players). */
  total: number;
  target: number;
  /** Player 1's answers are hidden on the TV while player 2 is answering. */
  coverFirst: boolean;
  /** Every recorded answer of both players shown and all ten slots filled. */
  done: boolean;
  won: boolean;
  seconds: readonly number[];
  rows: {
    question: Bilingual;
    answers: { text: Bilingual; points: number }[];
    entries: (FastMoneyEntryView | null)[];
  }[];
};
