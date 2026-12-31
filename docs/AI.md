# Phase 4A: AI Opponents, Fog-of-War & Single-Player Architecture

This document covers the design, constraints, and usage of the **Gen 1 AI stack** (`@pokemon/ai`), the **Single-Player server seat** (`BotParticipant` in `@pokemon/server`), the **Pokédex single-player screens** (`@pokemon/client`), and the **offline evaluation & trajectory harness** (`@pokemon/ai-arena`).

---

## 1. Core Architectural Guarantees

1. **Zero Duplicate Gen 1 Formulas in TypeScript**:
   - All damage, accuracy, crit threshold, STAB, burn attack halving, paralysis speed quartering, and Gen 1 type-chart lookups come directly from the C++ engine via `Gen1DamageCalculator::estimate(...)` and N-API binding `EngineAdapter.estimateDamage(query)`.
   - `Gen1DamageCalculator::estimate(...)` is **read-only** and **RNG-free**: it computes exact min/max normal & crit damage bounds across all Gen 1 roll factors `[217..255]` plus accuracy-weighted expected damage (`hitChance * ((1 - critChance) * normalMean + critChance * critMean)`).

2. **Strict Fog-of-War (`BattleAIView`)**:
   - `BattleAIView` in `@pokemon/ai` is derived directly via `Pick<TurnResultPayload, ...> & Pick<TurnPromptPayload, ...>` from `@pokemon/protocol`. There is no separate parallel AI state type and no access to hidden opponent bench species, exact opponent HP integers, or unrevealed opponent moves.
   - `BattleSanitizer` (`apps/server/src/fog-of-war.ts`) populates public `types` and move metadata (`name`, `type`, `basePower`, `accuracy`) cleanly from static Gen 1 catalogs for both human sockets and bots.
   - For unrevealed opponent move slots, both threat estimation (`evaluatePublicOpponentThreat` in `HeuristicAI`) and `extractStateFeatures` only inspect `opponentPublic.active.revealedMoves` plus a documented type-based STAB proxy map (`ASSUMED_FOE_STAB_MOVE_BY_TYPE` in `packages/ai/src/dataCatalog.ts`). Metamorphic tests in `packages/ai/test/ai.test.ts` fuzz opponent hidden moves and verify that both extracted features and AI decisions remain invariant.

3. **Hexagonal Bot Seats & Deterministic Replays**:
   - `BattleOrchestrator` communicates with both human sockets (`SocketParticipant`) and bots (`BotParticipant`) exclusively through `BattleParticipantPort`.
   - Single-player rooms use `Room.kind = "pve"`: auto-ready bot seat, configurable human turn move timer (`timerEnabled`, bot never subject to human move timer), deterministic bot RNG (`createSeededRng(battleSeed, trainer.id)`), and configurable thinking delay (`600–1500 ms` scaled by `BOT_DELAY_MULTIPLIER`, set to `0` in automated tests).
   - Resource safety: concurrent PvE battles are capped (default `20` via `MAX_CONCURRENT_PVE_BATTLES`), each bot decision has a `50 ms` wall-clock compute budget wrapped by `FallbackAI`, per-socket `sp:*` requests are rate-limited, and PvE rooms enforce a **30-minute inactivity timeout** (`PVE_INACTIVITY_TIMEOUT_MS`) even when the turn timer is disabled.

---

## 2. AI Implementations (`packages/ai`)

- **`RandomAI`**: Uniformly selects among `legalActions` using `ctx.rng`.
- **`GreedyDamageAI`**: Scores damaging moves via `estimateDamage` against visible opponent HP (`expectedDamage / oppVisHp`), falling back to type advantage on forced switches. Never uses tactical switches, status, or healing.
- **`HeuristicAI`**: Profile-driven tactical evaluator decomposing each candidate action into explicit named `ScoreComponents` (`damage`, `koBonus`, `speedEdge`, `typeMatchup`, `statusValue`, `statBoostValue`, `healValue`, `uselessMovePenalty`, `switchValue`, `switchLoopPenalty`):
  - Accuracy-weighted KO urgency (`hitChance²` weighting on guaranteed KOs and overkill capping so reliable moves such as `Thunderbolt` win over `Thunder` when both KO).
  - Status & healing evaluation (prioritizing Gen 1 `SLP`/`PAR`, damping status/setup turns when already threatening fast KOs or about to faint, penalizing redundant status on immune/already-statused targets and pointless boosting).
  - Voluntary & forced switch logic with hysteresis (`AIBattleMemory` cooldowns on recent switches and flip-flops) and tempo awareness (staying in with a slower dying active Pokémon to take the free switch-in instead of sacrificing switch-in HP).
  - Controlled variety via softmax sampling (`temperature`) and non-catastrophic `mistakeRate`.
- **`FallbackAI`**: Decorator enforcing wall-clock deadlines (`deadlineMs`, disabled in arena via `enforceWallClock: false` where count-based `maxOperations` caps compute deterministically), `AbortSignal`, error recovery, and legality validation. On any primary failure or illegal output, falls back to `RandomAI` so no battle can ever stall or forfeit due to an AI fault.

---

## 3. Trainer Roster Data & Adding Trainers

Trainer definitions live in [`data/trainers.json`](../data/trainers.json) and are Zod-validated plus compiled through `NativeEngineAdapter.buildTeam(...)` on server startup (`loadAndValidateTrainerRoster`). Any unknown species ID, unknown move ID, duplicate move on a member, or `team.length !== teamSize` mismatch fails loudly at startup. Only non-sensitive `TrainerSummary` metadata (`id`, `name`, `specialtyType`, `tier`, `difficultyLabel`, `teamSize`, `tagline`) is sent to clients.

Adding or tuning a trainer is a **data-only change** in `data/trainers.json`:
1. Append a new trainer object with unique `id`, sequential `tier`, `teamSize` (`1–6`), `team` entries (`speciesId`, `level: 50`, 1–4 Gen 1 `moves` present in `data/moves.json`), and an `aiProfile` (`baseType`, `temperature`, `mistakeRate`, `switchTendency`, `weights`).
2. Verify immediately against the C++ engine and benchmark curve:
   ```bash
   npm run build
   npm run test --workspace=@pokemon/ai-arena
   node tools/ai-arena/dist/src/cli.js --mode matchup --p1 greedy --p2 <trainerId> --games 150 --team-size <size> --jobs 4
   ```

---

## 4. State Features (`StateFeatures` v`1.0.0`) & JSONL Trajectory Logging

`extractStateFeatures(view, action, estimateDamage, catalog)` in `packages/ai/src/features.ts` produces a fixed-length normalized vector (`FEATURE_NAMES.length = 87`, `FEATURE_SCHEMA_VERSION = "1.0.0"`) built strictly from `BattleAIView` + public catalogs + read-only `estimateDamage`.

`tools/ai-arena` supports offline self-play evaluation and JSONL trajectory export for future Phase 4B+ offline work:

```bash
# CI smoke test (zero fallbacks, zero illegal actions, determinism check)
npm run arena:smoke

# Full baseline ladder at team size 6
node tools/ai-arena/dist/src/cli.js --mode ladder --games 150 --team-size 6 --seed 2026 --jobs 4

# Full 13-trainer benchmark sweep (Table A + Table B)
node tools/ai-arena/dist/src/cli.js --mode trainers --games 150 --seed 2026 --jobs 4

# Export public-view JSONL decision trajectories with deterministic epsilon/softmax exploration
node tools/ai-arena/dist/src/cli.js --mode matchup --p1 heuristic --p2 greedy --games 50 --team-size 6 --seed 1000 --epsilon 0.1 --temp 4 --log-jsonl data/trajectories/sample.jsonl
```

JSONL header records include `schemaVersion`, `featureSchemaVersion`, `featureNames`, `engineVersion`, `datasetVersion` (SHA-256 of `data/*.json`), `rosterVersion`, `seedBase`, `epsilon`, and `temperature`. Each decision line records both players' **public `BattleAIView`**, candidate feature vectors, chosen action, and the backfilled game outcome (`"win" | "loss" | "draw"`).

---

## 5. Single-Player Protocol & Client Progress

- **Flow**: Client emits `sp:prepare { opponentId, timerEnabled, playerName }` -> receives `sp:preview` -> optional up to **2x** `sp:reroll` -> `sp:start { opponentId, timerEnabled }`. Seeds and preview teams live exclusively on the server and expire on start, socket disconnect, or timeout; `sp:start` without a valid preview fails with a typed error.
- **Versioned Single-Player Player Team Policy (`SP_TEAM_POLICY_VERSION = "1.0.0"`)**: Implemented in [`packages/ai/src/spTeamPolicy.ts`](../packages/ai/src/spTeamPolicy.ts) (`generateSinglePlayerTeam`) and shared identically by server `sp:prepare`/`sp:reroll` and `tools/ai-arena` Table B. Keeps shared C++ `TeamGenerator` and PvP completely untouched, while enforcing tier-scaled minimum Gen 1 BST floors and guaranteeing at least one decent damaging move (`power >= minDecentMovePower` or fixed-level `SetDamageLevel`) per Pokémon:
  - Tiers 1–2 (`Brock`, `Misty`): `minBst >= 260`, `minDecentMovePower >= 50`
  - Tiers 3–4 (`Lt. Surge`, `Erika`): `minBst >= 305`, `minDecentMovePower >= 55`
  - Tiers 5–8 (`Koga`–`Giovanni`): `minBst >= 345`, `minDecentMovePower >= 60`
  - Tiers 9–12 (`Lorelei`–`Lance`): `minBst >= 365`, `minDecentMovePower >= 60`
  - Tier 13 (`Blue`): `minBst >= 410`, `minDecentMovePower >= 65`
- **Container & CI Hardening**: Server logs startup roster validation (`Validated 13 single-player trainers`), accepts `TRAINER_ROSTER_PATH` env override for container invalid-roster startup verification in CI, enforces `CI_REQUIRE_LOOPBACK=1` so CI Socket.IO loopback integration tests fail instead of skipping, and runs both PvP and PvE (`sp:roster_get` -> `sp:prepare` -> `sp:start` -> turn resolution -> `/replay/:id`) inside `tools/smoke-test.mjs`.
- **Campaign Persistence**: Recorded strictly client-side via `ProgressStore` (`LocalStorageProgressStore` key `"pokemon_singleplayer_progress"`) tracking beaten trainer IDs cleanly behind a swappable interface for future server accounts.
