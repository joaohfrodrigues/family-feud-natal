/** Answer normalization and matching, shared by the main game and Fast Money. */
import type { Bilingual } from "./types";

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

/** Small words that should not decide a match ("a casa" ~ "Casa dos pais"). PT + EN. */
const FILLER = new Set([
  "a", "o", "as", "os", "um", "uma", "uns", "umas", "de", "do", "da", "dos", "das", "e", "em", "no", "na", "nos", "nas",
  "ao", "aos", "com", "para", "the", "an", "of", "and",
]);

/** Content words of a normalized string, with a trailing plural "s" dropped ("prendas" ~ "prenda"). */
const words = (normalized: string): Set<string> =>
  new Set(
    normalized
      .split(" ")
      .filter((w) => w && !FILLER.has(w))
      .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)),
  );

const subset = (a: Set<string>, b: Set<string>): boolean => a.size > 0 && [...a].every((w) => b.has(w));

/** Equality, or whole-word containment in either direction for guesses of MIN_CONTAINMENT+ chars, against both languages. */
export const answerMatches = (guess: string, text: Bilingual): boolean => {
  if (!guess) return false;
  const gw = words(guess);
  for (const lang of [text.pt, text.en]) {
    const n = normalizeAnswer(lang);
    if (!n) continue;
    if (n === guess) return true;
    if (Math.min(n.length, guess.length) < MIN_CONTAINMENT) continue;
    const aw = words(n);
    if (subset(gw, aw) || subset(aw, gw)) return true;
  }
  return false;
};

