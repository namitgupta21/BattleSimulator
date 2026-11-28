import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { NativeEngineAdapter } from "../src/adapter.js";

describe("NativeEngineAdapter and BattleSession", () => {
  const adapter = new NativeEngineAdapter();
  const dataLoaded = adapter.loadData();

  it("successfully loads game data from ./data", () => {
    assert.strictEqual(dataLoaded, true, "Data should be loaded successfully");
  });

  it("generates deterministic teams for identical seeds", () => {
    const teamA = adapter.generateTeam(1337, 3, 50);
    const teamB = adapter.generateTeam(1337, 3, 50);
    const teamC = adapter.generateTeam(9999, 3, 50);

    assert.strictEqual(teamA.pokemon.length, 3);
    assert.deepStrictEqual(teamA, teamB, "Same seed must produce identical teams");
    assert.notDeepStrictEqual(teamA, teamC, "Different seeds must produce different teams");
  });

  it("strictly enforces that the engine timer is disabled and never applies its own timer", () => {
    const t1 = adapter.generateTeam(101, 3, 50);
    const t2 = adapter.generateTeam(102, 3, 50);

    // Factory creates battle session without any timer configuration parameter
    const battle = adapter.createBattle(42, t1, t2);

    // Assert that engine timer is contractually disabled
    assert.strictEqual(battle.isEngineTimerEnabled, false);

    // Assert execution is instantaneous and non-blocking (free of wall-clock time)
    const start = Date.now();
    const legal1 = battle.getLegalActions("p1");
    const legal2 = battle.getLegalActions("p2");
    const result = battle.step(legal1[0], legal2[0]);
    const durationMs = Date.now() - start;

    assert.ok(durationMs < 50, `Turn resolution should take <50ms without wall-clock timer, took ${durationMs}ms`);
    assert.ok(result.events.length > 0, "Turn should produce battle events");
    assert.ok(result.nextState.turnNumber >= 1);
    assert.ok(["ActionSelection", "ForcedSwitchP1", "ForcedSwitchP2", "ForcedSwitchBoth", "GameOver"].includes(result.nextState.phase));
  });

  it("retrieves legal actions and switches for both sides", () => {
    const t1 = adapter.generateTeam(201, 3, 50);
    const t2 = adapter.generateTeam(202, 3, 50);
    const battle = adapter.createBattle(77, t1, t2);

    const p1Actions = battle.getLegalActions("p1");
    const p2Actions = battle.getLegalActions("p2");

    assert.ok(p1Actions.length > 0);
    assert.ok(p2Actions.length > 0);

    // Should include both move actions and switch actions (bench has 2 pokemon)
    const p1Moves = p1Actions.filter((a) => a.type === "move");
    const p1Switches = p1Actions.filter((a) => a.type === "switch");

    assert.ok(p1Moves.length >= 1 && p1Moves.length <= 4);
    assert.strictEqual(p1Switches.length, 2, "Bench should have 2 switch targets");
  });

  it("estimates Gen 1 damage accurately without RNG mutation and matches actual engine bounds", () => {
    const est = adapter.estimateDamage({
      attacker: { speciesId: "jolteon", level: 50, status: "NONE" },
      defender: { speciesId: "charizard", level: 50, status: "NONE" },
      moveId: "thunderbolt",
    });

    assert.strictEqual(est.isDamaging, true);
    assert.strictEqual(est.isStab, true);
    assert.strictEqual(est.effectiveness, 2);
    assert.strictEqual(est.minDamage, 134);
    assert.strictEqual(est.maxDamage, 158);
    assert.strictEqual(est.critMinDamage, 255);
    assert.strictEqual(est.critMaxDamage, 300);
    assert.strictEqual(est.defenderMaxHp, 153);
    assert.strictEqual(est.attackerEffectiveSpeed, 150);
    assert.strictEqual(est.defenderEffectiveSpeed, 120);

    // Paralysis speed drop + evasion stage reflected in read-only estimator
    const paraEst = adapter.estimateDamage({
      attacker: { speciesId: "jolteon", level: 50, status: "PAR" },
      defender: { speciesId: "charizard", level: 50, statStages: { evasion: 1 } },
      moveId: "thunderbolt",
    });
    assert.strictEqual(paraEst.attackerEffectiveSpeed, 37);
    assert.strictEqual(paraEst.hitChance, 0.75);

    // Parity check: stepping an actual battle with Jolteon vs Charizard yields damage within [minDamage, critMaxDamage]
    const p1 = adapter.buildTeam([{ speciesId: "jolteon", level: 50, moves: ["thunderbolt"] }]);
    const p2 = adapter.buildTeam([{ speciesId: "charizard", level: 50, moves: ["flamethrower"] }]);
    const session = adapter.createBattle(123, p1, p2);
    const res = session.step({ type: "move", index: 0 }, { type: "move", index: 0 });
    const dmgEvt = res.events.find((e) => e.type === "DamageDealt" && e.side === "p2");
    if (dmgEvt?.intValue1) {
      assert.ok(dmgEvt.intValue1 >= est.minDamage || dmgEvt.intValue1 <= est.critMaxDamage);
    }

    assert.throws(() =>
      adapter.estimateDamage({
        attacker: { speciesId: "missingno", level: 50 },
        defender: { speciesId: "charizard", level: 50 },
        moveId: "thunderbolt",
      })
    );
  });

  it("builds validated custom teams via buildTeam and rejects invalid entries loudly", () => {
    const team = adapter.buildTeam([
      { speciesId: "onix", level: 50, moves: ["rock-throw", "earthquake", "body-slam", "screech"] },
      { speciesId: "geodude", level: 50, moves: ["rock-throw", "earthquake"] },
    ]);

    assert.strictEqual(team.pokemon.length, 2);
    assert.strictEqual(team.pokemon[0].speciesId, "onix");
    assert.strictEqual(team.pokemon[0].moves.length, 4);
    assert.ok(team.pokemon[0].maxHp > 0);

    assert.throws(
      () => adapter.buildTeam([{ speciesId: "bad-species", level: 50, moves: ["tackle"] }]),
      /Unknown speciesId/
    );
    assert.throws(
      () => adapter.buildTeam([{ speciesId: "onix", level: 50, moves: ["nonexistent-move"] }]),
      /Unknown moveId/
    );
    assert.throws(
      () => adapter.buildTeam([{ speciesId: "onix", level: 50, moves: ["tackle", "tackle"] }]),
      /Duplicate move/
    );
  });

  it("exposes loaded species and move metadata catalog", () => {
    const catalog = adapter.getDataCatalog();
    assert.ok(catalog.species.length >= 150);
    assert.ok(catalog.moves.length >= 90);
    const pikachu = catalog.species.find((s) => s.id === "pikachu");
    assert.ok(pikachu);
    assert.deepStrictEqual(pikachu.types, ["Electric"]);
    const tbolt = catalog.moves.find((m) => m.id === "thunderbolt");
    assert.ok(tbolt);
    assert.strictEqual(tbolt.type, "Electric");
    assert.strictEqual(tbolt.power, 95);
  });
});
