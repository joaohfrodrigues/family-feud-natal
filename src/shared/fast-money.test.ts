import { describe, expect, it } from "vitest";
import { FAST_MONEY_DECK } from "../deck";
import { apply, newGame, next, strike, toHostState, type Action, type ApplyResult } from "./engine";
import type { GameState, Outcome, Survey } from "./types";
import { FAST_MONEY_QUESTIONS, FAST_MONEY_TARGET } from "./types";

const ok = (r: ApplyResult): { state: GameState; outcome: Outcome } => {
  if (!r.ok) throw new Error(`expected ok, got error: ${r.error.message}`);
  return r as { state: GameState; outcome: Outcome };
};
const err = (r: ApplyResult): string => {
  if (r.ok) throw new Error("expected an error");
  return r.error.code;
};
const act = (s: GameState, a: Action) => apply(s, a);

const main: Survey[] = [
  {
    id: "m1",
    question: { pt: "Pergunta", en: "Question" },
    answers: [
      { text: { pt: "Gato", en: "Cat" }, points: 40 },
      { text: { pt: "Cão", en: "Dog" }, points: 30 },
      { text: { pt: "Pão", en: "Bread" }, points: 20 },
      { text: { pt: "Sal", en: "Salt" }, points: 10 },
    ],
  },
];

const fm = (id: string, top: number): Survey => ({
  id,
  question: { pt: `Pergunta ${id}`, en: `Question ${id}` },
  answers: [
    { text: { pt: "Bolas", en: "Baubles" }, points: top },
    { text: { pt: "Luzes", en: "Lights" }, points: 20 },
    { text: { pt: "Estrela", en: "Star" }, points: 10 },
    { text: { pt: "Fitas", en: "Tinsel" }, points: 5 },
  ],
});
const fmDeck = [fm("f1", 50), fm("f2", 50), fm("f3", 50), fm("f4", 50), fm("f5", 50), fm("f6", 50)];

/** A finished main game won by team 0 (it guessed one answer, team 1 struck out of the steal). */
const finished = (fastMoney: Survey[] = fmDeck): GameState => {
  let s = ok(newGame(main, { id: "g", fastMoney })).state;
  s = ok(apply(s, { type: "guess", answer: "gato" })).state;
  for (let i = 0; i < 3; i++) s = ok(strike(s)).state; // 3 strikes -> steal
  s = ok(strike(s)).state; // failed steal -> team 0 keeps the round
  s = ok(next(s)).state; // deck done -> final
  expect(s.phase).toBe("final");
  expect(s.winner).toBe(0);
  return s;
};

const started = () => ok(act(finished(), { type: "fmStart" })).state;

describe("Fast Money: start", () => {
  it("keeps five questions per game", () => {
    const s = finished();
    expect(s.fastMoneyDeck).toHaveLength(FAST_MONEY_QUESTIONS);
    expect(toHostState(s).fastMoneyQuestions).toBe(5);
    expect(toHostState(s).fastMoney).toBeNull();
  });

  it("opens for the winner by default", () => {
    const r = ok(act(finished(), { type: "fmStart" }));
    expect(r.state.phase).toBe("fastmoney");
    expect(r.outcome).toMatchObject({ kind: "fm-start", team: 0, questions: 5 });
    const view = toHostState(r.state).fastMoney!;
    expect(view).toMatchObject({ team: 0, player: 0, total: 0, target: FAST_MONEY_TARGET, done: false, won: false });
    expect(view.rows).toHaveLength(5);
    expect(view.rows[0]!.entries).toEqual([null, null]);
  });

  it("lets the host pick the team", () => {
    expect(ok(act(finished(), { type: "fmStart", team: 1 })).state.fastMoney!.team).toBe(1);
    expect(err(act(finished(), { type: "fmStart", team: 5 }))).toBe("bad-team");
  });

  it("is only allowed once the game is over", () => {
    const s = ok(newGame(main, { id: "g", fastMoney: fmDeck })).state;
    expect(err(act(s, { type: "fmStart" }))).toBe("wrong-phase");
  });

  it("needs Fast Money questions", () => {
    expect(err(act(finished([]), { type: "fmStart" }))).toBe("no-fast-money");
  });
});

describe("Fast Money: answers", () => {
  it("auto-matches and keeps the points hidden until revealed", () => {
    let s = started();
    const r = ok(act(s, { type: "fmAnswer", question: 0, answer: "luzes" }));
    expect(r.outcome).toMatchObject({ kind: "fm-answer", player: 0, question: 0, passed: false });
    s = r.state;
    let e = toHostState(s).fastMoney!.rows[0]!.entries[0]!;
    expect(e).toMatchObject({ answer: "luzes", slotIndex: 1, revealed: false, points: 20 });
    expect(toHostState(s).fastMoney!.total).toBe(0);
    s = ok(act(s, { type: "fmReveal", player: 0, question: 0 })).state;
    e = toHostState(s).fastMoney!.rows[0]!.entries[0]!;
    expect(e.revealed).toBe(true);
    expect(toHostState(s).fastMoney!.total).toBe(20);
  });

  it("records a pass as an empty answer worth nothing", () => {
    let s = ok(act(started(), { type: "fmAnswer", question: 2, answer: "  " })).state;
    s = ok(act(s, { type: "fmReveal", player: 0, question: 2 })).state;
    expect(toHostState(s).fastMoney!.rows[2]!.entries[0]).toMatchObject({ passed: true, slotIndex: null, points: 0 });
  });

  it("lets the host change an answer until its points are shown", () => {
    let s = ok(act(started(), { type: "fmAnswer", question: 0, answer: "nada" })).state;
    s = ok(act(s, { type: "fmAnswer", question: 0, answer: "estrela" })).state;
    expect(s.fastMoney!.entries[0]![0]).toMatchObject({ answer: "estrela", slotIndex: 2 });
    s = ok(act(s, { type: "fmReveal", player: 0, question: 0 })).state;
    expect(err(act(s, { type: "fmAnswer", question: 0, answer: "bolas" }))).toBe("fm-locked");
    expect(err(act(s, { type: "fmReveal", player: 0, question: 0 }))).toBe("already-revealed");
  });

  it("rejects revealing an answer nobody gave", () => {
    expect(err(act(started(), { type: "fmReveal", player: 0, question: 1 }))).toBe("fm-locked");
    expect(err(act(started(), { type: "fmAnswer", question: 9, answer: "x" }))).toBe("bad-index");
  });

  it("lets the host judge an unmatched answer", () => {
    let s = ok(act(started(), { type: "fmAnswer", question: 0, answer: "enfeites brilhantes" })).state;
    expect(s.fastMoney!.entries[0]![0]!.slotIndex).toBeNull();
    s = ok(act(s, { type: "fmReveal", player: 0, question: 0 })).state;
    const r = ok(act(s, { type: "fmJudge", player: 0, question: 0, slotIndex: 3 }));
    expect(r.outcome).toMatchObject({ kind: "fm-judge", points: 5, total: 5 });
    s = ok(act(r.state, { type: "fmJudge", player: 0, question: 0, slotIndex: null })).state;
    expect(toHostState(s).fastMoney!.total).toBe(0);
  });
});

describe("Fast Money: second player", () => {
  const p2 = () => {
    let s = started();
    for (let q = 0; q < 5; q++) s = ok(act(s, { type: "fmAnswer", question: q, answer: "bolas" })).state;
    for (let q = 0; q < 5; q++) s = ok(act(s, { type: "fmReveal", player: 0, question: q })).state;
    return ok(act(s, { type: "fmNextPlayer" })).state;
  };

  it("covers player 1's answers until player 2's first reveal", () => {
    let s = p2();
    expect(toHostState(s).fastMoney).toMatchObject({ player: 1, coverFirst: true, total: 250 });
    s = ok(act(s, { type: "fmAnswer", question: 0, answer: "luzes" })).state;
    expect(toHostState(s).fastMoney!.coverFirst).toBe(true);
    s = ok(act(s, { type: "fmReveal", player: 1, question: 0 })).state;
    expect(toHostState(s).fastMoney!.coverFirst).toBe(false);
  });

  it("buzzes a repeat of player 1's answer without recording it", () => {
    const s = p2();
    const r = ok(act(s, { type: "fmAnswer", question: 0, answer: "baubles" }));
    expect(r.outcome).toMatchObject({ kind: "fm-duplicate", question: 0 });
    expect(r.state.fastMoney!.entries[1]![0]).toBeNull();
  });

  it("finishes and wins at 200 points", () => {
    let s = p2();
    for (let q = 0; q < 5; q++) s = ok(act(s, { type: "fmAnswer", question: q, answer: q === 4 ? "" : "luzes" })).state;
    let last: Outcome | null = null;
    for (let q = 0; q < 5; q++) {
      const r = ok(act(s, { type: "fmReveal", player: 1, question: q }));
      s = r.state;
      last = r.outcome;
    }
    expect(last).toMatchObject({ kind: "fm-reveal", total: 330, done: true, won: true });
    expect(toHostState(s).fastMoney).toMatchObject({ done: true, won: true });
  });

  it("only hands over once", () => {
    expect(err(act(p2(), { type: "fmNextPlayer" }))).toBe("fm-locked");
  });
});

describe("Fast Money deck file", () => {
  it("has at least five valid questions", () => {
    expect(FAST_MONEY_DECK.length).toBeGreaterThanOrEqual(FAST_MONEY_QUESTIONS);
  });
});
