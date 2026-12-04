/**
 * Pure Family Feud engine — no I/O, no Date, no ambient randomness (mirrors
 * life-timeline-game's src/shared/engine.ts: an Action union + pure helpers +
 * injected seeded RNG). The worker stores GameState per game and calls apply().
 *
 * RULES IMPLEMENTED (official Family Feud rules; sources: Wikipedia "Family Feud"
 * and "Family Feud (1976 American game show)", Match Game Fandom wiki, liveabout.com):
 *
 * 1. FACE-OFF. Each survey question is played by one team (the "active" team) —
 *    on TV a fresh pair faces off per question; here teams ALTERNATE the face-off
 *    on every survey (next() flips activeTeam). Players SAY answers aloud; the host
 *    types what they heard; the engine normalizes and matches it against the HIDDEN
 *    survey answers. A match reveals the slot and banks its points. A miss — or a
 *    repeat of an already-revealed answer — is a strike (X).
 * 2. THREE STRIKES. At MAX_STRIKES (3) the active team loses control and the other
 *    team gets ONE steal attempt (phase "steal", stealingTeam set).
 * 3. STEAL. The stealing team huddles and gives a single answer. If it matches any
 *    remaining hidden answer, the stealing team wins the round (roundWinner =
 *    stealingTeam) and takes the whole bank (the stolen answer's points are revealed
 *    into the bank too). Otherwise the active team keeps the round.
 * 4. CLEARING THE BOARD. Revealing every answer ends the round immediately with the
 *    active team as roundWinner — no steal ("clean sweep").
 * 5. BANK. The round winner is awarded the bank = sum of all revealed survey points
 *    (awarded when the host calls next(), which opens the reveal scoreboard first).
 * 6. GAME END. After all surveys in the deck — or immediately once a team reaches
 *    the optional targetScore (the TV show's point goal, classically 300) — phase
 *    becomes "final" and the higher score wins.
 *    TIE RULE (decision): if scores are equal after the last survey the game is a
 *    declared draw — winner = null, tie = true (lastOutcome "game-end" carries both).
 *    The TV show would continue with sudden death, but that needs questions beyond
 *    the fixed deck; a draw is deterministic and documented here.
 * 7. FAST MONEY (decision): OUT OF SCOPE for this engine. The bonus round (two
 *    players, five questions, 200-point goal) is a separate phase that can be added
 *    later on top of phase "final"; the REST contract has no endpoints for it yet.
 *
 * MATCHING. Both the spoken guess and every hidden answer are normalized (lowercase,
 * NFD + strip diacritics, punctuation -> space, collapse whitespace, trim) and a
 * match is equality OR containment in either direction, checked against BOTH the pt
 * and en text of each answer. Among several matching hidden slots the highest-points
 * one wins (the deck is sorted by points descending at load time, so the first
 * hidden match in index order is the most popular). A guess matching only an
 * already-revealed slot is a "duplicate" strike, not a new reveal.
 */
import { MAX_STRIKES, type Bilingual, type EngineError, type GameState, type HostState, type Outcome, type Survey, type Team } from "./types";

// ---------- actions ----------

export type Action =
  | {
      type: "newGame";
      /** Injected by the caller (worker: crypto.randomUUID()) — the engine has no randomness. */
      id: string;
      deck: readonly Survey[];
      teamNames?: string[];
      targetScore?: number;
      /** Optional injected RNG (e.g. mulberry32(seed)); when given, the deck is shuffled. */
      rng?: () => number;
    }
  | { type: "guess"; answer: string }
  | { type: "steal"; answer: string }
  | { type: "forceReveal"; index: number }
  | { type: "next" };

export type ApplyResult =
  | { ok: true; state: GameState; outcome: Outcome }
  | { ok: false; error: EngineError };

// ---------- pure helpers (seeded RNG, mirroring life-timeline-game) ----------

/** xmur3 string hash -> 32-bit seed. */
export const hashSeed = (s: string): number => {
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
};

/** mulberry32 PRNG. */
export const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Deterministic Fisher-Yates on a copy, driven by the injected rng. */
export const shuffleWith = <T>(items: readonly T[], rng: () => number): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const a = out[i] as T;
    out[i] = out[j] as T;
    out[j] = a;
  }
  return out;
};

// ---------- answer normalization & matching ----------

/**
 * Normalize a spoken/typed answer for comparison: NFD decompose, strip combining
 * marks (diacritics), lowercase, punctuation -> space, collapse whitespace, trim.
 * "Filhós / Coscorões" -> "filhos coscoroes"; "Bacalhau!" -> "bacalhau".
 */
export const normalizeAnswer = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip combining diacritical marks
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Containment only counts when the shorter side has at least this many characters:
 * a 1-2 char spoken guess like "c" must match exactly, not as a substring of anything.
 */
const MIN_CONTAINMENT = 3;

/** Equality, or containment in either direction for guesses of MIN_CONTAINMENT+ chars, against both languages. */
const answerMatches = (guess: string, text: Bilingual): boolean => {
  if (!guess) return false;
  for (const lang of [text.pt, text.en]) {
    const n = normalizeAnswer(lang);
    if (!n) continue;
    if (n === guess) return true;
    if (Math.min(n.length, guess.length) >= MIN_CONTAINMENT && (n.includes(guess) || guess.includes(n))) return true;
  }
  return false;
};

type Match = { slotIndex: number; duplicate: boolean };

/**
 * Match a normalized guess against the current survey. Hidden slots are checked
 * first, in deck order (sorted by points descending) so the most popular matching
 * answer wins; if nothing hidden matches but a revealed slot does, it is a duplicate.
 */
export const findMatch = (state: GameState, answer: string): Match | null => {
  const guess = normalizeAnswer(answer);
  if (!guess) return null;
  const survey = state.deck[state.surveyIndex];
  if (!survey) return null;
  for (let i = 0; i < survey.answers.length; i++) {
    if (state.revealed.includes(i)) continue;
    if (answerMatches(guess, survey.answers[i]!.text)) return { slotIndex: i, duplicate: false };
  }
  for (const i of state.revealed) {
    if (answerMatches(guess, survey.answers[i]!.text)) return { slotIndex: i, duplicate: true };
  }
  return null;
};

// ---------- state helpers ----------

const DEFAULT_TEAMS = ["Equipa 1", "Equipa 2"];
const MAX_TEAMS = 6;

const makeTeams = (teamNames?: string[]): Team[] => {
  const names = (teamNames && teamNames.length > 0 ? teamNames : DEFAULT_TEAMS).slice(0, MAX_TEAMS);
  return names.map((name, i) => ({
    id: `team-${i}`,
    name: name.trim() || `Equipa ${i + 1}`,
    score: 0,
    strikes: 0,
  }));
};

const otherTeam = (state: GameState): number => (state.activeTeam + 1) % state.teams.length;

const currentSurvey = (state: GameState): Survey => state.deck[state.surveyIndex]!;

const strikesOf = (state: GameState): number => state.teams[state.activeTeam]?.strikes ?? 0;

const setStrikes = (state: GameState, strikes: number): GameState => ({
  ...state,
  teams: state.teams.map((t, i) => (i === state.activeTeam ? { ...t, strikes } : t)),
});

const revealSlot = (state: GameState, slotIndex: number): GameState => {
  const points = currentSurvey(state).answers[slotIndex]!.points;
  return {
    ...state,
    revealed: [...state.revealed, slotIndex],
    bank: state.bank + points,
  };
};

const boardCleared = (state: GameState): boolean =>
  currentSurvey(state).answers.length > 0 && state.revealed.length === currentSurvey(state).answers.length;

/** End the round: set roundWinner + phase "reveal" + a round-end outcome. */
const endRound = (
  state: GameState,
  roundWinner: number,
  cause: Extract<Outcome, { kind: "round-end" }>["cause"],
  extra: { slotIndex?: number; guess?: string },
): { state: GameState; outcome: Outcome } => {
  const outcome: Outcome = {
    kind: "round-end",
    cause,
    roundWinner,
    bank: state.bank,
    ...(extra.slotIndex !== undefined ? { slotIndex: extra.slotIndex } : {}),
    ...(extra.guess !== undefined ? { guess: extra.guess } : {}),
  };
  return { state: { ...state, phase: "reveal", roundWinner, stealingTeam: null, lastOutcome: outcome }, outcome };
};

/** A strike: duplicate or no-match. At MAX_STRIKES the other team may steal. */
const applyStrike = (state: GameState, guess: string, reason: "no-match" | "duplicate"): { state: GameState; outcome: Outcome } => {
  const strikes = strikesOf(state) + 1;
  const outcome: Outcome = { kind: "strike", guess, reason, strikes, maxStrikes: MAX_STRIKES };
  let next = setStrikes(state, strikes);
  if (strikes >= MAX_STRIKES) {
    next = { ...next, phase: "steal", stealingTeam: otherTeam(next) };
  }
  return { state: { ...next, lastOutcome: outcome }, outcome };
};

// ---------- transitions ----------

const doNewGame = (action: Extract<Action, { type: "newGame" }>): ApplyResult => {
  if (action.deck.length === 0)
    return { ok: false, error: { code: "invalid-new-game", message: "deck must contain at least one survey" } };
  if (action.teamNames && (action.teamNames.length < 2 || action.teamNames.length > MAX_TEAMS))
    return {
      ok: false,
      error: { code: "invalid-new-game", message: `teamNames must contain between 2 and ${MAX_TEAMS} names` },
    };
  if (action.targetScore !== undefined && !(Number.isInteger(action.targetScore) && action.targetScore > 0))
    return { ok: false, error: { code: "invalid-new-game", message: "targetScore must be a positive integer" } };
  const deck = action.rng ? shuffleWith(action.deck, action.rng) : [...action.deck];
  const teams = makeTeams(action.teamNames);
  const state: GameState = {
    id: action.id,
    // No join lobby in a party game: creation opens the first face-off directly
    // ("lobby" stays available in the Phase union for a future pre-game screen;
    // next() from "lobby" would start round 0).
    phase: "faceoff",
    deck,
    surveyIndex: 0,
    revealed: [],
    bank: 0,
    teams,
    activeTeam: 0,
    stealingTeam: null,
    roundWinner: null,
    lastOutcome: null,
    roundsPlayed: 0,
    winner: null,
    tie: false,
    ...(action.targetScore !== undefined ? { targetScore: action.targetScore } : {}),
  };
  const outcome: Outcome = {
    kind: "game-start",
    surveyIndex: 0,
    activeTeam: 0,
    teamNames: teams.map((t) => t.name),
  };
  return { ok: true, state: { ...state, lastOutcome: outcome }, outcome };
};

const doGuess = (state: GameState, answer: string): ApplyResult => {
  if (state.phase !== "faceoff")
    return {
      ok: false,
      error: {
        code: "wrong-phase",
        message: `guess is only allowed in phase "faceoff" (now "${state.phase}")`,
        params: { action: "guess", allowed: "faceoff", now: state.phase },
      },
    };
  if (!answer || !answer.trim()) return { ok: false, error: { code: "empty-answer", message: "answer must not be empty" } };
  const match = findMatch(state, answer);
  if (!match) {
    const r = applyStrike(state, answer, "no-match");
    return { ok: true, state: r.state, outcome: r.outcome };
  }
  if (match.duplicate) {
    const r = applyStrike(state, answer, "duplicate");
    return { ok: true, state: r.state, outcome: r.outcome };
  }
  let next = revealSlot(state, match.slotIndex);
  if (boardCleared(next)) {
    const r = endRound(next, state.activeTeam, "board-clear", { slotIndex: match.slotIndex, guess: answer });
    return { ok: true, state: r.state, outcome: r.outcome };
  }
  const outcome: Outcome = { kind: "match", guess: answer, slotIndex: match.slotIndex, points: currentSurvey(state).answers[match.slotIndex]!.points, bank: next.bank };
  return { ok: true, state: { ...next, lastOutcome: outcome }, outcome };
};

const doSteal = (state: GameState, answer: string): ApplyResult => {
  if (state.phase !== "steal")
    return {
      ok: false,
      error: {
        code: "wrong-phase",
        message: `steal is only allowed in phase "steal" (now "${state.phase}")`,
        params: { action: "steal", allowed: "steal", now: state.phase },
      },
    };
  if (!answer || !answer.trim()) return { ok: false, error: { code: "empty-answer", message: "answer must not be empty" } };
  if (state.stealingTeam === null) return { ok: false, error: { code: "no-stealing-team", message: "no stealing team set" } };
  const match = findMatch(state, answer);
  if (match && !match.duplicate) {
    // Successful steal: the stolen answer joins the bank, the stealing team takes it all.
    const next = revealSlot(state, match.slotIndex);
    const r = endRound(next, state.stealingTeam, "steal-success", { slotIndex: match.slotIndex, guess: answer });
    return { ok: true, state: r.state, outcome: r.outcome };
  }
  const r = endRound(state, state.activeTeam, "steal-fail", { guess: answer });
  return { ok: true, state: r.state, outcome: r.outcome };
};

const doForceReveal = (state: GameState, index: number): ApplyResult => {
  if (state.phase !== "faceoff" && state.phase !== "steal")
    return {
      ok: false,
      error: {
        code: "wrong-phase",
        message: `forceReveal is only allowed in phases "faceoff"/"steal" (now "${state.phase}")`,
        params: { action: "force-reveal", allowed: "faceoff/steal", now: state.phase },
      },
    };
  const survey = currentSurvey(state);
  if (!Number.isInteger(index) || index < 0 || index >= survey.answers.length)
    return {
      ok: false,
      error: {
        code: "bad-index",
        message: `index must be an integer between 0 and ${survey.answers.length - 1}`,
        params: { index: String(index), max: String(survey.answers.length - 1) },
      },
    };
  if (state.revealed.includes(index))
    return {
      ok: false,
      error: { code: "already-revealed", message: `slot ${index} is already revealed`, params: { index: String(index) } },
    };
  const next = revealSlot(state, index);
  if (boardCleared(next)) {
    const r = endRound(next, state.activeTeam, "force-reveal", { slotIndex: index });
    return { ok: true, state: r.state, outcome: r.outcome };
  }
  const outcome: Outcome = { kind: "force-reveal", slotIndex: index, points: survey.answers[index]!.points, bank: next.bank };
  return { ok: true, state: { ...next, lastOutcome: outcome }, outcome };
};

const doNext = (state: GameState): ApplyResult => {
  if (state.phase === "lobby") {
    // Reserved path: starting from a pre-game lobby opens round 0.
    const outcome: Outcome = { kind: "advance", surveyIndex: 0, activeTeam: 0, roundsPlayed: 0 };
    return { ok: true, state: { ...state, phase: "faceoff", surveyIndex: 0, activeTeam: 0, lastOutcome: outcome }, outcome };
  }
  if (state.phase !== "reveal")
    return {
      ok: false,
      error: {
        code: "wrong-phase",
        message: `next is only allowed in phase "reveal" (now "${state.phase}")`,
        params: { action: "next", allowed: "reveal", now: state.phase },
      },
    };
  if (state.roundWinner === null)
    return { ok: false, error: { code: "no-round-winner", message: "round has no winner yet" } };

  // Award the bank to the round winner, then advance the deck and alternate the face-off.
  const teams = state.teams.map((t, i) => (i === state.roundWinner ? { ...t, score: t.score + state.bank, strikes: 0 } : { ...t, strikes: 0 }));
  const roundsPlayed = state.roundsPlayed + 1;
  const base: GameState = {
    ...state,
    teams,
    roundsPlayed,
    bank: 0,
    revealed: [],
    stealingTeam: null,
    roundWinner: null,
  };

  const targetHit = state.targetScore !== undefined && teams.some((t) => t.score >= state.targetScore!);
  const deckDone = state.surveyIndex + 1 >= state.deck.length;
  if (targetHit || deckDone) {
    // Game over: higher score wins. TIE RULE: equal scores => declared draw (winner null, tie true).
    let winner: number | null = null;
    let tie = false;
    let best = -1;
    teams.forEach((t, i) => {
      if (t.score > best) {
        best = t.score;
        winner = i;
        tie = false;
      } else if (t.score === best) {
        tie = true;
      }
    });
    if (tie) winner = null;
    const outcome: Outcome = { kind: "game-end", winner, tie, scores: teams.map((t) => t.score) };
    return { ok: true, state: { ...base, phase: "final", winner, tie, lastOutcome: outcome }, outcome };
  }

  const surveyIndex = state.surveyIndex + 1;
  const activeTeam = (state.activeTeam + 1) % state.teams.length; // teams alternate face-offs per question
  const outcome: Outcome = { kind: "advance", surveyIndex, activeTeam, roundsPlayed };
  return {
    ok: true,
    state: { ...base, phase: "faceoff", surveyIndex, activeTeam, lastOutcome: outcome },
    outcome,
  };
};

// ---------- the reducer ----------

/**
 * Apply one action. Pure: same inputs -> same outputs, no I/O, no clock, no
 * randomness unless injected via the newGame action. Invalid actions (wrong phase,
 * bad arguments) are rejected with { ok: false, error: { code, message, params? } } —
 * the worker maps those to 409 JSON errors and the UI localizes them by code.
 */
export const apply = (state: GameState | undefined, action: Action): ApplyResult => {
  switch (action.type) {
    case "newGame":
      if (state !== undefined)
        return { ok: false, error: { code: "not-first-action", message: "newGame can only be the first action of a game" } };
      return doNewGame(action);
    case "guess":
      if (!state) return { ok: false, error: { code: "no-game", message: "no such game" } };
      return doGuess(state, action.answer);
    case "steal":
      if (!state) return { ok: false, error: { code: "no-game", message: "no such game" } };
      return doSteal(state, action.answer);
    case "forceReveal":
      if (!state) return { ok: false, error: { code: "no-game", message: "no such game" } };
      return doForceReveal(state, action.index);
    case "next":
      if (!state) return { ok: false, error: { code: "no-game", message: "no such game" } };
      return doNext(state);
  }
};

// ---------- convenience wrappers (the task's action names) ----------

export type NewGameOpts = {
  id: string;
  teamNames?: string[];
  targetScore?: number;
  rng?: () => number;
};

export const newGame = (deck: readonly Survey[], opts: NewGameOpts): ApplyResult =>
  apply(undefined, {
    type: "newGame",
    id: opts.id,
    deck,
    ...(opts.teamNames !== undefined ? { teamNames: opts.teamNames } : {}),
    ...(opts.targetScore !== undefined ? { targetScore: opts.targetScore } : {}),
    ...(opts.rng !== undefined ? { rng: opts.rng } : {}),
  });

export const guess = (state: GameState, answer: string): ApplyResult => apply(state, { type: "guess", answer });
export const steal = (state: GameState, answer: string): ApplyResult => apply(state, { type: "steal", answer });
export const forceReveal = (state: GameState, index: number): ApplyResult => apply(state, { type: "forceReveal", index });
export const next = (state: GameState): ApplyResult => apply(state, { type: "next" });

// ---------- host view ----------

/** The exact JSON shape served by GET /api/game/:id (host screen only). */
export const toHostState = (state: GameState): HostState => {
  const survey = currentSurvey(state);
  return {
    id: state.id,
    phase: state.phase,
    surveyIndex: state.surveyIndex,
    totalSurveys: state.deck.length,
    question: survey.question,
    slots: survey.answers.map((a, index) => ({
      index,
      revealed: state.revealed.includes(index),
      text: a.text,
      points: a.points,
    })),
    strikes: strikesOf(state),
    maxStrikes: MAX_STRIKES,
    bank: state.bank,
    teams: state.teams.map((t) => ({ id: t.id, name: t.name, score: t.score })),
    activeTeam: state.activeTeam,
    stealingTeam: state.stealingTeam,
    roundWinner: state.roundWinner,
    lastOutcome: state.lastOutcome,
    roundsPlayed: state.roundsPlayed,
    winner: state.winner,
  };
};
