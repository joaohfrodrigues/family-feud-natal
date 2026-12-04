/*
 * Feud de Natal — host board. Plain JS module, no frameworks.
 * Talks to the worker API contract:
 *   POST /api/game  { teamNames?, targetScore?, shuffle? } -> 201 { id }
 *   GET  /api/game/:id                   -> state
 *   POST /api/game/:id/guess   {answer}  -> { outcome, state }   (phase "faceoff")
 *   POST /api/game/:id/steal   {answer}  -> { outcome, state }   (phase "steal")
 *   POST /api/game/:id/strike            -> { outcome, state }   (host-called miss)
 *   POST /api/game/:id/force-reveal {index} -> { outcome, state }
 *   POST /api/game/:id/uncover {index?}  -> { outcome, state }   (after the round, no points)
 *   POST /api/game/:id/undo              -> { outcome: null, state }
 *   POST /api/game/:id/next              -> { outcome, state }
 *   POST /api/game/:id/fm-start {team?}  -> { outcome, state }   Ronda Relâmpago (Fast Money), from "final"
 *   POST /api/game/:id/fm-answer {question, answer} / fm-reveal {player, question}
 *        / fm-judge {player, question, slotIndex|null} / fm-next-player
 *   GET  /api/config                     -> { title, tagline, familyName, finalMessage } (bilingual)
 *   GET  /api/surveys                    -> { surveys } (host-only: deck size on the setup screen)
 * Errors come back as { error: { code, message, params? } } — `message` is English
 * debug text, so the UI always renders errPt(err) (PT), never the raw message.
 * Animation techniques (typewriter, WebAudio sfx + mute, keyframes) inspired by
 * life-timeline-game's Typewriter.tsx / sfx.ts / index.css.
 */

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

/* ---------------- WebAudio sfx (technique from reference sfx.ts) ---------------- */

const sfx = (() => {
  const KEY = "feud:muted";
  let ctx = null;
  let muted = false;
  try { muted = localStorage.getItem(KEY) === "1"; } catch { /* ignore */ }

  const getCtx = () => {
    try {
      ctx ??= new (window.AudioContext || window.webkitAudioContext)();
      return ctx;
    } catch { return null; }
  };
  // Browsers start the context suspended: resume on any gesture.
  const unlock = () => { try { getCtx()?.resume(); } catch { /* ignore */ } };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);

  function play(notes) {
    if (muted) return;
    try {
      const c = getCtx();
      if (!c) return;
      const t0 = c.currentTime;
      for (const n of notes) {
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = n.type ?? "square";
        o.frequency.setValueAtTime(n.f, t0 + n.at);
        if (n.to) o.frequency.exponentialRampToValueAtTime(n.to, t0 + n.at + n.dur);
        g.gain.setValueAtTime(0.16 * (n.vol ?? 1), t0 + n.at);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + n.at + n.dur);
        o.connect(g).connect(c.destination);
        o.start(t0 + n.at);
        o.stop(t0 + n.at + n.dur + 0.02);
      }
    } catch { /* no audio: ignore */ }
  }
  const arp = (fs, step, dur, vol) =>
    fs.map((f, i) => ({ f, at: i * step, dur: i === fs.length - 1 ? dur * 2.5 : dur, vol }));

  return {
    get muted() { return muted; },
    toggle() {
      muted = !muted;
      try { localStorage.setItem(KEY, muted ? "1" : "0"); } catch { /* ignore */ }
      return muted;
    },
    tick: () => play([{ f: 220, at: 0, dur: 0.03, type: "triangle", vol: 0.3 }]),
    reveal: () => play(arp([523, 659, 784, 1047], 0.07, 0.1, 0.8)),
    correct: () => play([{ f: 988, at: 0, dur: 0.08 }, { f: 1319, at: 0.08, dur: 0.4 }]),
    wrong: () => play([{ f: 200, at: 0, dur: 0.18, vol: 0.7 }, { f: 150, at: 0.18, dur: 0.28, vol: 0.7 }]),
    stealSuccess: () => play(arp([784, 988, 1319, 1568], 0.07, 0.1, 0.9)),
    stealFail: () => play([{ f: 180, at: 0, dur: 0.4, to: 90, vol: 0.9 }]),
    /** The show's long "time's up / repeated answer" buzzer. */
    buzzer: () =>
      play([
        { f: 140, at: 0, dur: 0.9, type: "sawtooth", vol: 0.8 },
        { f: 147, at: 0, dur: 0.9, type: "square", vol: 0.5 },
      ]),
    /** Countdown beep for the last seconds of the Fast Money clock. */
    beep: (hi = false) => play([{ f: hi ? 1175 : 880, at: 0, dur: 0.09, type: "sine", vol: 0.8 }]),
    win: () =>
      play(
        [
          [523, 0, 0.12], [523, 0.14, 0.12], [523, 0.28, 0.12], [659, 0.42, 0.3],
          [587, 0.76, 0.12], [659, 0.9, 0.12], [784, 1.04, 0.5],
        ].flatMap(([f, at, dur]) => [
          { f, at, dur },
          { f: f / 2, at, dur, type: "triangle", vol: 0.8 },
        ]),
      ),
  };
})();

/* ---------------- API ---------------- */

async function api(path, { method, body } = {}) {
  const r = await fetch(path, {
    method: method ?? "GET",
    headers: method ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    let code;
    let params;
    try {
      const j = await r.json();
      if (j?.error) {
        if (typeof j.error === "string") msg = j.error;
        else {
          msg = j.error.message ?? msg;
          code = j.error.code;
          params = j.error.params;
        }
      }
    } catch { /* ignore */ }
    const err = new Error(msg);
    err.code = code;
    err.params = params;
    throw err;
  }
  return r.json();
}

/* ---------------- Error localization (PT) ---------------- */

const PHASE_PT = { lobby: "lobby", faceoff: "face-off", steal: "roubo", reveal: "revelação", final: "final", fastmoney: "Ronda Relâmpago" };
const ACTION_PT = {
  guess: "Dar uma resposta",
  strike: "Dar uma falta",
  uncover: "Mostrar as respostas",
  steal: "Tentar o roubo",
  "force-reveal": "Revelar um painel manualmente",
  next: "Avançar para a próxima pergunta",
  newGame: "Criar um novo jogo",
  "fm-start": "Começar a Ronda Relâmpago",
  "fm-answer": "Registar uma resposta da Ronda Relâmpago",
  "fm-next-player": "Passar ao jogador 2",
};
const ptPhaseList = (s) =>
  String(s ?? "")
    .split("/")
    .map((x) => PHASE_PT[x] ?? x)
    .join(" ou ");

/** Map an API error ({ code, message, params? }) to a user-facing PT string. Never shows English. */
function errPt(err) {
  const code = err?.code;
  const p = err?.params ?? {};
  switch (code) {
    case "wrong-phase":
      return `${ACTION_PT[p.action] ?? p.action ?? "Esta ação"} só é permitido na fase "${ptPhaseList(p.allowed)}" — agora estamos na fase "${PHASE_PT[p.now] ?? p.now}".`;
    case "empty-answer":
      return "A resposta não pode estar vazia.";
    case "no-game":
    case "unknown-game":
      return "Esse jogo não existe (ou já foi apagado). Cria um novo jogo. 🎁";
    case "no-stealing-team":
      return "Ainda não há equipa de roubo nesta ronda.";
    case "no-round-winner":
      return "A ronda ainda não tem vencedor — revela painéis ou dá faltas primeiro.";
    case "bad-index":
      return `Esse painel não existe (índice ${p.index ?? "?"}).`;
    case "already-revealed":
      return "Esse painel já foi revelado.";
    case "invalid-new-game":
      return "Configuração inválida para o novo jogo (verifica os nomes das equipas e o objetivo de pontos).";
    case "not-first-action":
      return "Só é possível criar um novo jogo uma vez — usa o botão 🎁 Novo jogo.";
    case "no-fast-money":
      return "Não há perguntas para a Ronda Relâmpago neste jogo.";
    case "bad-team":
      return "Escolhe a equipa que joga a Ronda Relâmpago.";
    case "fm-locked":
      return "Essa resposta já não pode ser mudada (ou ainda não foi dada).";
    case "nothing-to-undo":
      return "Não há nada para desfazer.";
    case "invalid-json":
      return "O pedido enviado não é JSON válido.";
    case "validation":
      return "Dados inválidos no pedido — verifica os campos.";
    case "method-not-allowed":
      return "Método não permitido neste endereço.";
    default:
      if (err?.message) console.warn("[feud] API error:", err.message);
      return "Ocorreu um erro inesperado. Tenta outra vez. 🔄";
  }
}

/* ---------------- State ---------------- */

const GID_KEY = "feud:gameId";
let cfg = null;
let gameId = null;
let state = null;
let busy = false;
let setupOpen = true; // the pre-game homepage is shown first; a game starts only from it
const teamNames = ["Equipa 1", "Equipa 2"]; // edited on the setup screen (2-6 names)

const displayed = {}; // tweened values: "bank", "score:<teamId>"
let teamsKey = null;
const teamEls = new Map();
let lastBoardKey = null;
let lastMissed = new Set(); // slots already shown after the round (so only new ones flip)
let quiet = false; // true while applying an undo: no sound/confetti replay
let lastQKey = null;
let lastOutcomeKey = null;
let prevStrikes = 0;
let typeTimer = null;

const sig = (s) =>
  JSON.stringify([
    s.id, s.phase, s.surveyIndex, s.strikes, s.bank, s.activeTeam, s.stealingTeam,
    s.roundWinner, s.lastOutcome, s.roundsPlayed, s.winner, s.canUndo,
    s.slots?.map((x) => [x.index, x.revealed, x.scored, x.points]),
    s.fastMoney,
  ]);

const PHASE_LABEL = {
  faceoff: "⚔️ Face-off",
  steal: "🥷 Tentativa de roubo",
  reveal: "👀 Revelação",
  final: "🏁 Final",
  fastmoney: "⚡ Ronda Relâmpago",
};

/* ---------------- DOM refs ---------------- */

const titleEl = $("#title");
const subEl = $("#subtitle");
const phaseBadgeEl = $("#phaseBadge");
const bankEl = $("#bank");
const muteBtn = $("#muteBtn");
const rulesBtn = $("#rulesBtn");
const rulesModal = $("#rulesModal");
const rulesCloseBtn = $("#rulesCloseBtn");
const sideL = $("#sideL");
const sideR = $("#sideR");
const strikesEl = $("#strikes");
const cardEl = $("#boardFrame");
const qEl = $("#question");
const boardEl = $("#board");
const fbEl = $("#feedback");
const formEl = $("#answerForm");
const strikeBtn = $("#strikeBtn");
const undoBtn = $("#undoBtn");
const showRestBtn = $("#showRestBtn");
const inputEl = $("#answerInput");
const submitBtn = $("#submitBtn");
const answerLabelEl = $("#answerLabel");
const nextBtn = $("#nextBtn");
const newGameBtn = $("#newGameBtn");
const finalEl = $("#final");
const finalTitleEl = $("#finalTitle");
const finalMsgEl = $("#finalMsg");
const finalRoundsEl = $("#finalRounds");
const finalNewGameBtn = $("#finalNewGameBtn");

/* Setup screen (pre-game homepage) */
const setupEl = $("#setup");
const setupTitleEl = $("#setupTitle");
const setupTagEl = $("#setupTag");
const setupDeckEl = $("#setupDeck");
const setupFormEl = $("#setupForm");
const teamInputsEl = $("#teamInputs");
const addTeamBtn = $("#addTeamBtn");
const targetScoreInputEl = $("#targetScoreInput");
const roundsInputEl = $("#roundsInput");
const shuffleInputEl = $("#shuffleInput");
const setupFeedbackEl = $("#setupFeedback");
const resumeBtn = $("#resumeBtn");
const startBtn = $("#startBtn");

/* ---------------- Typewriter (technique from reference Typewriter.tsx) ---------------- */

function typewrite(el, text) {
  if (typeTimer) { clearInterval(typeTimer); typeTimer = null; }
  if (reducedMotion() || !text) {
    el.textContent = text;
    el.classList.remove("typing");
    return;
  }
  el.textContent = "";
  el.classList.add("typing");
  let i = 0;
  typeTimer = setInterval(() => {
    i += 1;
    el.textContent = text.slice(0, i);
    if (i % 4 === 0) sfx.tick();
    if (i >= text.length) {
      clearInterval(typeTimer);
      typeTimer = null;
      el.classList.remove("typing");
    }
  }, 1000 / 45);
}

/* ---------------- Number tween (count-up) ---------------- */

function tween(el, from, to, fmt, dur = 700) {
  if (reducedMotion() || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3); // ease-out cubic
    el.textContent = fmt(Math.round(from + (to - from) * e));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* ---------------- Confetti / snow burst ---------------- */

function burst() {
  const wrap = $("#burst");
  if (reducedMotion()) return;
  wrap.innerHTML = "";
  const colors = ["#ffd98a", "#fff8ee", "#ff8a80", "#a8e6a1", "#7fb3ff"];
  for (let i = 0; i < 90; i++) {
    const p = document.createElement("i");
    p.className = "confetti";
    p.style.left = Math.random() * 100 + "vw";
    p.style.background = colors[i % colors.length];
    p.style.setProperty("--rot", Math.round(Math.random() * 1440 - 720) + "deg");
    p.style.animationDuration = 2.2 + Math.random() * 2.5 + "s";
    p.style.animationDelay = Math.random() * 0.6 + "s";
    const s = 5 + Math.random() * 7;
    p.style.width = s + "px";
    p.style.height = s * 1.5 + "px";
    wrap.appendChild(p);
  }
  setTimeout(() => { wrap.innerHTML = ""; }, 6000);
}

/* ---------------- Backdrop generation (gold bulbs around the board frame) ---------------- */

/** Place twinkling bulbs along the frame's perimeter (edges + rounded corners). */
function makeBulbs() {
  const frame = $("#boardFrame");
  if (!frame) return;
  let wrap = $("#bulbs");
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = "bulbs";
    wrap.id = "bulbs";
    frame.appendChild(wrap);
  }
  const place = () => {
    wrap.innerHTML = "";
    if (reducedMotion()) return;
    const w = frame.clientWidth;
    const h = frame.clientHeight;
    if (w === 0 || h === 0) return;
    const r = 34; // corner radius of the frame
    const step = 26;
    const rim = 9; // center of the 18px gold padding band, so bulbs hug the outer rim
    const pts = [];
    for (let x = r; x <= w - r; x += step) { pts.push([x, rim]); pts.push([x, h - rim]); }
    for (let y = r; y <= h - r; y += step) { pts.push([rim, y]); pts.push([w - rim, y]); }
    for (const [cx, cy, sx, sy] of [[r, r, -1, -1], [w - r, r, 1, -1], [r, h - r, -1, 1], [w - r, h - r, 1, 1]]) {
      pts.push([cx + sx * r * 0.7071, cy + sy * r * 0.7071]); // one bulb per corner arc
    }
    const COLORS = ["", "red", "green"]; // Christmas lights: gold, red, green
    pts.forEach(([x, y], i) => {
      const b = document.createElement("i");
      b.className = "bulb " + COLORS[i % COLORS.length];
      b.style.left = `calc(${x.toFixed(1)}px - 4.5px)`;
      b.style.top = `calc(${y.toFixed(1)}px - 4.5px)`;
      b.style.animationDelay = (-Math.random() * 1.6).toFixed(2) + "s";
      wrap.appendChild(b);
    });
  };
  place();
  // Re-measure whenever the FRAME changes size — not only on window resize: the board
  // starts empty (setup screen) and grows when the first game renders, which moves
  // the bottom/side bulbs if we don't re-place.
  if (window.ResizeObserver) {
    new ResizeObserver(place).observe(frame);
  } else {
    window.addEventListener("resize", place);
  }
}

/* ---------------- Snowfall ---------------- */

function makeSnow() {
  const wrap = $("#snow");
  if (!wrap || reducedMotion()) return;
  const FLAKES = ["❄", "❅", "❆", "•"];
  for (let i = 0; i < 42; i++) {
    const f = document.createElement("i");
    f.className = "flake";
    f.textContent = FLAKES[i % FLAKES.length];
    f.style.left = Math.random() * 100 + "vw";
    f.style.fontSize = 8 + Math.random() * 16 + "px";
    f.style.opacity = (0.35 + Math.random() * 0.5).toFixed(2);
    f.style.setProperty("--sway", Math.round(Math.random() * 80 - 40) + "px");
    f.style.animationDuration = 12 + Math.random() * 14 + "s";
    f.style.animationDelay = -Math.random() * 26 + "s";
    wrap.appendChild(f);
  }
}

/* ---------------- Rendering ---------------- */

function setHeader() {
  titleEl.textContent = "🎄 " + (cfg?.title?.pt ?? "Feud de Natal");
  if (state) {
    subEl.textContent =
      `${cfg?.tagline?.pt ?? ""} — ${cfg?.familyName?.pt ?? ""} · ` +
      `Pergunta ${(state.surveyIndex ?? 0) + 1}/${state.totalSurveys ?? "?"}`;
  }
}

function renderPhase(prev) {
  const label = PHASE_LABEL[state.phase] ?? state.phase;
  if (phaseBadgeEl.textContent !== label) {
    phaseBadgeEl.textContent = label;
    if (prev) {
      phaseBadgeEl.classList.remove("flash");
      void phaseBadgeEl.offsetWidth;
      phaseBadgeEl.classList.add("flash");
    }
  }
  if (prev && prev.phase !== state.phase) {
    cardEl.classList.remove("phase-enter");
    void cardEl.offsetWidth;
    cardEl.classList.add("phase-enter");
  }
}

/* activeTeam/stealingTeam/roundWinner may be numeric indexes into teams[] or team ids. */
function teamRef(v) {
  if (v == null) return null;
  if (typeof v === "number") return state.teams?.[v]?.id ?? `team-${v}`;
  return v;
}

const AVATARS = ["🎅", "🤶", "⛄", "🦌", "🧝", "🎄"];

function renderTeams() {
  const teams = state.teams ?? [];
  const key = teams.map((t) => t.id).join("|");
  if (key !== teamsKey) {
    teamsKey = key;
    teamEls.clear();
    const sides = [sideL, sideR];
    for (const s of sides) if (s) s.innerHTML = "";
    teams.forEach((t, i) => {
      const d = document.createElement("div");
      d.className = "team";
      d.innerHTML = `<div class="avatar" aria-hidden="true">${AVATARS[i % AVATARS.length]}</div><div class="tname">${esc(t.name)}</div><b class="tscore">0</b>`;
      (sides[Math.min(i, sides.length - 1)] ?? sideL)?.appendChild(d);
      teamEls.set(t.id, d);
    });
  }
  for (const t of state.teams ?? []) {
    const el = teamEls.get(t.id);
    if (!el) continue;
    el.classList.toggle("active", teamRef(state.activeTeam) === t.id && state.phase !== "final");
    el.classList.toggle("stealing", teamRef(state.stealingTeam) === t.id);
    const b = el.querySelector(".tscore");
    const from = displayed["score:" + t.id] ?? t.score;
    tween(b, from, t.score, (v) => String(v));
    displayed["score:" + t.id] = t.score;
  }
}

function renderStrikes(prev) {
  const n = state.strikes ?? 0;
  strikesEl.innerHTML =
    (n > 0 ? "❌".repeat(n) : "✨") +
    `<span class="slabel">${n}/${state.maxStrikes ?? 3}</span>`;
  if (prev && n > (prev.strikes ?? 0)) {
    strikesEl.classList.remove("shake");
    void strikesEl.offsetWidth;
    strikesEl.classList.add("shake");
  }
  prevStrikes = n;
}

function renderQuestion() {
  const q = state.question?.pt ?? "";
  const key = `${state.id}:${state.surveyIndex}`;
  if (key !== lastQKey) {
    lastQKey = key;
    typewrite(qEl, q);
  }
}

function renderBoard() {
  const roundOver = state.phase === "reveal" || state.phase === "final";
  const key = `${state.surveyIndex}:${roundOver}:` + (state.slots ?? []).map((s) => (s.revealed ? (s.scored ? "1" : "2") : "0")).join("");
  if (key === lastBoardKey) return;
  lastBoardKey = key;
  const lo = state.lastOutcome;
  const REVEAL_KINDS = new Set(["match", "force-reveal", "revealed", "steal-success"]);
  const flipIdx = lo && (REVEAL_KINDS.has(lo.kind) || (lo.kind === "round-end" && lo.slotIndex != null)) ? lo.slotIndex : null;
  boardEl.innerHTML = (state.slots ?? [])
    .map((s, pos) => {
      const missed = s.revealed && s.scored === false;
      const flip = s.revealed && (s.index === flipIdx || (missed && !lastMissed.has(s.index)));
      return `
      <div class="slot ${s.revealed ? "revealed" : ""}${missed ? " missed" : ""}${flip ? " flip-in" : ""}${!s.revealed && roundOver ? " uncoverable" : ""}"
           data-index="${s.index}" role="button" tabindex="0"
           aria-label="${s.revealed ? esc(s.text.pt) : "Resposta " + (pos + 1) + " por revelar"}">
        ${
          s.revealed
            ? `<span class="ans">${esc(s.text.pt)}</span><span class="pts${flip ? " bump" : ""}">${s.points}</span>`
            : `<span class="num">${pos + 1}</span>`
        }
      </div>`;
    })
    .join("");
  lastMissed = new Set((state.slots ?? []).filter((s) => s.revealed && s.scored === false).map((s) => s.index));
}

function renderBank(prev) {
  const from = displayed.bank ?? state.bank ?? 0;
  tween(bankEl, from, state.bank ?? 0, (v) => String(v));
  displayed.bank = state.bank ?? 0;
  if (prev && (prev.bank ?? 0) !== (state.bank ?? 0)) {
    bankEl.classList.remove("bump");
    void bankEl.offsetWidth;
    bankEl.classList.add("bump");
  }
}

function teamName(id) {
  const ref = teamRef(id);
  return state.teams?.find((t) => t.id === ref)?.name ?? ref ?? "?";
}

function slotText(slotIndex) {
  return state.slots?.find((x) => x.index === slotIndex)?.text?.pt ?? "?";
}

function feedbackFor(o) {
  if (!o) return { msg: "", cls: "" };
  switch (o.kind) {
    // contract kinds "revealed"/"steal-success" + actual worker kinds "match"/"force-reveal"
    case "match":
    case "force-reveal":
    case "revealed": {
      return { msg: `✅ “${slotText(o.slotIndex)}” — ${o.points} pontos!`, cls: "good" };
    }
    case "steal-success": {
      return { msg: `🥷 Roubo conseguido! “${slotText(o.slotIndex)}” — ${o.points} pontos!`, cls: "good" };
    }
    case "strike":
      if ((o.strikes ?? 0) >= (state.maxStrikes ?? 3) && state.stealingTeam != null)
        return { msg: `❌ 3 faltas! ${teamName(state.stealingTeam)} pode roubar com uma resposta 🥷`, cls: "bad" };
      return { msg: `❌ Falta! (${o.strikes ?? state.strikes}/${state.maxStrikes})`, cls: "bad" };
    case "steal-fail":
      return { msg: "❌ A tentativa de roubo falhou!", cls: "bad" };
    case "round-end": {
      const winner = o.winner ?? o.roundWinner;
      const prefix = o.cause === "steal-fail"
        ? "❌ O roubo falhou! "
        : o.cause === "steal-success"
          ? "🥷 Roubo conseguido! "
          : "";
      return { msg: `${prefix}🏆 ${teamName(winner)} leva ${o.bank} pontos!`, cls: o.cause === "steal-fail" ? "bad" : "gold" };
    }
    case "advance":
      return { msg: `⏭ Pergunta ${(state.surveyIndex ?? 0) + 1}/${state.totalSurveys ?? "?"}`, cls: "" };
    case "game-end":
      return {
        msg: o.tie ? "🤝 Empate no fim do jogo!" : `🏆 ${teamName(o.winner)} vence o jogo!`,
        cls: "gold",
      };
    default:
      return { msg: "", cls: "" };
  }
}

function renderFeedback(prev) {
  const o = state.lastOutcome;
  const key = JSON.stringify(o) + ":" + (state.roundsPlayed ?? 0);
  const { msg, cls } = feedbackFor(o);
  fbEl.textContent = msg;
  fbEl.className = "feedback" + (cls ? " " + cls : "");
  if (prev && key !== lastOutcomeKey && o && !quiet) {
    fbEl.classList.add("pop");
    switch (o.kind) {
      case "match":
      case "force-reveal":
      case "revealed": sfx.reveal(); setTimeout(() => sfx.correct(), 260); break;
      case "strike": sfx.wrong(); break;
      case "steal-success": sfx.stealSuccess(); break;
      case "steal-fail": sfx.stealFail(); break;
      case "round-end":
        if (o.cause === "steal-fail") sfx.stealFail();
        sfx.win();
        burst();
        break;
      case "game-end":
        sfx.win();
        burst();
        break;
    }
  }
  lastOutcomeKey = key;
}

function renderControls() {
  if (!state) {
    // No game yet (setup screen open): keep the guess bar disabled.
    inputEl.disabled = true;
    submitBtn.disabled = true;
    inputEl.placeholder = "…";
    return;
  }
  const canAnswer = state.phase === "faceoff" || state.phase === "steal";
  const roundOver = state.phase === "reveal";
  inputEl.disabled = !canAnswer || busy;
  submitBtn.disabled = !canAnswer || busy;
  strikeBtn.disabled = !canAnswer || busy;
  strikeBtn.textContent = state.phase === "steal" ? "❌ Roubo falhado" : "❌ Falta";
  undoBtn.disabled = !state.canUndo || busy;
  nextBtn.disabled = !roundOver || busy;
  const anyHidden = (state.slots ?? []).some((s) => !s.revealed);
  showRestBtn.classList.toggle("hidden", !(roundOver || state.phase === "final") || !anyHidden);
  showRestBtn.disabled = busy;
  answerLabelEl.textContent =
    state.phase === "steal" ? "Resposta dita pela equipa (roubo 🥷)" : "Resposta dita pela equipa";
  submitBtn.textContent = "⬆";
  submitBtn.title = state.phase === "steal" ? "Submeter roubo" : "Submeter resposta";
  inputEl.placeholder = canAnswer
    ? (state.phase === "steal" ? "RESPOSTA DO ROUBO…" : "RESPOSTA DITA PELA EQUIPA…")
    : "RONDA TERMINADA: ⏭ PRÓXIMA PERGUNTA";
}

function renderFinal() {
  const over = state.phase === "final";
  finalEl.classList.toggle("hidden", !over);
  if (over) {
    const w = state.teams?.find((t) => t.id === teamRef(state.winner ?? state.roundWinner));
    finalTitleEl.textContent = state.winner == null && state.roundWinner == null
      ? "🤝 Empate!"
      : "🏆 " + (w ? w.name : "Fim de jogo!");
    finalMsgEl.textContent = cfg?.finalMessage?.pt ?? "";
    finalRoundsEl.textContent = `Rondas jogadas: ${state.roundsPlayed ?? 0}`;
    renderFmOffer();
  }
}

/* Applies a new state; the previous state is tracked via module-level `state`. */
function applyState(next) {
  const prev = state;
  state = next;
  setHeader();
  renderPhase(prev);
  renderTeams();
  renderStrikes(prev);
  renderQuestion();
  renderBoard();
  renderBank(prev);
  renderFeedback(prev);
  renderControls();
  renderFinal();
  renderFastMoney(prev);
}

/* ---------------- Setup screen (pre-game homepage) ---------------- */

function showSetup() {
  setupOpen = true;
  setupEl.classList.remove("hidden");
  setupFeedbackEl.textContent = "";
  setupFeedbackEl.className = "feedback";
}

function hideSetup() {
  setupOpen = false;
  setupEl.classList.add("hidden");
}

function renderTeamInputs() {
  teamInputsEl.innerHTML = "";
  teamNames.forEach((name, i) => {
    const row = document.createElement("div");
    row.className = "team-input-row";
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 40;
    input.value = name;
    input.placeholder = `Nome da equipa ${i + 1}`;
    input.setAttribute("aria-label", `Nome da equipa ${i + 1}`);
    input.addEventListener("input", () => { teamNames[i] = input.value; });
    row.appendChild(input);
    if (teamNames.length > 2) {
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "remove-team";
      rm.textContent = "✖";
      rm.title = "Remover esta equipa";
      rm.setAttribute("aria-label", `Remover equipa ${i + 1}`);
      rm.addEventListener("click", () => { teamNames.splice(i, 1); renderTeamInputs(); });
      row.appendChild(rm);
    }
    teamInputsEl.appendChild(row);
  });
  addTeamBtn.disabled = teamNames.length >= 6;
}

addTeamBtn.addEventListener("click", () => {
  if (teamNames.length < 6) {
    teamNames.push(`Equipa ${teamNames.length + 1}`);
    renderTeamInputs();
  }
});

/** Client-side PT validation of the setup form (mirrors createGameBodySchema limits). */
function validateSetup(names, targetRaw, roundsRaw) {
  if (names.length < 2) return "São precisas pelo menos 2 equipas.";
  if (names.length > 6) return "No máximo 6 equipas.";
  if (names.some((n) => !n.trim())) return "Todas as equipas precisam de um nome.";
  if (new Set(names.map((n) => n.trim())).size !== names.length) return "Os nomes das equipas têm de ser diferentes.";
  if (names.some((n) => n.trim().length > 40)) return "Cada nome pode ter no máximo 40 caracteres.";
  if (!/^\d+$/.test(roundsRaw) || Number(roundsRaw) < 1) return "O número de perguntas tem de ser pelo menos 1.";
  if (targetRaw !== "" && (!/^\d+$/.test(targetRaw) || Number(targetRaw) < 1))
    return "O objetivo de pontos tem de ser um número inteiro positivo (ex.: 300).";
  return null;
}

function resetRenderCaches() {
  fmResetCaches();
  teamsKey = null; lastBoardKey = null; lastMissed = new Set(); lastQKey = null; lastOutcomeKey = null; prevStrikes = 0;
  for (const k of Object.keys(displayed)) delete displayed[k];
}

async function startGameFromSetup(e) {
  e.preventDefault();
  if (busy) return;
  const names = teamNames.map((n) => n.trim());
  const targetRaw = targetScoreInputEl.value.trim();
  const roundsRaw = roundsInputEl.value.trim();
  const verr = validateSetup(names, targetRaw, roundsRaw);
  if (verr) {
    setupFeedbackEl.textContent = "⚠️ " + verr;
    setupFeedbackEl.className = "feedback bad pop";
    return;
  }
  setBusy(true);
  setupFeedbackEl.textContent = "";
  try {
    const body = { teamNames: names, shuffle: shuffleInputEl.checked, rounds: Number(roundsRaw) };
    if (targetRaw !== "") body.targetScore = Number(targetRaw);
    const r = await api("/api/game", { method: "POST", body });
    gameId = r.id;
    try { localStorage.setItem(GID_KEY, gameId); } catch { /* ignore */ }
    const s = await api(`/api/game/${gameId}`);
    resetRenderCaches();
    applyState(s);
    hideSetup();
  } catch (err) {
    setupFeedbackEl.textContent = "⚠️ " + errPt(err);
    setupFeedbackEl.className = "feedback bad pop";
  } finally {
    setBusy(false);
  }
}
setupFormEl.addEventListener("submit", startGameFromSetup);

/** Continue the game saved in localStorage (offered on the homepage when it still exists). */
resumeBtn.addEventListener("click", async () => {
  if (busy || !gameId) return;
  setBusy(true);
  try {
    const s = await api(`/api/game/${gameId}`);
    resetRenderCaches();
    applyState(s);
    hideSetup();
  } catch (err) {
    gameId = null;
    try { localStorage.removeItem(GID_KEY); } catch { /* ignore */ }
    resumeBtn.classList.add("hidden");
    setupFeedbackEl.textContent = "⚠️ " + errPt(err);
    setupFeedbackEl.className = "feedback bad";
  } finally {
    setBusy(false);
  }
});

/* ---------------- Actions ---------------- */

async function refresh() {
  if (!gameId || setupOpen) return;
  try {
    const s = await api(`/api/game/${gameId}`);
    if (!state || sig(s) !== sig(state)) applyState(s);
  } catch { /* transient poll error: keep last state */ }
}

async function act(path, body) {
  const res = await api(`/api/game/${gameId}/${path}`, { method: "POST", body: body ?? {} });
  if (res?.state) {
    quiet = path === "undo";
    try { applyState(res.state); } finally { quiet = false; }
  }
}

/** Run one host action with the busy lock and PT error feedback. */
async function hostAction(path, body) {
  if (busy || !state) return;
  setBusy(true);
  try {
    await act(path, body);
  } catch (err) {
    fbEl.textContent = "⚠️ " + errPt(err);
    fbEl.className = "feedback bad pop";
  } finally {
    setBusy(false);
  }
}

function setBusy(v) {
  busy = v;
  renderControls();
  if (state?.phase === "fastmoney") renderFastMoney(state);
  startBtn.disabled = v;
  resumeBtn.disabled = v;
}

strikeBtn.addEventListener("click", async () => {
  await hostAction("strike");
  inputEl.value = "";
  if (!inputEl.disabled) inputEl.focus();
});
undoBtn.addEventListener("click", () => hostAction("undo"));
showRestBtn.addEventListener("click", () => hostAction("uncover", {}));

formEl.addEventListener("submit", async (e) => {
  e.preventDefault();
  const answer = inputEl.value.trim();
  if (!answer || busy || !state) return;
  setBusy(true);
  try {
    const ep = state.phase === "steal" ? "steal" : "guess";
    await act(ep, { answer });
    inputEl.value = "";
    inputEl.focus();
  } catch (err) {
    fbEl.textContent = "⚠️ " + errPt(err);
    fbEl.className = "feedback bad pop";
  } finally {
    setBusy(false);
  }
});

/** Click on a hidden panel: during play it is a host-judged match (points); after the round it only shows it. */
async function forceReveal(index) {
  if (busy || !state) return;
  const slot = state.slots?.find((s) => s.index === index);
  if (!slot || slot.revealed) return;
  if (state.phase === "reveal" || state.phase === "final") return hostAction("uncover", { index });
  return hostAction("force-reveal", { index });
}

boardEl.addEventListener("click", (e) => {
  const el = e.target.closest(".slot");
  if (el) forceReveal(Number(el.dataset.index));
});
boardEl.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const el = e.target.closest(".slot");
  if (el) {
    e.preventDefault();
    forceReveal(Number(el.dataset.index));
  }
});

nextBtn.addEventListener("click", () => hostAction("next"));

/** "Novo jogo" goes back to the setup homepage (team names, target score, shuffle). */
function openSetupForNewGame() {
  finalEl.classList.add("hidden");
  showSetup();
}
newGameBtn.addEventListener("click", openSetupForNewGame);
finalNewGameBtn.addEventListener("click", openSetupForNewGame);

/* ---------------- Rules (single <template id="rulesTpl">, mounted into every [data-rules]) ---------------- */

/** Clone the rules template into the homepage accordion and the mid-game modal. */
function mountRules() {
  const tpl = $("#rulesTpl");
  if (!tpl) return;
  document.querySelectorAll("[data-rules]").forEach((el) => {
    if (!el.firstChild) el.appendChild(tpl.content.cloneNode(true));
  });
}

function openRules() {
  rulesModal.classList.remove("hidden");
  rulesCloseBtn.focus();
}

function closeRules() {
  rulesModal.classList.add("hidden");
  rulesBtn.focus();
}

rulesBtn.addEventListener("click", openRules);
rulesCloseBtn.addEventListener("click", closeRules);
// Click on the dimmed backdrop (not the card) closes the modal.
rulesModal.addEventListener("click", (e) => {
  if (e.target === rulesModal) closeRules();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !rulesModal.classList.contains("hidden")) closeRules();
});

/* ---------------- Mute toggle ---------------- */

function syncMute() {
  muteBtn.textContent = sfx.muted ? "🔇" : "🔊";
  muteBtn.setAttribute("aria-pressed", String(sfx.muted));
}
muteBtn.addEventListener("click", () => { sfx.toggle(); syncMute(); });

/* ---------------- Ronda Relâmpago (Fast Money) ---------------- */

const gameEl = $(".game");
const fmEl = $("#fm");
const fmTeamEl = $("#fmTeam");
const fmPlayerEl = $("#fmPlayer");
const fmClockEl = $("#fmClock");
const fmTotalEl = $("#fmTotal");
const fmTargetEl = $("#fmTarget");
const fmBoardEl = $("#fmBoard");
const fmFeedbackEl = $("#fmFeedback");
const fmFormEl = $("#fmForm");
const fmInputEl = $("#fmInput");
const fmInputLabelEl = $("#fmInputLabel");
const fmSubmitBtn = $("#fmSubmitBtn");
const fmPassBtn = $("#fmPassBtn");
const fmClockBtn = $("#fmClockBtn");
const fmRevealBtn = $("#fmRevealBtn");
const fmNextPlayerBtn = $("#fmNextPlayerBtn");
const fmUndoBtn = $("#fmUndoBtn");
const fmNewGameBtn = $("#fmNewGameBtn");
const fmOfferEl = $("#fmOffer");
const fmOfferBtnsEl = $("#fmOfferBtns");
const fmJudgeEl = $("#fmJudge");
const fmJudgeQEl = $("#fmJudgeQ");
const fmJudgeListEl = $("#fmJudgeList");
const fmJudgeCloseBtn = $("#fmJudgeClose");

let fmSelected = null; // question the host picked to (re)answer; null = the next empty one
let fmJudging = null; // { player, question } while the judge dialog is open
let fmLastBoardKey = null;
let fmLastOutcomeKey = null;
const fmClock = { left: null, timer: null, player: null };

function fmResetCaches() {
  fmLastBoardKey = null;
  fmLastOutcomeKey = null;
  fmSelected = null;
  fmStopClock();
  fmClock.left = null;
  fmClock.player = null;
}

/** On the final screen: offer the bonus round (winner by default, any team after a draw). */
function renderFmOffer() {
  const n = state.fastMoneyQuestions ?? 0;
  fmOfferEl.classList.toggle("hidden", n === 0);
  if (n === 0) return;
  const teams = state.winner != null ? [state.winner] : (state.teams ?? []).map((_, i) => i);
  const key = teams.join(",") + ":" + state.id;
  if (fmOfferBtnsEl.dataset.key === key) return;
  fmOfferBtnsEl.dataset.key = key;
  fmOfferBtnsEl.innerHTML = "";
  for (const i of teams) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fm-go";
    b.textContent = `⚡ Jogar com ${state.teams[i]?.name ?? "?"}`;
    b.addEventListener("click", () => hostAction("fm-start", { team: i }));
    fmOfferBtnsEl.appendChild(b);
  }
}

/** The question the input bar answers for the current player. */
function fmCurrentQuestion(fm) {
  if (fmSelected != null) {
    const e = fm.rows[fmSelected]?.entries[fm.player];
    if (!e || !e.revealed) return fmSelected;
    fmSelected = null;
  }
  const q = fm.rows.findIndex((r) => !r.entries[fm.player]);
  return q === -1 ? null : q;
}

/** Next recorded answer of the current player whose points are still hidden (left to right). */
function fmNextToReveal(fm) {
  const q = fm.rows.findIndex((r) => r.entries[fm.player] && !r.entries[fm.player].revealed);
  return q === -1 ? null : { player: fm.player, question: q };
}

function fmCell(fm, row, q, p) {
  const e = row.entries[p];
  const covered = p === 0 && fm.coverFirst;
  const current = p === fm.player && !fm.done;
  const cls = ["fm-cell", `p${p}`];
  if (current && q === fmCurrentQuestion(fm)) cls.push("selected");
  if (covered) {
    cls.push("covered");
    return `<div class="${cls.join(" ")}" aria-label="Resposta escondida"><span class="fm-ans">▒▒▒▒▒▒</span><span class="fm-pts">▒▒</span></div>`;
  }
  if (!e) {
    cls.push("empty");
    return `<div class="${cls.join(" ")}" data-p="${p}" data-q="${q}" role="button" tabindex="0" aria-label="Sem resposta"><span class="fm-ans"></span><span class="fm-pts"></span></div>`;
  }
  const text = e.passed ? "— passou —" : e.answer;
  const matched = e.slotIndex != null ? row.answers[e.slotIndex]?.text?.pt : null;
  const hint = e.revealed && matched && normalizeLoose(matched) !== normalizeLoose(e.answer) ? `<small>= ${esc(matched)}</small>` : "";
  cls.push(e.revealed ? "shown" : "hidden-pts");
  if (e.revealed && e.points === 0) cls.push("zero");
  return `<div class="${cls.join(" ")}" data-p="${p}" data-q="${q}" role="button" tabindex="0"
      aria-label="${esc(text)}${e.revealed ? ", " + e.points + " pontos" : ", pontos por revelar"}">
      <span class="fm-ans">${esc(text)}${hint}</span>
      <span class="fm-pts">${e.revealed ? e.points : "?"}</span></div>`;
}

const normalizeLoose = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

function renderFastMoney(prev) {
  const fm = state.phase === "fastmoney" ? state.fastMoney : null;
  gameEl.classList.toggle("hidden", !!fm);
  fmEl.classList.toggle("hidden", !fm);
  if (!fm) {
    fmStopClock();
    return;
  }
  if (!prev || prev.phase !== "fastmoney") cardEl.classList.remove("phase-enter");

  // Header: team, player, clock, total.
  fmTeamEl.textContent = `⚡ ${state.teams?.[fm.team]?.name ?? ""}`;
  fmPlayerEl.textContent = fm.done ? "Fim da ronda" : `Jogador ${fm.player + 1}`;
  if (fmClock.player !== fm.player) {
    fmStopClock();
    fmClock.player = fm.player;
    fmClock.left = fm.seconds?.[fm.player] ?? 20;
  }
  renderFmClock();
  fmTargetEl.textContent = `/ ${fm.target}`;
  const from = displayed.fmTotal ?? fm.total;
  tween(fmTotalEl, from, fm.total, (v) => String(v));
  displayed.fmTotal = fm.total;
  fmTotalEl.parentElement.classList.toggle("won", fm.won);

  // Board: 5 rows x (question | player 1 | player 2).
  const lo = state.lastOutcome;
  const flipKey = lo?.kind === "fm-reveal" || lo?.kind === "fm-judge" ? `${lo.player}:${lo.question}` : null;
  const boardKey = JSON.stringify([fm, fmSelected]);
  if (boardKey !== fmLastBoardKey) {
    fmLastBoardKey = boardKey;
    fmBoardEl.innerHTML =
      `<div class="fm-head"><span></span><span>Jogador 1</span><span>Jogador 2</span></div>` +
      fm.rows
        .map((row, q) => {
          const cells = [0, 1].map((p) => fmCell(fm, row, q, p)).join("");
          return `<div class="fm-row"><div class="fm-q"><b>${q + 1}</b> ${esc(row.question.pt)}</div>${cells}</div>`;
        })
        .join("");
    if (flipKey && !quiet) {
      const [p, q] = flipKey.split(":");
      fmBoardEl.querySelector(`.fm-cell[data-p="${p}"][data-q="${q}"]`)?.classList.add("flip-in");
    }
  }

  // Controls.
  const q = fm.done ? null : fmCurrentQuestion(fm);
  const canType = q != null && !busy;
  fmInputEl.disabled = !canType;
  fmSubmitBtn.disabled = !canType;
  fmPassBtn.disabled = !canType;
  fmInputLabelEl.textContent = q != null ? `Resposta à pergunta ${q + 1}` : "Resposta do jogador";
  fmInputEl.placeholder =
    q != null
      ? `${q + 1}. ${fm.rows[q].question.pt.toUpperCase()}…`
      : fm.done ? "RONDA TERMINADA" : "TODAS AS PERGUNTAS RESPONDIDAS: REVELA OS PONTOS 👀";
  fmRevealBtn.disabled = busy || !fmNextToReveal(fm);
  const allAnswered = fm.rows.every((r) => r.entries[0]);
  fmNextPlayerBtn.classList.toggle("hidden", fm.player !== 0);
  fmNextPlayerBtn.disabled = busy || !allAnswered;
  fmUndoBtn.disabled = busy || !state.canUndo;
  fmClockBtn.disabled = fm.done;

  renderFmFeedback(fm, prev);
}

function fmFeedbackFor(o, fm) {
  if (!o) return { msg: "", cls: "" };
  const short = Math.max(0, fm.target - fm.total);
  switch (o.kind) {
    case "fm-start":
      return { msg: "⚡ Jogador 1, prepara-te! O jogador 2 sai da sala 🙈", cls: "gold" };
    case "fm-answer":
      return { msg: o.passed ? "⏭ Passou: fica sem resposta" : "✍️ Resposta registada", cls: "" };
    case "fm-duplicate":
      return { msg: `🔁 “${o.guess}” já foi dita pelo jogador 1. Diz outra!`, cls: "bad" };
    case "fm-player":
      return { msg: "👤 Chamem o jogador 2! Não pode repetir as respostas do primeiro.", cls: "gold" };
    case "fm-judge":
      return { msg: `⚖️ Afinal vale ${o.points} pontos`, cls: "" };
    case "fm-reveal":
      if (o.won) return { msg: `🎉 ${fm.total} pontos! ${state.teams?.[fm.team]?.name ?? ""} ganha a Ronda Relâmpago!`, cls: "gold" };
      if (o.done) return { msg: `😬 Ficaram a ${short} pontos dos ${fm.target}. Para o ano há mais!`, cls: "bad" };
      return o.points > 0 ? { msg: `✅ ${o.points} pontos!`, cls: "good" } : { msg: "❌ 0 pontos", cls: "bad" };
    default:
      return { msg: "", cls: "" };
  }
}

function renderFmFeedback(fm, prev) {
  const o = state.lastOutcome;
  const key = JSON.stringify(o);
  const { msg, cls } = fmFeedbackFor(o, fm);
  fmFeedbackEl.textContent = msg;
  fmFeedbackEl.className = "feedback" + (cls ? " " + cls : "");
  if (prev && key !== fmLastOutcomeKey && o && !quiet) {
    fmFeedbackEl.classList.add("pop");
    switch (o.kind) {
      case "fm-start":
      case "fm-player":
        sfx.reveal();
        break;
      case "fm-duplicate":
        sfx.buzzer();
        break;
      case "fm-reveal": {
        const wasWon = (prev.fastMoney?.total ?? 0) >= fm.target;
        if (o.won && !wasWon) {
          sfx.win();
          burst();
        } else if (o.points > 0) {
          sfx.reveal();
          setTimeout(() => sfx.correct(), 260);
        } else sfx.wrong();
        break;
      }
      case "fm-judge":
        sfx.correct();
        break;
    }
  }
  fmLastOutcomeKey = key;
}

/* Clock: client-side only (20 s for player 1, 25 s for player 2), ends with the buzzer. */

function renderFmClock() {
  const left = fmClock.left ?? 0;
  fmClockEl.textContent = String(left);
  fmClockEl.classList.toggle("running", !!fmClock.timer);
  fmClockEl.classList.toggle("low", !!fmClock.timer && left <= 5);
  fmClockEl.classList.toggle("out", left === 0);
  fmClockBtn.textContent = fmClock.timer ? "⏸ Parar relógio" : left === 0 ? "↺ Repor relógio" : "⏱ Iniciar relógio";
}

function fmStopClock() {
  if (fmClock.timer) clearInterval(fmClock.timer);
  fmClock.timer = null;
}

fmClockBtn.addEventListener("click", () => {
  const fm = state?.fastMoney;
  if (!fm) return;
  if (fmClock.timer) {
    fmStopClock();
  } else {
    if (!fmClock.left) fmClock.left = fm.seconds?.[fm.player] ?? 20;
    else {
      fmClock.timer = setInterval(() => {
        fmClock.left = Math.max(0, (fmClock.left ?? 0) - 1);
        if (fmClock.left === 0) {
          fmStopClock();
          sfx.buzzer();
        } else if (fmClock.left <= 5) sfx.beep(fmClock.left === 1);
        renderFmClock();
      }, 1000);
      fmInputEl.focus();
    }
  }
  renderFmClock();
});

async function fmRecord(answer) {
  const fm = state?.fastMoney;
  if (!fm || busy) return;
  const q = fmCurrentQuestion(fm);
  if (q == null) return;
  fmSelected = null;
  await hostAction("fm-answer", { question: q, answer });
  if (state?.lastOutcome?.kind !== "fm-duplicate") fmInputEl.value = "";
  if (!fmInputEl.disabled) fmInputEl.focus();
}

fmFormEl.addEventListener("submit", (e) => {
  e.preventDefault();
  const answer = fmInputEl.value.trim();
  if (answer) fmRecord(answer);
});
fmPassBtn.addEventListener("click", () => fmRecord(""));
fmRevealBtn.addEventListener("click", () => {
  const next = state?.fastMoney && fmNextToReveal(state.fastMoney);
  if (next) hostAction("fm-reveal", next);
});
fmNextPlayerBtn.addEventListener("click", () => hostAction("fm-next-player"));
fmUndoBtn.addEventListener("click", () => hostAction("undo"));
fmNewGameBtn.addEventListener("click", () => openSetupForNewGame());

/** Click a cell: empty/unrevealed answer of the current player = (re)answer it; hidden points = reveal; shown = judge. */
function fmCellClick(cell) {
  const fm = state?.fastMoney;
  if (!fm || busy || !cell?.dataset.p) return;
  const p = Number(cell.dataset.p);
  const q = Number(cell.dataset.q);
  const e = fm.rows[q]?.entries[p];
  if (!e) {
    if (p === fm.player) {
      fmSelected = q;
      fmLastBoardKey = null;
      renderFastMoney(state);
      fmInputEl.focus();
    }
    return;
  }
  if (!e.revealed) return hostAction("fm-reveal", { player: p, question: q });
  openFmJudge(p, q);
}
fmBoardEl.addEventListener("click", (e) => fmCellClick(e.target.closest(".fm-cell")));
fmBoardEl.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const cell = e.target.closest(".fm-cell");
  if (cell) {
    e.preventDefault();
    fmCellClick(cell);
  }
});

function openFmJudge(player, question) {
  const row = state.fastMoney.rows[question];
  const e = row.entries[player];
  fmJudging = { player, question };
  fmJudgeQEl.textContent = `${question + 1}. ${row.question.pt} — “${e.passed ? "passou" : e.answer}”`;
  fmJudgeListEl.innerHTML = "";
  const options = [...row.answers.map((a, i) => ({ i, label: `${a.text.pt}`, pts: a.points })), { i: null, label: "Sem pontos", pts: 0 }];
  for (const o of options) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fm-judge-opt" + (o.i === e.slotIndex ? " current" : "");
    b.innerHTML = `<span>${esc(o.label)}</span><b>${o.pts}</b>`;
    b.addEventListener("click", async () => {
      closeFmJudge();
      await hostAction("fm-judge", { player, question, slotIndex: o.i });
    });
    fmJudgeListEl.appendChild(b);
  }
  fmJudgeEl.classList.remove("hidden");
  fmJudgeCloseBtn.focus();
}

function closeFmJudge() {
  fmJudging = null;
  fmJudgeEl.classList.add("hidden");
}
fmJudgeCloseBtn.addEventListener("click", closeFmJudge);
fmJudgeEl.addEventListener("click", (e) => {
  if (e.target === fmJudgeEl) closeFmJudge();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && fmJudging) closeFmJudge();
});

/* ---------------- Bootstrap ---------------- */

async function bootstrap() {
  try { cfg = await api("/api/config"); } catch { cfg = null; }
  setHeader();
  makeBulbs();
  makeSnow();
  syncMute();
  mountRules();

  // Setup homepage: branding + deck size (this page is the host, so /api/surveys is fine here).
  setupTitleEl.textContent = "🎄 " + (cfg?.title?.pt ?? "Feud de Natal");
  setupTagEl.textContent = [cfg?.tagline?.pt, cfg?.familyName?.pt].filter(Boolean).join(" — ");
  try {
    const s = await api("/api/surveys");
    setupDeckEl.textContent = `🎁 ${s.surveys.length} perguntas no baralho`;
    roundsInputEl.max = String(s.surveys.length);
    if (Number(roundsInputEl.value) > s.surveys.length) roundsInputEl.value = String(s.surveys.length);
  } catch { setupDeckEl.textContent = ""; }
  renderTeamInputs();

  // If a game from a previous visit still exists, offer to continue it on the homepage.
  try { gameId = localStorage.getItem(GID_KEY); } catch { gameId = null; }
  if (gameId) {
    try {
      await api(`/api/game/${gameId}`);
      resumeBtn.classList.remove("hidden");
    } catch {
      gameId = null;
      try { localStorage.removeItem(GID_KEY); } catch { /* ignore */ }
    }
  }

  showSetup(); // the game only starts from the homepage form
  setInterval(refresh, 1000); // ~1s polling to stay in sync (no-op while the setup screen is open)
}

bootstrap();
