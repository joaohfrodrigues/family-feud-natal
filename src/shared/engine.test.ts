import { describe, expect, it } from "vitest";
import { DECK } from "../deck";
import {
  apply,
  findMatch,
  forceReveal,
  guess,
  mulberry32,
  newGame,
  next,
  normalizeAnswer,
  steal,
  strike,
  uncover,
  toHostState,
  type ApplyResult,
} from "./engine";
import type { GameState, Outcome, Survey } from "./types";
import { MAX_STRIKES } from "./types";

// ---------- fixtures ----------

/** Two surveys, 4 answers each, already sorted by points descending. */
const fixture: Survey[] = [
  {
    id: "s1",
    question: { pt: "Pergunta um", en: "Question one" },
    answers: [
      { text: { pt: "Gato", en: "Cat" }, points: 40 },
      { text: { pt: "Cão", en: "Dog" }, points: 30 },
      { text: { pt: "Pão", en: "Bread" }, points: 20 },
      { text: { pt: "Sal", en: "Salt" }, points: 10 },
    ],
  },
  {
    id: "s2",
    question: { pt: "Pergunta dois", en: "Question two" },
    answers: [
      { text: { pt: "Vento", en: "Wind" }, points: 35 },
      { text: { pt: "Chuva", en: "Rain" }, points: 25 },
      { text: { pt: "Sol", en: "Sun" }, points: 20 },
      { text: { pt: "Neve", en: "Snow" }, points: 20 },
    ],
  },
];

/** A survey where one guess matches two hidden slots — the higher-points one must win. */
const overlap: Survey[] = [
  {
    id: "ov",
    question: { pt: "Comida", en: "Food" },
    answers: [
      { text: { pt: "Peru", en: "Turkey" }, points: 30 },
      { text: { pt: "Peru assado", en: "Roast turkey" }, points: 10 },
      { text: { pt: "Sal", en: "Salt" }, points: 5 },
      { text: { pt: "Pão", en: "Bread" }, points: 2 },
    ],
  },
];

const ok = (r: ApplyResult): { state: GameState; outcome: Outcome } => {
  if (!r.ok) throw new Error(`expected ok, got error: ${r.error.message}`);
  return r as { state: GameState; outcome: Outcome };
};

const start = (deck: Survey[] = fixture, opts: Partial<Parameters<typeof newGame>[1]> = {}) =>
  ok(newGame(deck, { id: "g1", ...opts }));

/** Play wrong answers until the steal phase opens. Returns the state in phase "steal". */
const strikeOut = (state: GameState, n = MAX_STRIKES): GameState => {
  let s = state;
  for (let i = 0; i < n; i++) s = ok(guess(s, `wrong-${i}`)).state;
  return s;
};

// ---------- normalization & matching ----------

describe("normalizeAnswer", () => {
  it("strips diacritics, punctuation, case and extra whitespace", () => {
    expect(normalizeAnswer("Filhós / Coscorões!!")).toBe("filhos coscoroes");
    expect(normalizeAnswer("  BACALHAU  ")).toBe("bacalhau");
    expect(normalizeAnswer("Pão de ló")).toBe("pao de lo");
    expect(normalizeAnswer("Roast   Turkey?")).toBe("roast turkey");
  });
});

describe("matching against the real deck (q01)", () => {
  it("bacalhau matches Bacalhau (slot 0)", () => {
    const { state } = start(DECK);
    const r = ok(guess(state, "bacalhau"));
    expect(r.outcome).toMatchObject({ kind: "match", slotIndex: 0, points: 42 });
  });

  it("peru matches Peru assado via containment (slot 1)", () => {
    const { state } = start(DECK);
    const r = ok(guess(state, "peru"));
    expect(r.outcome).toMatchObject({ kind: "match", slotIndex: 1, points: 25 });
  });

  it("filhos matches Filhós / Coscorões (slot 5)", () => {
    const { state } = start(DECK);
    const r = ok(guess(state, "filhos"));
    expect(r.outcome).toMatchObject({ kind: "match", slotIndex: 5, points: 4 });
  });

  it("matches the English text too (codfish / roast turkey)", () => {
    const { state } = start(DECK);
    const s1 = ok(guess(state, "codfish")).state;
    expect(ok(guess(state, "codfish")).outcome).toMatchObject({ kind: "match", slotIndex: 0 });
    expect(ok(guess(s1, "roast turkey")).outcome).toMatchObject({ kind: "match", slotIndex: 1 });
  });

  it("picks the highest-points slot among several matches", () => {
    const { state } = start(overlap);
    const r = ok(guess(state, "peru"));
    expect(r.outcome).toMatchObject({ kind: "match", slotIndex: 0, points: 30 });
    // the more specific answer still matches the remaining hidden slot
    const r2 = ok(guess(r.state, "peru assado"));
    expect(r2.outcome).toMatchObject({ kind: "match", slotIndex: 1, points: 10 });
  });

  it("findMatch reports duplicates of revealed slots", () => {
    const { state } = start(fixture);
    const s = ok(guess(state, "gato")).state; // reveals slot 0 ("Gato"/"Cat")
    const m = findMatch(s, "cat");
    expect(m).toEqual({ slotIndex: 0, duplicate: true });
    expect(findMatch(s, "zzz")).toBeNull();
  });

  it("rejects 1-2 char guesses as substrings (only exact matches count)", () => {
    const { state } = start(DECK);
    // "c" is a substring of "Polvo assado" but too short to count as containment
    expect(findMatch(state, "c")).toBeNull();
    expect(ok(guess(state, "c")).outcome).toMatchObject({ kind: "strike" });
    // "sa" is a substring of "Sal" (fixture) — also too short
    const { state: s2 } = start(fixture);
    expect(findMatch(s2, "sa")).toBeNull();
    // a 1-2 char EXACT answer still matches
    const short: Survey[] = [
      { id: "sh", question: { pt: "p", en: "q" }, answers: [
        { text: { pt: "Eu", en: "I" }, points: 50 },
        { text: { pt: "Tu", en: "You" }, points: 30 },
        { text: { pt: "Sal", en: "Salt" }, points: 10 },
        { text: { pt: "Pão", en: "Bread" }, points: 5 },
      ] },
    ];
    const { state: s3 } = start(short);
    expect(ok(guess(s3, "eu")).outcome).toMatchObject({ kind: "match", slotIndex: 0, points: 50 });
  });
});

// ---------- face-off, strikes, steal ----------

describe("face-off", () => {
  it("clearing the board ends the round immediately with no steal", () => {
    let { state } = start();
    expect(state.phase).toBe("faceoff");
    for (const a of ["gato", "cão", "pão", "sal"]) {
      const r = ok(guess(state, a));
      state = r.state;
      if (a !== "sal") expect(r.outcome.kind).toBe("match");
    }
    expect(state.phase).toBe("reveal");
    expect(state.roundWinner).toBe(0);
    expect(state.bank).toBe(100);
    expect(state.stealingTeam).toBeNull();
    expect(state.lastOutcome).toMatchObject({ kind: "round-end", cause: "board-clear", roundWinner: 0, bank: 100, slotIndex: 3 });
  });

  it("a duplicate guess is a strike, not a re-reveal", () => {
    let { state } = start();
    state = ok(guess(state, "gato")).state;
    const r = ok(guess(state, "GATO!"));
    expect(r.outcome).toMatchObject({ kind: "strike", reason: "duplicate", strikes: 1 });
    expect(state.revealed).toHaveLength(1);
    expect(state.bank).toBe(40);
    expect(r.state.phase).toBe("faceoff");
  });

  it("three strikes open the steal phase for the other team", () => {
    const s = strikeOut(start().state);
    expect(s.phase).toBe("steal");
    expect(s.stealingTeam).toBe(1);
    expect(s.teams[0]!.strikes).toBe(MAX_STRIKES);
    expect(s.lastOutcome).toMatchObject({ kind: "strike", strikes: MAX_STRIKES, reason: "no-match" });
  });

  it("a successful steal gives the whole bank to the stealing team", () => {
    let s = start().state;
    s = ok(guess(s, "gato")).state; // bank 40 for team 0
    s = strikeOut(s, MAX_STRIKES - 1); // strikes 1..2, still faceoff
    const s3 = ok(guess(s, "wrong-again")).state; // 3rd strike -> steal
    expect(s3.phase).toBe("steal");
    const r = ok(steal(s3, "dog")); // "Cão"/"Dog" is hidden -> steal success
    expect(r.outcome).toMatchObject({ kind: "round-end", cause: "steal-success", roundWinner: 1, slotIndex: 1, bank: 70 });
    expect(r.state.phase).toBe("reveal");
    expect(r.state.roundWinner).toBe(1);
    expect(r.state.bank).toBe(70); // bank 40 + stolen answer's 30 points
  });

  it("a failed steal keeps the round (and bank) for the active team", () => {
    const s = strikeOut(start().state);
    const r = ok(steal(s, "not on the board"));
    expect(r.outcome).toMatchObject({ kind: "round-end", cause: "steal-fail", roundWinner: 0, bank: 0 });
    expect(r.state.phase).toBe("reveal");
    expect(r.state.roundWinner).toBe(0);
  });

  it("a steal answer that only repeats a revealed slot does not steal", () => {
    let s = start().state;
    s = ok(guess(s, "gato")).state; // revealed slot 0, bank 40
    s = strikeOut(s); // 3 strikes -> steal
    const r = ok(steal(s, "cat")); // matches only the revealed slot -> fail
    expect(r.outcome).toMatchObject({ kind: "round-end", cause: "steal-fail", roundWinner: 0, bank: 40 });
  });
});

// ---------- next(): banking, alternation, deck advance, final ----------

describe("next()", () => {
  it("banks the round to the roundWinner, alternates the active team, resets the board", () => {
    let s = start().state;
    for (const a of ["gato", "cão", "pão", "sal"]) s = ok(guess(s, a)).state; // team 0 clears, bank 100
    const r = ok(next(s));
    expect(r.outcome).toMatchObject({ kind: "advance", surveyIndex: 1, activeTeam: 1, roundsPlayed: 1 });
    expect(r.state.phase).toBe("faceoff");
    expect(r.state.teams[0]!.score).toBe(100);
    expect(r.state.teams[1]!.score).toBe(0);
    expect(r.state.activeTeam).toBe(1);
    expect(r.state.surveyIndex).toBe(1);
    expect(r.state.bank).toBe(0);
    expect(r.state.revealed).toEqual([]);
    expect(r.state.teams.every((t) => t.strikes === 0)).toBe(true);
    expect(r.state.roundWinner).toBeNull();
  });

  it("banks a stolen round to the stealing team", () => {
    const r = ok(steal(strikeOut(start().state), "dog")); // team 1 steals "Cão" (30 pts)
    expect(r.state.roundWinner).toBe(1);
    const n = ok(next(r.state));
    expect(n.state.teams[1]!.score).toBe(30);
    expect(n.state.teams[0]!.score).toBe(0);
    expect(n.state.activeTeam).toBe(1);
  });

  it("reaches the final phase after the last survey and declares the higher score the winner", () => {
    let s = start().state;
    // round 1: team 0 clears s1 (bank 100)
    for (const a of ["gato", "cão", "pão", "sal"]) s = ok(guess(s, a)).state;
    s = ok(next(s)).state;
    // round 2: team 1 strikes out, team 0 steals "vento" (35)
    s = strikeOut(s);
    s = ok(steal(s, "vento")).state;
    expect(s.roundWinner).toBe(0);
    const r = ok(next(s)); // last survey done -> final
    expect(r.outcome).toMatchObject({ kind: "game-end", winner: 0, tie: false, scores: [135, 0] });
    expect(r.state.phase).toBe("final");
    expect(r.state.winner).toBe(0);
    expect(r.state.roundsPlayed).toBe(2);
  });

  it("declares a draw (winner null, tie true) when scores are equal after the deck", () => {
    let s = start().state;
    for (const a of ["gato", "cão", "pão", "sal"]) s = ok(guess(s, a)).state; // team 0: 100
    s = ok(next(s)).state; // team 1 active on s2 (total 100)
    for (const a of ["vento", "chuva", "sol", "neve"]) s = ok(guess(s, a)).state; // team 1 clears: bank 100
    const r = ok(next(s));
    expect(r.state.phase).toBe("final");
    expect(r.outcome).toMatchObject({ kind: "game-end", winner: null, tie: true, scores: [100, 100] });
    expect(r.state.winner).toBeNull();
    expect(r.state.tie).toBe(true);
  });

  it("ends early when the optional targetScore is reached", () => {
    let s = start(fixture, { targetScore: 50 }).state;
    for (const a of ["gato", "cão", "pão", "sal"]) s = ok(guess(s, a)).state; // bank 100 >= 50
    const r = ok(next(s));
    expect(r.state.phase).toBe("final");
    expect(r.state.winner).toBe(0);
    expect(r.state.surveyIndex).toBe(0); // deck not exhausted, stopped by target
  });
});

// ---------- forceReveal (host judging override) ----------

describe("forceReveal", () => {
  it("reveals a slot and banks its points without a guess", () => {
    const { state } = start();
    const r = ok(forceReveal(state, 2));
    expect(r.outcome).toMatchObject({ kind: "force-reveal", slotIndex: 2, points: 20, bank: 20 });
    expect(r.state.revealed).toEqual([2]);
    expect(r.state.phase).toBe("faceoff");
  });

  it("can complete the board and end the round for the active team", () => {
    let s = start().state;
    s = ok(forceReveal(s, 0)).state;
    s = ok(forceReveal(s, 1)).state;
    s = ok(forceReveal(s, 2)).state;
    const r = ok(forceReveal(s, 3));
    expect(r.outcome).toMatchObject({ kind: "round-end", cause: "force-reveal", roundWinner: 0, bank: 100, slotIndex: 3 });
    expect(r.state.phase).toBe("reveal");
  });

  it("rejects out-of-range and already-revealed slots", () => {
    const { state } = start();
    expect(forceReveal(state, 99).ok).toBe(false);
    expect(forceReveal(state, -1).ok).toBe(false);
    const s = ok(forceReveal(state, 1)).state;
    const dup = forceReveal(s, 1);
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.error.code).toBe("already-revealed");
      expect(dup.error.message).toMatch(/already revealed/);
    }
  });
});

// ---------- invalid actions ----------

describe("invalid actions are rejected", () => {
  it("rejects phase-mismatched actions", () => {
    const { state } = start();
    expect(steal(state, "dog").ok).toBe(false); // steal only in "steal"
    expect(next(state).ok).toBe(false); // next only in "reveal"
    expect(forceReveal(state, 0).ok).toBe(true); // forceReveal allowed in faceoff
    const s = strikeOut(state);
    expect(guess(s, "gato").ok).toBe(false); // guess only in "faceoff"
    const r = ok(steal(s, "dog"));
    expect(next(r.state).ok).toBe(true); // next in "reveal"
    expect(guess(r.state, "gato").ok).toBe(false); // no guess in "reveal"
  });

  it("rejects empty answers and a second newGame", () => {
    const { state } = start();
    expect(guess(state, "   ").ok).toBe(false);
    expect(apply(state, { type: "newGame", id: "x", deck: fixture }).ok).toBe(false);
    expect(newGame([], { id: "x" }).ok).toBe(false); // empty deck
    expect(newGame(fixture, { id: "x", teamNames: ["only one"] }).ok).toBe(false);
  });

  it("rejects next() in final", () => {
    let s = start(fixture, { targetScore: 1 }).state;
    for (const a of ["gato", "cão", "pão", "sal"]) s = ok(guess(s, a)).state;
    const fin = ok(next(s)).state;
    expect(fin.phase).toBe("final");
    expect(next(fin).ok).toBe(false);
  });

  it("returns stable error codes + params for the UI to localize", () => {
    const { state } = start();
    const r = next(state); // next only in "reveal"
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("wrong-phase");
      expect(r.error.params).toMatchObject({ action: "next", allowed: "reveal", now: "faceoff" });
      expect(typeof r.error.message).toBe("string"); // English debug text, not for the UI
    }
    const g = guess(state, "   ");
    if (!g.ok) expect(g.error.code).toBe("empty-answer");
    const ng = apply(state, { type: "newGame", id: "x", deck: fixture });
    if (!ng.ok) expect(ng.error.code).toBe("not-first-action");
    const noGame = guess(undefined as unknown as GameState, "gato");
    if (!noGame.ok) expect(noGame.error.code).toBe("no-game");
  });
});

// ---------- determinism / injected RNG ----------

describe("seeded RNG", () => {
  it("shuffles the deck deterministically when an rng is injected", () => {
    const a = start(DECK, { rng: mulberry32(42) }).state;
    const b = start(DECK, { rng: mulberry32(42) }).state;
    expect(a.deck.map((s) => s.id)).toEqual(b.deck.map((s) => s.id));
    const c = start(DECK).state; // no rng -> deck order preserved
    expect(c.deck.map((s) => s.id)).toEqual(DECK.map((s) => s.id));
  });
});

// ---------- host view ----------

describe("toHostState", () => {
  it("matches the GET /api/game/:id contract exactly", () => {
    let s = start().state;
    s = ok(guess(s, "gato")).state;
    s = ok(guess(s, "nope")).state;
    const view = toHostState(s);
    expect(Object.keys(view).sort()).toEqual(
      [
        "id",
        "phase",
        "surveyIndex",
        "totalSurveys",
        "question",
        "slots",
        "strikes",
        "maxStrikes",
        "bank",
        "teams",
        "activeTeam",
        "stealingTeam",
        "roundWinner",
        "lastOutcome",
        "roundsPlayed",
        "winner",
        "canUndo",
        "fastMoneyQuestions",
        "fastMoney",
      ].sort(),
    );
    expect(view).toMatchObject({
      id: "g1",
      phase: "faceoff",
      surveyIndex: 0,
      totalSurveys: 2,
      question: { pt: "Pergunta um", en: "Question one" },
      strikes: 1,
      maxStrikes: MAX_STRIKES,
      bank: 40,
      activeTeam: 0,
      stealingTeam: null,
      roundWinner: null,
      roundsPlayed: 0,
      winner: null,
    });
    expect(view.slots).toHaveLength(4);
    expect(view.slots[0]).toEqual({ index: 0, revealed: true, scored: true, text: { pt: "Gato", en: "Cat" }, points: 40 });
    expect(view.slots[1]!.revealed).toBe(false);
    expect(view.teams).toEqual([
      { id: "team-0", name: "Equipa 1", score: 0 },
      { id: "team-1", name: "Equipa 2", score: 0 },
    ]);
    expect(view.lastOutcome).toMatchObject({ kind: "strike", strikes: 1 });
  });

  it("uses custom team names", () => {
    const view = toHostState(start(fixture, { teamNames: ["Rodrigues", "Silva"] }).state);
    expect(view.teams.map((t) => t.name)).toEqual(["Rodrigues", "Silva"]);
  });
});

// ---------- added after the PR 1 review ----------

describe("whole-word matching", () => {
  const words: Survey[] = [
    {
      id: "w",
      question: { pt: "Diz algo", en: "Name something" },
      answers: [
        { text: { pt: "Prato", en: "Plate" }, points: 40 },
        { text: { pt: "Casa dos pais", en: "Parents' house" }, points: 30 },
        { text: { pt: "Prendas", en: "Presents" }, points: 20 },
        { text: { pt: "Papel de embrulho", en: "Wrapping paper" }, points: 10 },
      ],
    },
  ];

  it("does not match a word hidden inside another word", () => {
    const { state } = start(words);
    expect(findMatch(state, "rato")).toBeNull(); // inside "prato"
    expect(findMatch(state, "pai")).toEqual({ slotIndex: 1, duplicate: false }); // "pais" minus plural s
  });

  it("ignores articles and plural s", () => {
    const { state } = start(words);
    expect(findMatch(state, "a casa")).toEqual({ slotIndex: 1, duplicate: false });
    expect(findMatch(state, "uma prenda")).toEqual({ slotIndex: 2, duplicate: false });
    expect(findMatch(state, "o papel")).toEqual({ slotIndex: 3, duplicate: false });
  });

  it("matches a longer sentence that contains the answer", () => {
    const { state } = start(words);
    expect(findMatch(state, "o papel de embrulho todo rasgado")).toEqual({ slotIndex: 3, duplicate: false });
  });
});

describe("host strike", () => {
  it("adds a strike in the face-off and opens the steal at the third", () => {
    let s = start().state;
    const r = ok(strike(s));
    expect(r.outcome).toMatchObject({ kind: "strike", reason: "host", strikes: 1 });
    s = ok(strike(ok(strike(r.state)).state)).state;
    expect(s.phase).toBe("steal");
    expect(s.stealingTeam).toBe(1);
  });

  it("is a failed steal in the steal phase", () => {
    let s = ok(guess(start().state, "gato")).state;
    s = strikeOut(s);
    const r = ok(strike(s));
    expect(r.outcome).toMatchObject({ kind: "round-end", cause: "steal-fail", roundWinner: 0, bank: 40 });
  });

  it("is rejected after the round", () => {
    const s = ok(forceReveal(ok(forceReveal(ok(forceReveal(ok(forceReveal(start().state, 0)).state, 1)).state, 2)).state, 3)).state;
    expect(s.phase).toBe("reveal");
    const r = strike(s);
    expect(r.ok).toBe(false);
  });
});

describe("uncover after the round", () => {
  const roundOver = (): GameState => strikeOut(ok(guess(start().state, "gato")).state, MAX_STRIKES);

  it("shows the answers nobody found without scoring them", () => {
    const s = ok(steal(roundOver(), "nada")).state; // steal fails, team 0 keeps 40
    const one = ok(uncover(s, 2));
    expect(one.outcome).toEqual({ kind: "uncover", slots: [2] });
    expect(one.state.bank).toBe(40);
    expect(one.state.lastOutcome).toMatchObject({ kind: "round-end" }); // banner stays
    const view = toHostState(one.state);
    expect(view.slots[2]).toMatchObject({ revealed: true, scored: false });
    const all = ok(uncover(one.state));
    expect(all.outcome).toEqual({ kind: "uncover", slots: [1, 3] });
    expect(toHostState(all.state).slots.every((x) => x.revealed)).toBe(true);
    // the bank still only holds what was found, and next() clears the board
    const n = ok(next(all.state)).state;
    expect(n.teams[0]!.score).toBe(40);
    expect(n.uncovered).toEqual([]);
  });

  it("is only allowed once the round is over", () => {
    const r = uncover(start().state, 1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("wrong-phase");
  });

  it("rejects a slot that is already visible", () => {
    const s = ok(steal(roundOver(), "nada")).state;
    const r = uncover(s, 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("already-revealed");
  });
});

describe("rounds", () => {
  it("plays only the requested number of surveys", () => {
    const { state } = start(DECK, { rounds: 3, rng: mulberry32(7) });
    expect(state.deck).toHaveLength(3);
    expect(toHostState(state).totalSurveys).toBe(3);
  });

  it("rejects a non-positive rounds value", () => {
    const r = newGame(fixture, { id: "g", rounds: 0 });
    expect(r.ok).toBe(false);
  });
});
