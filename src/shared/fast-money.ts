/**
 * Fast Money, the bonus round after the main game (pure, like engine.ts).
 *
 * RULES (from the TV show, simplified for a host-run living-room game):
 * - It is played after the game ends (phase "final") by one team: the winner by
 *   default, or the team the host picks (e.g. after a draw).
 * - Two players from that team answer the same FAST_MONEY_QUESTIONS (5) questions.
 *   Player 1 answers with 20 seconds on the clock while player 2 waits out of
 *   earshot; then player 2 answers with 25 seconds. The clock lives in the UI.
 * - The host types each spoken answer (empty = "pass"). It is auto-matched against
 *   the survey; the points stay hidden until the host reveals them one by one.
 * - If player 2 gives the same answer as player 1, the buzzer sounds and they must
 *   give another (nothing is recorded).
 * - The host can override a match ("that counts as X" / "no points").
 * - The team wins the round when the revealed points reach FAST_MONEY_TARGET (200).
 *   The bonus round does not change the main game's scores: it is for glory.
 */
import { answerMatches, normalizeAnswer } from "./match";
import {
  FAST_MONEY_QUESTIONS,
  FAST_MONEY_SECONDS,
  FAST_MONEY_TARGET,
  type EngineError,
  type FastMoneyEntry,
  type FastMoneyState,
  type FastMoneyView,
  type GameState,
  type Outcome,
  type Survey,
} from "./types";

export type FastMoneyAction =
  /** Open the bonus round (phase "final" only). team defaults to the winner. */
  | { type: "fmStart"; team?: number }
  /** Record the current player's answer to one question ("" = pass). */
  | { type: "fmAnswer"; question: number; answer: string }
  /** Show the points of one recorded answer. */
  | { type: "fmReveal"; player: number; question: number }
  /** Host override: the answer counts as survey slot `slotIndex` (null = no points). */
  | { type: "fmJudge"; player: number; question: number; slotIndex: number | null }
  /** Player 1 is done: hand over to player 2. */
  | { type: "fmNextPlayer" };

type Result = { ok: true; state: GameState; outcome: Outcome } | { ok: false; error: EngineError };

const fail = (code: EngineError["code"], message: string, params?: Record<string, string>): Result => ({
  ok: false,
  error: { code, message, ...(params ? { params } : {}) },
});

const wrongPhase = (action: string, allowed: string, now: string): Result =>
  fail("wrong-phase", `${action} is only allowed in phase "${allowed}" (now "${now}")`, { action, allowed, now });

/** Pick the bonus questions for a new game (the caller has already shuffled them). */
export const pickFastMoney = (deck: readonly Survey[] | undefined): Survey[] => (deck ?? []).slice(0, FAST_MONEY_QUESTIONS);

/** Highest-points survey answer matching the spoken answer, or null. */
export const matchFastMoney = (survey: Survey, answer: string): number | null => {
  const guess = normalizeAnswer(answer);
  if (!guess) return null;
  const i = survey.answers.findIndex((a) => answerMatches(guess, a.text));
  return i === -1 ? null : i;
};

const pointsOf = (survey: Survey | undefined, e: FastMoneyEntry | null): number =>
  e && e.revealed && e.slotIndex !== null ? (survey?.answers[e.slotIndex]?.points ?? 0) : 0;

const totalOf = (state: GameState, fm: FastMoneyState): number => {
  const deck = state.fastMoneyDeck ?? [];
  return fm.entries.reduce((sum, row) => sum + row.reduce((s, e, q) => s + pointsOf(deck[q], e), 0), 0);
};

const isDone = (fm: FastMoneyState): boolean => fm.entries.every((row) => row.every((e) => e !== null && e.revealed));

const setEntry = (fm: FastMoneyState, player: number, question: number, entry: FastMoneyEntry): FastMoneyState => ({
  ...fm,
  entries: fm.entries.map((row, p) => (p === player ? row.map((e, q) => (q === question ? entry : e)) : row)),
});

const checkSlot = (state: GameState, player: number, question: number): Result | null => {
  const n = state.fastMoneyDeck?.length ?? 0;
  if (!Number.isInteger(question) || question < 0 || question >= n)
    return fail("bad-index", `question must be an integer between 0 and ${n - 1}`, { index: String(question), max: String(n - 1) });
  if (player !== 0 && player !== 1) return fail("bad-index", "player must be 0 or 1", { index: String(player), max: "1" });
  return null;
};

export const applyFastMoney = (state: GameState, action: FastMoneyAction): Result => {
  if (action.type === "fmStart") {
    if (state.phase !== "final") return wrongPhase("fm-start", "final", state.phase);
    const deck = state.fastMoneyDeck ?? [];
    if (deck.length === 0) return fail("no-fast-money", "this game has no Fast Money questions");
    const team = action.team ?? state.winner ?? undefined;
    if (team === undefined || !Number.isInteger(team) || team < 0 || team >= state.teams.length)
      return fail("bad-team", "pick the team that plays Fast Money", { team: String(team) });
    const fastMoney: FastMoneyState = { team, player: 0, entries: [0, 1].map(() => deck.map(() => null)) };
    const outcome: Outcome = { kind: "fm-start", team, questions: deck.length };
    return { ok: true, state: { ...state, phase: "fastmoney", fastMoney, lastOutcome: outcome }, outcome };
  }

  const fm = state.fastMoney;
  if (state.phase !== "fastmoney" || !fm) return wrongPhase(action.type === "fmNextPlayer" ? "fm-next-player" : "fm-answer", "fastmoney", state.phase);
  const deck = state.fastMoneyDeck ?? [];

  switch (action.type) {
    case "fmAnswer": {
      const bad = checkSlot(state, fm.player, action.question);
      if (bad) return bad;
      const current = fm.entries[fm.player]![action.question];
      if (current?.revealed) return fail("fm-locked", "that answer's points are already shown");
      const answer = action.answer.trim();
      const survey = deck[action.question]!;
      const slotIndex = answer ? matchFastMoney(survey, answer) : null;
      if (fm.player === 1 && answer) {
        const first = fm.entries[0]![action.question];
        const sameText = first && first.answer && normalizeAnswer(first.answer) === normalizeAnswer(answer);
        const sameSlot = first && first.slotIndex !== null && first.slotIndex === slotIndex;
        if (sameText || sameSlot) {
          const outcome: Outcome = { kind: "fm-duplicate", question: action.question, guess: answer };
          return { ok: true, state: { ...state, lastOutcome: outcome }, outcome };
        }
      }
      const next = setEntry(fm, fm.player, action.question, { answer, slotIndex, revealed: false });
      const outcome: Outcome = { kind: "fm-answer", player: fm.player, question: action.question, passed: !answer };
      return { ok: true, state: { ...state, fastMoney: next, lastOutcome: outcome }, outcome };
    }
    case "fmReveal": {
      const bad = checkSlot(state, action.player, action.question);
      if (bad) return bad;
      const entry = fm.entries[action.player]![action.question];
      if (!entry) return fail("fm-locked", "nothing recorded for that answer yet");
      if (entry.revealed) return fail("already-revealed", "already shown", { index: String(action.question) });
      const next = setEntry(fm, action.player, action.question, { ...entry, revealed: true });
      const total = totalOf(state, next);
      const outcome: Outcome = {
        kind: "fm-reveal",
        player: action.player,
        question: action.question,
        points: pointsOf(deck[action.question], { ...entry, revealed: true }),
        total,
        done: isDone(next),
        won: total >= FAST_MONEY_TARGET,
      };
      return { ok: true, state: { ...state, fastMoney: next, lastOutcome: outcome }, outcome };
    }
    case "fmJudge": {
      const bad = checkSlot(state, action.player, action.question);
      if (bad) return bad;
      const entry = fm.entries[action.player]![action.question];
      if (!entry) return fail("fm-locked", "nothing recorded for that answer yet");
      const survey = deck[action.question]!;
      const s = action.slotIndex;
      if (s !== null && (!Number.isInteger(s) || s < 0 || s >= survey.answers.length))
        return fail("bad-index", `slotIndex must be between 0 and ${survey.answers.length - 1}`, { index: String(s), max: String(survey.answers.length - 1) });
      const judged = { ...entry, slotIndex: s };
      const next = setEntry(fm, action.player, action.question, judged);
      const total = totalOf(state, next);
      const outcome: Outcome = { kind: "fm-judge", player: action.player, question: action.question, points: pointsOf(survey, { ...judged, revealed: true }), total };
      return { ok: true, state: { ...state, fastMoney: next, lastOutcome: outcome }, outcome };
    }
    case "fmNextPlayer": {
      if (fm.player !== 0) return fail("fm-locked", "the second player is already playing");
      const outcome: Outcome = { kind: "fm-player", player: 1 };
      return { ok: true, state: { ...state, fastMoney: { ...fm, player: 1 }, lastOutcome: outcome }, outcome };
    }
  }
};

/** The Fast Money part of the host view (null before the round starts). */
export const toFastMoneyView = (state: GameState): FastMoneyView | null => {
  const fm = state.fastMoney;
  if (!fm) return null;
  const deck = state.fastMoneyDeck ?? [];
  const total = totalOf(state, fm);
  return {
    team: fm.team,
    player: fm.player,
    total,
    target: FAST_MONEY_TARGET,
    coverFirst: fm.player === 1 && !fm.entries[1]!.some((e) => e?.revealed),
    done: isDone(fm),
    won: total >= FAST_MONEY_TARGET,
    seconds: FAST_MONEY_SECONDS,
    rows: deck.map((survey, q) => ({
      question: survey.question,
      answers: survey.answers.map((a) => ({ text: a.text, points: a.points })),
      entries: fm.entries.map((row) => {
        const e = row[q] ?? null;
        if (!e) return null;
        return {
          answer: e.answer,
          passed: !e.answer,
          revealed: e.revealed,
          slotIndex: e.slotIndex,
          points: e.slotIndex !== null ? (survey.answers[e.slotIndex]?.points ?? 0) : 0,
        };
      }),
    })),
  };
};
