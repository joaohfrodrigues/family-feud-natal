# Feud de Natal · Christmas Feud

Family Feud-style party game for the Rodrigues family Christmas, hosted on a
Cloudflare Worker. Structure mirrored from `life-timeline-game` (the birthday game).

## Layout

```
src/
  deck/       game data, validated at import time (fails the build if malformed)
    config.json      branding (PT/EN) — safe for the client
    questions.json   the survey deck — EDIT THIS to add questions later
    index.ts         exports DECK (validated)
    config.ts        exports CONFIG (validated)
  shared/     types + zod schemas + pure helpers, unit-tested (feud.ts, feud.test.ts)
  worker/     Cloudflare Worker entry: /api/config, /api/surveys (host screen only)
public/
  index.html  setup homepage (team names, target score, shuffle) + host board:
              click a slot to reveal an answer and its points
```

## Host API

```
POST /api/game  { teamNames?, targetScore?, shuffle? } -> 201 { id }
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

To use an external dataset (e.g. ProtoQA), convert it into this same JSON shape
and drop it in — the game only reads `questions.json`.

## Next steps (mirroring life-timeline-game)

- `src/worker/game-room.ts`: Durable Object room with partyserver, phones join via QR code
- `src/client/`: React host console + player phones, i18n PT/EN, sfx
- Fast Money round at the end
