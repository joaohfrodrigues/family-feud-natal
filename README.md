# Feud de Natal · Christmas Feud

Family Feud-style party game for the Rodrigues family Christmas, hosted on a
Cloudflare Worker. Structure mirrored from `life-timeline-game` (the birthday game).

## Layout

```
src/
  deck/       game data, validated at import time (fails the build if malformed)
    config.json      branding (PT/EN) — safe for the client
    questions.json   the playable deck (curated, PT) — EDIT THIS to add questions
    pool.json        ~1,000 surveys machine-translated from the US source CSV (.source/).
                     NOT played: raw material to adapt by hand into questions.json
    index.ts         exports DECK (validated)
    config.ts        exports CONFIG (validated)
  shared/     types + zod schemas + the pure game engine, unit-tested
  worker/     Cloudflare Worker entry + GameRoom Durable Object (one per game, with undo history)
public/
  index.html  setup homepage (teams, number of questions, target score, shuffle) + host board
  app.js      board logic (plain JS, no build step)
```

## Host API

```
POST /api/game  { teamNames?, rounds?, targetScore?, shuffle? } -> 201 { id }
GET  /api/game/:id                          -> state (host only: holds the answers)
POST /api/game/:id/guess        { answer }  -> { outcome, state }
POST /api/game/:id/steal        { answer }  -> { outcome, state }
POST /api/game/:id/strike                   -> { outcome, state }  host-called miss / failed steal
POST /api/game/:id/force-reveal { index }   -> { outcome, state }  host judges a match
POST /api/game/:id/uncover      { index? }  -> { outcome, state }  after the round, no points
POST /api/game/:id/undo                     -> { outcome: null, state }
POST /api/game/:id/next                     -> { outcome, state }
```

`shuffle` defaults to `true`: the deck is shuffled per game (seeded from the game
id, injected RNG — the engine stays pure). All errors are
`{ "error": { "code", "message", "params?" } }` — `message` is English debug text;
the UI localizes by `code` (see `errPt` in `public/app.js`), so PT is what users see.

## Run locally

```sh
pnpm install
pnpm dev          # http://localhost:5173 (host board on /)
pnpm test         # deck validation tests
```

## Deploy

```sh
pnpm run deploy   # vite build + wrangler deploy → *.workers.dev
```

## Edit the questions (JSON)

Each survey in `src/deck/questions.json`:

```json
{
  "id": "q17",
  "question": { "pt": "Diz algo que a família Rodrigues discute sempre no Natal", "en": "..." },
  "answers": [
    { "text": { "pt": "A televisão", "en": "The TV" }, "points": 35 },
    { "text": { "pt": "Política", "en": "Politics" }, "points": 20 }
  ]
}
```

Rules enforced by the zod schema (`src/shared/feud.ts`): unique `id`, 4-8 answers,
points 1-100 per answer, answers get sorted by points automatically. `pnpm test`
and the build fail if the JSON is invalid, so a typo can never break game day.

The game only reads `questions.json`. `pool.json` has many surveys in the same
shape, but they are machine translations of US surveys (odd phrasing, US-only
answers, some adult themes): pick one, fix it by hand, and copy it over.

## Next steps (mirroring life-timeline-game)

- Phones join via QR code (the GameRoom Durable Object is already there)
- `src/client/`: React host console + player phones, i18n PT/EN, sfx
- Fast Money round at the end
