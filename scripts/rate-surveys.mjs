#!/usr/bin/env node
/**
 * rate-surveys.mjs — scores every survey in src/deck/questions.json 0-5 and
 * splits the deck into kept (3-5) vs discarded (0-2).
 *
 * Rubric (agreed with the host — family Christmas day in Portugal, Família
 * Rodrigues, mostly adults, PT-only UI):
 *
 *   Hard filter (not scored): the survey must be a REAL surveyed question,
 *   i.e. its EN text appears in the source CSV
 *   (".source/Family Feud Question Database - 6 Answers.csv"). Hand-written /
 *   test entries (q01-q16 and stragglers) are discarded unconditionally.
 *
 *   Score = theme(0-2) + cleanPt(1) + distinct(1) + plausible(1), clamped to 5.
 *     theme 2 = on-theme for a PT family Christmas (Natal / Portugal / family /
 *               everyday life); 1 = generic-but-harmless fun (caps the survey
 *               at 4); 0 = US pop-culture / odd premise.
 *     cleanPt = the Portuguese players actually see is natural and error-free.
 *     distinct = no near-duplicate answers on the same board.
 *     plausible = answers are things this family could really say.
 *
 *   0-2 -> discarded. Top 3 + a sample of every cluster are printed for review.
 *
 * Outputs (questions.json itself is NEVER modified):
 *   src/deck/questions.scored.json     every survey: score + checks + reasons
 *   src/deck/questions.discarded.json  only 0-2, full data + score + reasons
 *
 * Usage: node scripts/rate-surveys.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DECK_PATH = path.join(root, "src/deck/questions.json");
const CSV_PATH = path.join(root, ".source/Family Feud Question Database - 6 Answers.csv");
const SCORED_PATH = path.join(root, "src/deck/questions.scored.json");
const DISCARDED_PATH = path.join(root, "src/deck/questions.discarded.json");

// ---------- helpers ----------

const norm = (s) =>
  (s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

const tokens = (s) => norm(s).split(" ").filter(Boolean);

// word-boundary keyword matcher (plural-tolerant) so "neve" doesn't match "never"
const kwRegex = (kw) => new RegExp(`(^|\\s)${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?(\\s|$)`);
const hitsAny = (blob, list) => list.some((k) => kwRegex(norm(k)).test(" " + blob + " "));

const jaccard = (a, b) => {
  const A = new Set(tokens(a)), B = new Set(tokens(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
};

// ---------- provenance ----------

const csvRaw = fs.readFileSync(CSV_PATH, "utf8");
const isSurveyed = (en) => csvRaw.includes(en);

// ---------- theme ----------

// On-theme for a Portuguese family Christmas: Natal, Portugal, family life.
const THEME2 = [
  "natal", "christmas", "xmas", "santa", "pai natal", "presépio", "presepio", "consoada",
  "ano novo", "família", "familia", "family", "avó", "avo", "avô", "avô", "grandma", "grandpa",
  "grandparent", "portugal", "português", "portuguesa", "portugues", "bacalhau", "missa",
  "december", "dezembro", "holiday", "holidays", "new year", "reindeer", "rena", "renas",
  "elves", "duende", "snow", "neve", "winter", "inverno",
  "christmas eve", "véspera", "vespera", "natalício", "menino jesus", "papai noel",
];
// US pop-culture / odd premises / US-centric -> theme 0.
const THEME0_CELEB = [
  "goldie hawn", "kurt russell", "kate hudson", "barbie", "tarzan",
  "james bond", "superman", "mary poppins", "nancy drew", "incredible hulk",
  "donald trump", "elvis", "mickey mouse",
];
const THEME0_ODD = [
  "turning into a cat", "turned into a dolphin", "magic carpet", "50 foot woman", "50-foot",
  "cartoon character", "fairy tale", "fairy tales", "bible", "noah", "ark",
  "time 10,000 years", "back in time", "stranded on a tropical island", "impatient",
  "impersonate", "spy", "secret santa", "dentist", "wedding night", "itch",
];
const THEME0_US = [
  "thanksgiving", "american", "americans", "usa", "u.s.", "english", "british", "cowboy",
  " kentucky fried", "kfc", "coca-cola", "coke", "pepsi", "mcdonald", "walmart", "disney",
  "hollywood", "oscar", "emmy", "nfl", "nba", "super bowl", "black friday",
];

function themeScore(survey) {
  const blob = norm(survey.question.pt + " " + survey.question.en + " " +
    survey.answers.map((a) => a.text.pt + " " + a.text.en).join(" "));
  // on-theme wins first: a Christmas/Natal/family question is never pop-culture
  if (hitsAny(blob, THEME2)) return 2;
  // generic celebrity/brand questions: "associated with X", "famous <person>", or
  // two consecutive capitalized words in a sentence-case EN question (a person /
  // brand name like "Goldie Hawn"; this CSV is Title Case, so skip that case)
  const enQ = survey.question.en;
  const words = enQ.split(/\s+/).filter(Boolean);
  const titleCased = words.length > 0 && words.filter((w) => /^[A-Z]/.test(w)).length / words.length > 0.5;
  const namePair = !titleCased && /\b[A-Z][a-z]+ [A-Z][a-z]+\b/.test(enQ);
  if (/associated with/i.test(enQ) || /famous (doctor|actor|actress|singer|person|man|woman)/i.test(enQ) || namePair) {
    return 0;
  }
  if (hitsAny(blob, THEME0_US) || hitsAny(blob, THEME0_CELEB) || hitsAny(blob, THEME0_ODD)) return 0;
  return 1;
}

// ---------- clean PT ----------

// English function words that should never appear inside the PT text the
// players read (their presence = untranslated or machine-garbled PT).
// English words that never occur as standalone tokens in Portuguese — their
// presence in a PT field means untranslated / machine-garbled text. Short
// ambiguous tokens ("me", "a", "as", "to"…) are deliberately excluded: they are
// valid Portuguese words.
const EN_STOPWORDS = new Set([
  "the", "and", "you", "your", "yours", "name", "something", "someone", "somebody",
  "what", "that", "this", "with", "from", "have", "has", "had", "would", "could",
  "might", "tell", "they", "them", "their", "when", "where", "which", "who", "how",
  "why", "but", "not", "get", "got", "was", "were", "are", "all", "any", "for",
  "people", "person", "thing", "things", "way", "day", "new",
]);

function ptProblems(survey) {
  const problems = [];
  const fields = [survey.question, ...survey.answers.map((a) => a.text)];
  for (const f of fields) {
    const pt = f.pt ?? "";
    if (!pt.trim()) { problems.push("empty PT text"); continue; }
    if (/\s{2,}|^\s|\s$/.test(pt)) problems.push(`whitespace artifact in PT "${pt}"`);
    if (/[“”‘’]|\.\./.test(pt)) problems.push(`odd punctuation in PT "${pt}"`);
    const bad = tokens(pt).filter((t) => EN_STOPWORDS.has(t));
    if (bad.length) problems.push(`English words leaking into PT "${pt}" (${bad.slice(0, 3).join(", ")})`);
  }
  // parenthetical "(X is not an answer)" instructions are clunky on the host board
  if (/\([^)]*(not an answer|be more specific|numeric only)/i.test(survey.question.pt))
    problems.push("parenthetical exclusion left in PT question");
  return problems;
}

// ---------- distinct answers ----------

// small synonym clusters seen in this deck: answers from the same cluster on
// one board are near-duplicates for game purposes
const SYNONYM_GROUPS = [
  ["tigre", "leao", "jaguar", "leopardo", "pantera", "guepardo", "chita"],
];

function distinctProblems(survey) {
  const problems = [];
  const answers = survey.answers;
  for (let i = 0; i < answers.length; i++) {
    for (let j = i + 1; j < answers.length; j++) {
      const a = answers[i], b = answers[j];
      if (norm(a.text.pt) === norm(b.text.pt) || norm(a.text.en) === norm(b.text.en)) {
        problems.push(`duplicate answers "${a.text.pt}" / "${b.text.pt}"`);
        continue;
      }
      const sim = Math.max(jaccard(a.text.pt, b.text.pt), jaccard(a.text.en, b.text.en));
      if (sim >= 0.75) { problems.push(`near-duplicate answers "${a.text.pt}" ~ "${b.text.pt}" (sim ${sim.toFixed(2)})`); continue; }
      const ta = new Set(tokens(a.text.pt)), tb = new Set(tokens(b.text.pt));
      const smaller = ta.size <= tb.size ? ta : tb, bigger = ta.size <= tb.size ? tb : ta;
      if (smaller.size >= 2 && [...smaller].every((t) => bigger.has(t)) && smaller.size < bigger.size)
        problems.push(`subset answers "${a.text.pt}" ⊂ "${b.text.pt}"`);
    }
  }
  for (const group of SYNONYM_GROUPS) {
    const blobOf = (a) => " " + norm(a.text.pt) + " " + norm(a.text.en) + " ";
    const hits = answers.filter((a) => group.some((g) => kwRegex(g).test(blobOf(a))));
    if (hits.length >= 2) problems.push(`same-category answers: ${hits.map((h) => h.text.pt).join(" / ")}`);
  }
  return problems;
}

// ---------- plausible answers ----------

function plausibleProblems(survey) {
  const problems = [];
  for (const a of survey.answers) {
    const pt = (a.text.pt ?? "").trim();
    if (!pt) { problems.push("empty answer"); continue; }
    if (pt.length > 60) problems.push(`implausibly long answer "${pt.slice(0, 50)}…"`);
    if (/[,]{2,}|\d{3,}/.test(pt)) problems.push(`data artifact in answer "${pt}"`);
    // answer made of English (untranslated) — players see PT only
    const en = tokens(pt).filter((t) => EN_STOPWORDS.has(t));
    if (en.length >= 2) problems.push(`answer not really translated: "${pt}"`);
  }
  return problems;
}

// ---------- scoring ----------

function scoreSurvey(survey) {
  const reasons = [];
  const surveyed = isSurveyed(survey.question.en);
  if (!surveyed) reasons.push("NOT A REAL SURVEY: EN question not in source CSV (test/hand-written entry)");

  const theme = themeScore(survey);
  if (theme === 0) reasons.push("theme: US pop-culture / odd premise (0/2)");
  else if (theme === 1) reasons.push("theme: generic-but-harmless fun (1/2) — caps score at 4");

  const ptIssues = ptProblems(survey);
  const cleanPt = ptIssues.length === 0;
  if (!cleanPt) reasons.push("PT quality: " + ptIssues.join("; "));

  const distinctIssues = distinctProblems(survey);
  const distinct = distinctIssues.length === 0;
  if (!distinct) reasons.push("answers not distinct: " + distinctIssues.join("; "));

  const plausibleIssues = plausibleProblems(survey);
  const plausible = plausibleIssues.length === 0;
  if (!plausible) reasons.push("plausibility: " + plausibleIssues.join("; "));

  let score = theme + (cleanPt ? 1 : 0) + (distinct ? 1 : 0) + (plausible ? 1 : 0);
  if (!surveyed) score = Math.min(score, 1); // hard filter: non-surveyed can never be kept
  score = Math.max(0, Math.min(5, score));

  return {
    id: survey.id,
    score,
    checks: { surveyed, theme, cleanPt, distinct, plausible },
    reasons,
    survey,
  };
}

// ---------- main ----------

const deck = JSON.parse(fs.readFileSync(DECK_PATH, "utf8"));
const results = deck.surveys.map(scoreSurvey);
results.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id, undefined, { numeric: true }));

const scoredOut = {
  generatedAt: new Date().toISOString(),
  rubric: "score = theme(0-2) + cleanPt + distinct + plausible, clamped 0-5; non-surveyed hard-capped at 1; 0-2 discarded",
  counts: Object.fromEntries([0, 1, 2, 3, 4, 5].map((s) => [s, results.filter((r) => r.score === s).length])),
  results: results.map(({ survey, ...rest }) => ({
    ...rest,
    question: survey.question,
    answers: survey.answers.map((a) => ({ pt: a.text.pt, en: a.text.en, points: a.points })),
  })),
};

const discarded = results.filter((r) => r.score <= 2);
const discardedOut = {
  generatedAt: new Date().toISOString(),
  note: "Surveys rated 0-2 — excluded from play. Full data kept here so any entry can be restored.",
  surveys: discarded.map(({ survey, score, checks, reasons }) => ({ ...survey, _quality: { score, checks, reasons } })),
};

fs.writeFileSync(SCORED_PATH, JSON.stringify(scoredOut, null, 2));
fs.writeFileSync(DISCARDED_PATH, JSON.stringify(discardedOut, null, 2));

// ---------- review output ----------

const show = (r) => {
  console.log(`  [${r.score}] ${r.id} — ${r.survey.question.pt}`);
  console.log(`       answers: ${r.survey.answers.map((a) => `${a.text.pt} (${a.points})`).join(" | ")}`);
  if (r.reasons.length) console.log(`       why: ${r.reasons.join(" · ")}`);
};

console.log("=== SURVEY QUALITY RUN ===");
console.log("counts per score:", JSON.stringify(scoredOut.counts), " total:", results.length);
console.log(`kept (3-5): ${results.length - discarded.length}   discarded (0-2): ${discarded.length}`);
console.log("\n=== TOP 3 (for your review) ===");
results.slice(0, 3).forEach(show);
for (const s of [5, 4, 3, 2, 1, 0]) {
  const cluster = results.filter((r) => r.score === s);
  console.log(`\n=== SAMPLE of score ${s} (${cluster.length} surveys) ===`);
  cluster.slice(0, 3).forEach(show);
}
console.log(`\nwrote ${path.relative(root, SCORED_PATH)} and ${path.relative(root, DISCARDED_PATH)}`);
