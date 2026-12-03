import { describe, expect, it } from "vitest";
import { hiddenPoints, parseConfig, parseDeck } from "./feud";
import questions from "../deck/questions.json";
import config from "../deck/config.json";

describe("deck", () => {
  it("loads the curated deck", () => {
    const deck = parseDeck(questions);
    expect(deck.length).toBeGreaterThanOrEqual(10);
    for (const s of deck) {
      expect(s.answers.length).toBeGreaterThanOrEqual(4);
      expect(s.answers.length).toBeLessThanOrEqual(8);
      const pts = [...s.answers].sort((a, b) => b.points - a.points);
      expect(s.answers).toEqual(pts);
    }
  });

  it("loads the config", () => {
    const c = parseConfig(config);
    expect(c.title.pt.length).toBeGreaterThan(0);
  });

  it("rejects a malformed survey", () => {
    expect(() =>
      parseDeck({ surveys: [{ id: "x", question: { pt: "p", en: "p" }, answers: [{ text: { pt: "a", en: "a" }, points: 1 }] }] })
    ).toThrow();
  });
});

describe("hiddenPoints", () => {
  const s = parseDeck(questions)[0]!;
  it("sums only unrevealed answers", () => {
    expect(hiddenPoints(s, [])).toBe(s.answers.reduce((a, b) => a + b.points, 0));
    expect(hiddenPoints(s, [0])).toBe(hiddenPoints(s, []) - s.answers[0]!.points);
  });
});
