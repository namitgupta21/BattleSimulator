import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NativeEngineAdapter } from "@pokemon/engine-binding";
import {
  AIDataCatalog,
  FEATURE_NAMES,
  FEATURE_SCHEMA_VERSION,
  GreedyDamageAI,
  HeuristicAI,
  RandomAI,
  loadAndValidateTrainerRoster,
} from "@pokemon/ai";
import { runPairedArenaMatchup } from "../src/runner.js";
import {
  ARENA_LOG_SCHEMA_VERSION,
  JsonlArenaLogger,
  resolveArenaMetadataVersions,
  type ArenaDecisionRecord,
  type ArenaLogHeader,
} from "../src/logger.js";

const adapter = new NativeEngineAdapter();
adapter.loadData();
const catalog = new AIDataCatalog(adapter.getDataCatalog());

describe("@pokemon/ai-arena", () => {
  it("validates all 13 trainer rosters through C++ buildTeam and fails loudly on invalid entries", () => {
    const roster = loadAndValidateTrainerRoster(adapter);
    assert.strictEqual(roster.trainers.length, 13);
    assert.strictEqual(roster.trainers[0].id, "brock");
    assert.strictEqual(roster.trainers[0].teamSize, 2);
    assert.strictEqual(roster.trainers[12].id, "blue");
    assert.strictEqual(roster.trainers[12].teamSize, 6);

    // Write deliberately broken roster to temp dir and assert loud startup error
    const tmpFile = path.join(os.tmpdir(), `broken-trainers-${Date.now()}.json`);
    fs.writeFileSync(
      tmpFile,
      JSON.stringify({
        version: "1.0.0",
        trainers: [
          {
            ...roster.trainers[0],
            team: [
              { speciesId: "missingno", level: 50, moves: ["tackle"] },
              { speciesId: "onix", level: 50, moves: ["tackle"] },
            ],
          },
        ],
      })
    );
    try {
      assert.throws(() => loadAndValidateTrainerRoster(adapter, tmpFile), /Unknown speciesId/);
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  });

  it("produces deterministic matchup hashes and zero fallbacks/illegal actions", async () => {
    const statsA = await runPairedArenaMatchup({
      adapter,
      catalog,
      competitorA: { name: "Heuristic", createAI: () => new HeuristicAI("h") },
      competitorB: { name: "Random", createAI: () => new RandomAI() },
      pairedSeeds: 25,
      baseSeed: 500,
      teamSize: 3,
      maxOperations: 250,
    });
    const statsB = await runPairedArenaMatchup({
      adapter,
      catalog,
      competitorA: { name: "Heuristic", createAI: () => new HeuristicAI("h") },
      competitorB: { name: "Random", createAI: () => new RandomAI() },
      pairedSeeds: 25,
      baseSeed: 500,
      teamSize: 3,
      maxOperations: 250,
    });

    assert.strictEqual(statsA.fallbacks, 0);
    assert.strictEqual(statsA.illegalActions, 0);
    assert.strictEqual(statsA.errors, 0);
    assert.strictEqual(statsA.determinismVerified, true);
    assert.strictEqual(statsA.digest, statsB.digest);
    assert.ok(statsA.winRateA >= 0.8, `Expected Heuristic >= 80% vs Random, got ${statsA.winRateA}`);

    const gVsR = await runPairedArenaMatchup({
      adapter,
      catalog,
      competitorA: { name: "Greedy", createAI: () => new GreedyDamageAI() },
      competitorB: { name: "Random", createAI: () => new RandomAI() },
      pairedSeeds: 25,
      baseSeed: 900,
      teamSize: 3,
      maxOperations: 250,
    });
    assert.strictEqual(gVsR.fallbacks, 0);
    assert.ok(gVsR.winRateA >= 0.75);
  });

  it("writes schema-versioned public JSONL trajectories with backfilled outcomes and deterministic exploration", async () => {
    const tmpA = path.join(os.tmpdir(), `arena-traj-a-${Date.now()}.jsonl`);
    const tmpB = path.join(os.tmpdir(), `arena-traj-b-${Date.now()}.jsonl`);
    const roster = loadAndValidateTrainerRoster(adapter);
    const versions = resolveArenaMetadataVersions(roster.version);

    const runWithLogger = async (filePath: string) => {
      const logger = new JsonlArenaLogger(filePath, {
        ...versions,
        seedBase: 4242,
        epsilon: 0.15,
        temperature: 5,
      });
      try {
        return await runPairedArenaMatchup({
          adapter,
          catalog,
          competitorA: { name: "Heuristic", createAI: () => new HeuristicAI("h") },
          competitorB: { name: "Greedy", createAI: () => new GreedyDamageAI() },
          pairedSeeds: 2,
          baseSeed: 4242,
          teamSize: 2,
          logger,
          epsilon: 0.15,
          temperature: 5,
        });
      } finally {
        logger.close();
      }
    };

    try {
      const s1 = await runWithLogger(tmpA);
      const s2 = await runWithLogger(tmpB);
      assert.strictEqual(s1.digest, s2.digest);
      assert.strictEqual(s1.determinismVerified, true);

      const contentA = fs.readFileSync(tmpA, "utf-8");
      const contentB = fs.readFileSync(tmpB, "utf-8");
      assert.strictEqual(contentA, contentB);

      const lines = contentA.trim().split("\n").map((l) => JSON.parse(l) as ArenaLogHeader | ArenaDecisionRecord);
      assert.ok(lines.length > 5);

      const header = lines[0] as ArenaLogHeader;
      assert.strictEqual(header.recordType, "header");
      assert.strictEqual(header.schemaVersion, ARENA_LOG_SCHEMA_VERSION);
      assert.strictEqual(header.featureSchemaVersion, FEATURE_SCHEMA_VERSION);
      assert.strictEqual(header.featureNames.length, FEATURE_NAMES.length);
      assert.strictEqual(header.rosterVersion, roster.version);
      assert.strictEqual(header.epsilon, 0.15);
      assert.strictEqual(header.temperature, 5);

      const decisions = lines.slice(1) as ArenaDecisionRecord[];
      const seenSides = new Set(decisions.map((d) => d.side));
      assert.ok(seenSides.has("p1") && seenSides.has("p2"));

      for (const rec of decisions) {
        assert.strictEqual(rec.recordType, "decision");
        assert.strictEqual(rec.schemaVersion, ARENA_LOG_SCHEMA_VERSION);
        assert.strictEqual(rec.featureSchemaVersion, FEATURE_SCHEMA_VERSION);
        assert.ok(rec.outcome === "win" || rec.outcome === "loss" || rec.outcome === "draw");
        assert.ok(rec.chosenIndex >= 0 && rec.chosenIndex < rec.legalActions.length);
        assert.deepStrictEqual(rec.legalActions[rec.chosenIndex].action, rec.chosenAction);
        for (const cand of rec.legalActions) {
          assert.strictEqual(cand.features.length, FEATURE_NAMES.length);
        }
        // Public view fog-of-war sanity: opponentPublic never contains hidden team array
        assert.ok(!("team" in rec.view.opponentPublic));
      }
    } finally {
      fs.rmSync(tmpA, { force: true });
      fs.rmSync(tmpB, { force: true });
    }
  });
});
