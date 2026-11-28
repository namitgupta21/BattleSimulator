import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BattleSanitizer } from "../src/battle/fog-of-war.js";
import { NativeEngineAdapter, type EngineTeamData } from "@pokemon/engine-binding";
import { AIDataCatalog } from "@pokemon/ai";

describe("Hidden Information & Fog of War", () => {
  const sampleEngineTeam: EngineTeamData = {
    activeIndex: 0,
    pokemon: [
      {
        speciesId: "charizard",
        name: "Charizard",
        level: 50,
        currentHp: 120,
        maxHp: 153,
        status: "NONE",
        sleepTurns: 0,
        statStages: { attack: 0, defense: 0, special: 0, speed: 0, accuracy: 0, evasion: 0 },
        moves: [
          { id: "flamethrower", currentPp: 15, maxPp: 15 },
          { id: "slash", currentPp: 20, maxPp: 20 },
          { id: "earthquake", currentPp: 10, maxPp: 10 },
          { id: "swords_dance", currentPp: 30, maxPp: 30 },
        ],
      },
      {
        speciesId: "snorlax",
        name: "Snorlax",
        level: 50,
        currentHp: 230,
        maxHp: 230,
        status: "NONE",
        sleepTurns: 0,
        statStages: { attack: 0, defense: 0, special: 0, speed: 0, accuracy: 0, evasion: 0 },
        moves: [
          { id: "body_slam", currentPp: 15, maxPp: 15 },
          { id: "rest", currentPp: 10, maxPp: 10 },
        ],
      },
      {
        speciesId: "alakazam",
        name: "Alakazam",
        level: 50,
        currentHp: 0,
        maxHp: 130,
        status: "NONE",
        sleepTurns: 0,
        statStages: { attack: 0, defense: 0, special: 0, speed: 0, accuracy: 0, evasion: 0 },
        moves: [
          { id: "psychic", currentPp: 10, maxPp: 10 },
        ],
      },
    ],
  };

  it("proves opponent public view never leaks exact HP, bench details, or unrevealed moves", () => {
    const revealedMoves = new Set<string>(["flamethrower"]);
    const opponentView = BattleSanitizer.getOpponentPublicState(sampleEngineTeam, revealedMoves);

    // 1. Team counts are present, but individual bench details are strictly stripped
    assert.strictEqual(opponentView.totalTeamSize, 3);
    assert.strictEqual(opponentView.aliveCount, 2);
    assert.strictEqual(opponentView.faintedCount, 1);
    assert.strictEqual((opponentView as any).pokemon, undefined);
    assert.strictEqual((opponentView as any).bench, undefined);

    // 2. Active Pokemon has hpPercent, not raw currentHp/maxHp numbers
    assert.ok(opponentView.active !== null);
    assert.strictEqual(opponentView.active?.speciesId, "charizard");
    assert.strictEqual(opponentView.active?.hpPercent, 79); // Math.ceil(120 / 153 * 100)
    assert.strictEqual((opponentView.active as any).currentHp, undefined);
    assert.strictEqual((opponentView.active as any).maxHp, undefined);

    // 3. Active Pokemon exposes ONLY revealed moves
    assert.deepStrictEqual(opponentView.active?.revealedMoves, ["flamethrower"]);
    assert.strictEqual((opponentView.active as any).moves, undefined);

    // Ensure hidden moves (slash, earthquake, swords_dance) and bench pokemon (snorlax, alakazam) never appear anywhere
    const serialized = JSON.stringify(opponentView);
    assert.strictEqual(serialized.includes("slash"), false, "Unrevealed move 'slash' must not appear");
    assert.strictEqual(serialized.includes("earthquake"), false, "Unrevealed move 'earthquake' must not appear");
    assert.strictEqual(serialized.includes("swords_dance"), false, "Unrevealed move 'swords_dance' must not appear");
    assert.strictEqual(serialized.includes("snorlax"), false, "Bench pokemon 'snorlax' must not appear");
    assert.strictEqual(serialized.includes("alakazam"), false, "Bench pokemon 'alakazam' must not appear");
  });

  it("includes only previously seen bench pokemon in revealedBench when seenIndices is tracked", () => {
    const revealedMoves = new Set<string>(["flamethrower"]);
    const seenIndices = new Set<number>([0, 2]); // Charizard active, Alakazam previously seen & fainted; Snorlax unseen
    const opponentView = BattleSanitizer.getOpponentPublicState(
      sampleEngineTeam,
      revealedMoves,
      seenIndices
    );

    assert.ok(Array.isArray(opponentView.revealedBench));
    assert.strictEqual(opponentView.revealedBench.length, 1);
    assert.strictEqual(opponentView.revealedBench[0].speciesId, "alakazam");
    assert.strictEqual(opponentView.revealedBench[0].level, 50);
    assert.strictEqual(opponentView.revealedBench[0].hpPercent, 0);
    assert.strictEqual((opponentView.revealedBench[0] as any).currentHp, undefined);

    const serialized = JSON.stringify(opponentView);
    assert.strictEqual(serialized.includes("snorlax"), false, "Unseen bench pokemon 'snorlax' must remain hidden");
  });

  it("populates public species types and own move metadata when catalog is supplied without leaking hidden fields", () => {
    const adapter = new NativeEngineAdapter();
    adapter.loadData();
    const catalog = new AIDataCatalog(adapter.getDataCatalog());

    const playerMon = BattleSanitizer.toPlayerPokemon(sampleEngineTeam.pokemon[0], catalog);
    assert.deepStrictEqual(playerMon.types, ["Fire", "Flying"]);
    assert.strictEqual(playerMon.moves[0].id, "flamethrower");
    assert.strictEqual(playerMon.moves[0].name, "Flamethrower");
    assert.strictEqual(playerMon.moves[0].type, "Fire");
    assert.strictEqual(playerMon.moves[0].basePower, 95);

    const oppView = BattleSanitizer.getOpponentPublicState(
      sampleEngineTeam,
      new Set(["flamethrower"]),
      new Set([0]),
      catalog
    );
    assert.deepStrictEqual(oppView.active?.types, ["Fire", "Flying"]);
    assert.deepStrictEqual(oppView.active?.revealedMoves, ["flamethrower"]);
    assert.strictEqual((oppView.active as any).moves, undefined);
    assert.strictEqual(JSON.stringify(oppView).includes("earthquake"), false);
  });
});
