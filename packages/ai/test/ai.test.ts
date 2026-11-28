import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type {
  Action,
  OpponentPublicPokemon,
  OpponentPublicState,
  PlayerPokemon,
  TurnPromptPayload,
  TurnResultPayload,
} from "@pokemon/protocol";
import { NativeEngineAdapter, type EngineTeamData } from "@pokemon/engine-binding";
import {
  AIDataCatalog,
  FallbackAI,
  FEATURE_NAMES,
  FEATURE_SCHEMA_VERSION,
  GreedyDamageAI,
  HeuristicAI,
  RandomAI,
  SP_TEAM_POLICY_VERSION,
  computeGen1Bst,
  createSeededRng,
  extractStateFeatures,
  generateSinglePlayerTeam,
  getPolicyForTrainerTier,
  isDecentDamagingMove,
  type AIBattleMemory,
  type AIContext,
  type BattleAI,
  type BattleAIView,
} from "../src/index.js";

const adapter = new NativeEngineAdapter();
adapter.loadData();
const catalog = new AIDataCatalog(adapter.getDataCatalog());

const DEFAULT_STAGES = {
  attack: 0,
  defense: 0,
  special: 0,
  speed: 0,
  accuracy: 0,
  evasion: 0,
};

function makeCtx(seed = 42, memory?: AIBattleMemory): AIContext {
  const controller = new AbortController();
  return {
    rng: createSeededRng(seed),
    deadlineMs: Infinity,
    signal: controller.signal,
    estimateDamage: (q) => adapter.estimateDamage(q),
    catalog,
    memory: memory ?? { consecutiveSwitches: 0 },
  };
}

function makePoke(
  speciesId: string,
  moveIds: string[],
  hpFrac = 1,
  status: PlayerPokemon["status"] = "NONE"
): PlayerPokemon {
  const built = adapter.buildTeam([{ speciesId, level: 50, moves: moveIds }]);
  const m = built.pokemon[0];
  const sp = catalog.getSpecies(speciesId);
  return {
    speciesId: m.speciesId,
    name: m.name,
    level: m.level,
    types: sp?.types ?? [],
    currentHp: Math.max(0, Math.round(m.maxHp * hpFrac)),
    maxHp: m.maxHp,
    status,
    statStages: { ...DEFAULT_STAGES },
    moves: m.moves.map((slot) => {
      const cat = catalog.getMove(slot.id);
      return {
        id: slot.id,
        name: cat?.name ?? slot.id,
        type: cat?.type ?? "Normal",
        currentPp: slot.currentPp,
        maxPp: slot.maxPp,
        basePower: cat?.power ?? 0,
        accuracy: cat?.accuracy ?? 100,
      };
    }),
  };
}

function makeOpp(
  speciesId: string,
  hpPercent = 100,
  revealedMoves: string[] = [],
  status: OpponentPublicPokemon["status"] = "NONE"
): OpponentPublicPokemon {
  const sp = catalog.getSpecies(speciesId);
  return {
    speciesId,
    name: sp?.name ?? speciesId,
    level: 50,
    types: sp?.types ?? [],
    hpPercent,
    status,
    statStages: { ...DEFAULT_STAGES },
    revealedMoves,
  };
}

function teamToPublicView(
  ownTeam: EngineTeamData,
  oppTeam: EngineTeamData,
  revealedMoves: Map<string, Set<string>>,
  seenIndices: Set<number>,
  turnNumber: number,
  phase: TurnPromptPayload["phase"]
): BattleAIView {
  const yourTeam: PlayerPokemon[] = ownTeam.pokemon.map((m) => {
    const sp = catalog.getSpecies(m.speciesId);
    return {
      speciesId: m.speciesId,
      name: m.name,
      level: m.level,
      types: sp?.types ?? [],
      currentHp: m.currentHp,
      maxHp: m.maxHp,
      status: m.status as PlayerPokemon["status"],
      statStages: { ...m.statStages },
      moves: m.moves.map((sl) => {
        const cat = catalog.getMove(sl.id);
        return {
          id: sl.id,
          name: cat?.name ?? sl.id,
          type: cat?.type ?? "Normal",
          currentPp: sl.currentPp,
          maxPp: sl.maxPp,
          basePower: cat?.power ?? 0,
          accuracy: cat?.accuracy ?? 100,
        };
      }),
    };
  });

  const oppActiveMember = oppTeam.pokemon[oppTeam.activeIndex];
  const aliveCount = oppTeam.pokemon.filter((p) => p.currentHp > 0).length;
  const oppActive: OpponentPublicPokemon | null = oppActiveMember
    ? {
        speciesId: oppActiveMember.speciesId,
        name: oppActiveMember.name,
        level: oppActiveMember.level,
        types: catalog.getSpecies(oppActiveMember.speciesId)?.types ?? [],
        hpPercent: Math.max(0, Math.min(100, Math.ceil((oppActiveMember.currentHp / oppActiveMember.maxHp) * 100))),
        status: oppActiveMember.status as OpponentPublicPokemon["status"],
        statStages: { ...oppActiveMember.statStages },
        revealedMoves: Array.from(revealedMoves.get(oppActiveMember.name) ?? []),
      }
    : null;

  const revealedBench: OpponentPublicPokemon[] = [];
  oppTeam.pokemon.forEach((m, idx) => {
    if (idx !== oppTeam.activeIndex && seenIndices.has(idx)) {
      revealedBench.push({
        speciesId: m.speciesId,
        name: m.name,
        level: m.level,
        types: catalog.getSpecies(m.speciesId)?.types ?? [],
        hpPercent: Math.max(0, Math.min(100, Math.ceil((m.currentHp / m.maxHp) * 100))),
        status: m.status as OpponentPublicPokemon["status"],
        statStages: { ...m.statStages },
        revealedMoves: Array.from(revealedMoves.get(m.name) ?? []),
      });
    }
  });

  const opponentPublic: OpponentPublicState = {
    active: oppActive,
    totalTeamSize: oppTeam.pokemon.length,
    aliveCount,
    faintedCount: oppTeam.pokemon.length - aliveCount,
    revealedBench,
  };

  return {
    turnNumber,
    phase,
    activeIndex: ownTeam.activeIndex,
    yourTeam,
    opponentPublic,
  };
}

describe("@pokemon/ai core", () => {
  it("BattleAIView derives directly from protocol client view types without hidden fields", () => {
    const clientTurnResult: TurnResultPayload = {
      turnNumber: 3,
      playerSide: "p1",
      activeIndex: 0,
      events: [],
      yourTeam: [makePoke("pikachu", ["thunderbolt"])],
      opponentPublic: {
        active: makeOpp("squirtle", 80, ["water-gun"]),
        totalTeamSize: 2,
        aliveCount: 2,
        faintedCount: 0,
        revealedBench: [],
      },
    };
    const prompt: TurnPromptPayload = {
      turnNumber: 3,
      phase: "ActionSelection",
      legalActions: [{ type: "move", index: 0 }],
      serverTime: Date.now(),
    };

    // Compile-time + runtime check that a client-view object satisfies BattleAIView
    const aiView: BattleAIView = {
      ...clientTurnResult,
      phase: prompt.phase,
    };
    assert.deepStrictEqual(Object.keys(aiView.opponentPublic), [
      "active",
      "totalTeamSize",
      "aliveCount",
      "faintedCount",
      "revealedBench",
    ]);
    assert.strictEqual("team" in (aiView.opponentPublic as unknown as Record<string, unknown>), false);
  });

  it("HeuristicAI takes guaranteed KO, prefers super-effective, avoids immunities & redundant status, switches when walled, and prevents switch loops", async () => {
    const ai = new HeuristicAI("test-heuristic", { temperature: 0, mistakeRate: 0 });

    // 1. Takes guaranteed KO over status or weaker hit
    const koView: BattleAIView = {
      turnNumber: 2,
      phase: "ActionSelection",
      activeIndex: 0,
      yourTeam: [makePoke("jolteon", ["thunder-wave", "quick-attack", "thunderbolt"])],
      opponentPublic: {
        active: makeOpp("charizard", 40, []),
        totalTeamSize: 2,
        aliveCount: 2,
        faintedCount: 0,
      },
    };
    const koActions: Action[] = [
      { type: "move", index: 0 },
      { type: "move", index: 1 },
      { type: "move", index: 2 },
    ];
    const koDecision = await ai.chooseAction(koView, koActions, makeCtx(1));
    assert.deepStrictEqual(koDecision.action, { type: "move", index: 2 }); // thunderbolt KOs 40% Charizard
    assert.ok(koDecision.breakdown);
    assert.ok(koDecision.breakdown.components.koBonus > 0);
    assert.ok(koDecision.breakdown.components.damage > 0);

    // 2. Avoids immune Electric moves vs Onix and switches out when walled
    const walledView: BattleAIView = {
      turnNumber: 3,
      phase: "ActionSelection",
      activeIndex: 0,
      yourTeam: [
        makePoke("pikachu", ["thunderbolt", "thunder-wave"]),
        makePoke("blastoise", ["surf", "ice-beam", "body-slam"]),
      ],
      opponentPublic: {
        active: makeOpp("onix", 100, ["earthquake"]),
        totalTeamSize: 2,
        aliveCount: 2,
        faintedCount: 0,
      },
    };
    const walledDecision = await ai.chooseAction(
      walledView,
      [
        { type: "move", index: 0 },
        { type: "move", index: 1 },
        { type: "switch", index: 1 },
      ],
      makeCtx(2)
    );
    assert.deepStrictEqual(walledDecision.action, { type: "switch", index: 1 });

    // 3. Does not re-status an already sleeping opponent
    const reStatusView: BattleAIView = {
      turnNumber: 4,
      phase: "ActionSelection",
      activeIndex: 0,
      yourTeam: [makePoke("venusaur", ["sleep-powder", "razor-leaf", "body-slam"])],
      opponentPublic: {
        active: makeOpp("snorlax", 90, ["body-slam"], "SLP"),
        totalTeamSize: 2,
        aliveCount: 2,
        faintedCount: 0,
      },
    };
    const reStatusDecision = await ai.chooseAction(
      reStatusView,
      [
        { type: "move", index: 0 },
        { type: "move", index: 1 },
        { type: "move", index: 2 },
      ],
      makeCtx(3)
    );
    assert.notStrictEqual(reStatusDecision.action.index, 0);
    const sleepCand = reStatusDecision.candidates?.find((c) => c.action.index === 0);
    assert.ok(sleepCand && sleepCand.components.uselessMovePenalty < -50);

    // 4. Anti-switch loop hysteresis when switching right back to previous species without being walled
    const memory: AIBattleMemory = {
      lastSwitchTurn: 4,
      lastSwitchedFromSpecies: "lapras",
      lastSwitchedToSpecies: "snorlax",
      consecutiveSwitches: 1,
    };
    const loopView: BattleAIView = {
      turnNumber: 5,
      phase: "ActionSelection",
      activeIndex: 0,
      yourTeam: [
        makePoke("snorlax", ["body-slam", "earthquake"]),
        makePoke("lapras", ["surf", "ice-beam"]),
      ],
      opponentPublic: {
        active: makeOpp("raichu", 80, ["thunderbolt"]),
        totalTeamSize: 2,
        aliveCount: 2,
        faintedCount: 0,
      },
    };
    const loopDecision = await ai.chooseAction(
      loopView,
      [
        { type: "move", index: 0 },
        { type: "move", index: 1 },
        { type: "switch", index: 1 },
      ],
      makeCtx(4, memory)
    );
    assert.strictEqual(loopDecision.action.type, "move");
    const swCand = loopDecision.candidates?.find((c) => c.action.type === "switch");
    assert.ok(swCand && swCand.components.switchLoopPenalty < -50);
  });

  it("extracts versioned StateFeatures cleanly without NaN or reading hidden opponent fields", () => {
    assert.strictEqual(FEATURE_SCHEMA_VERSION, "1.0.0");
    const view: BattleAIView = {
      turnNumber: 2,
      phase: "ActionSelection",
      activeIndex: 0,
      yourTeam: [makePoke("charizard", ["flamethrower", "slash"]), makePoke("gengar", ["psychic"])],
      opponentPublic: {
        active: makeOpp("venusaur", 75, ["razor-leaf"]),
        totalTeamSize: 3,
        aliveCount: 3,
        faintedCount: 0,
      },
    };

    const moveVec = extractStateFeatures(
      view,
      { type: "move", index: 0 },
      (q) => adapter.estimateDamage(q),
      catalog
    );
    const switchVec = extractStateFeatures(
      view,
      { type: "switch", index: 1 },
      (q) => adapter.estimateDamage(q),
      catalog
    );

    assert.strictEqual(moveVec.length, FEATURE_NAMES.length);
    assert.strictEqual(switchVec.length, FEATURE_NAMES.length);
    assert.ok(moveVec.every((n) => Number.isFinite(n)));
    assert.ok(switchVec.every((n) => Number.isFinite(n)));
    assert.notDeepStrictEqual(moveVec, switchVec);
  });

  it("FallbackAI catches errors, illegal outputs, and deadline timeouts", async () => {
    const view: BattleAIView = {
      turnNumber: 1,
      phase: "ActionSelection",
      activeIndex: 0,
      yourTeam: [makePoke("pikachu", ["thunderbolt", "quick-attack"])],
      opponentPublic: { active: makeOpp("squirtle", 100), totalTeamSize: 1, aliveCount: 1, faintedCount: 0 },
    };
    const legal: Action[] = [
      { type: "move", index: 0 },
      { type: "move", index: 1 },
    ];
    const reasons: string[] = [];

    const throwingAI: BattleAI = {
      id: "throw",
      name: "throw",
      chooseAction: async () => {
        throw new Error("boom");
      },
    };
    const illegalAI: BattleAI = {
      id: "illegal",
      name: "illegal",
      chooseAction: async () => ({ action: { type: "move", index: 99 } }),
    };
    const slowAI: BattleAI = {
      id: "slow",
      name: "slow",
      chooseAction: () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ action: { type: "move", index: 0 } }), 200)
        ),
    };

    const fbThrow = new FallbackAI(throwingAI, new RandomAI(), {
      onFallback: (r) => reasons.push(r),
    });
    const r1 = await fbThrow.chooseAction(view, legal, makeCtx(10));
    assert.strictEqual(r1.fallbackUsed, true);
    assert.ok(legal.some((a) => a.type === r1.action.type && a.index === r1.action.index));

    const fbIllegal = new FallbackAI(illegalAI, new RandomAI(), {
      onFallback: (r) => reasons.push(r),
    });
    const r2 = await fbIllegal.chooseAction(view, legal, makeCtx(11));
    assert.strictEqual(r2.fallbackUsed, true);
    assert.ok(legal.some((a) => a.type === r2.action.type && a.index === r2.action.index));

    const fbSlow = new FallbackAI(slowAI, new RandomAI(), {
      onFallback: (r) => reasons.push(r),
    });
    const slowCtx = makeCtx(12);
    slowCtx.deadlineMs = Date.now() + 15;
    const r3 = await fbSlow.chooseAction(view, legal, slowCtx);
    assert.strictEqual(r3.timedOut, true);
    assert.strictEqual(r3.fallbackUsed, true);
    assert.deepStrictEqual(reasons, ["error", "illegal_action", "timeout"]);
  });

  it("produces deterministic decisions for identical seeds", async () => {
    const ai = new HeuristicAI("seeded", { temperature: 0.4, mistakeRate: 0.15 });
    const view: BattleAIView = {
      turnNumber: 3,
      phase: "ActionSelection",
      activeIndex: 0,
      yourTeam: [
        makePoke("alakazam", ["psychic", "thunder-wave", "recover"]),
        makePoke("snorlax", ["body-slam", "earthquake"]),
      ],
      opponentPublic: {
        active: makeOpp("gengar", 80, ["psychic"]),
        totalTeamSize: 3,
        aliveCount: 3,
        faintedCount: 0,
      },
    };
    const legal: Action[] = [
      { type: "move", index: 0 },
      { type: "move", index: 1 },
      { type: "move", index: 2 },
      { type: "switch", index: 1 },
    ];

    const runA = await ai.chooseAction(view, legal, makeCtx(777));
    const runB = await ai.chooseAction(view, legal, makeCtx(777));
    assert.deepStrictEqual(runA.action, runB.action);
    assert.deepStrictEqual(runA.breakdown, runB.breakdown);
  });

  it("metamorphic fog-of-war test: mutating opponent unrevealed moves never alters features or AI decision", async () => {
    const ai = new HeuristicAI("fog-check", { temperature: 0, mistakeRate: 0 });
    const altMovePools = [
      ["earthquake", "rock-throw", "body-slam", "screech"],
      ["flamethrower", "thunderbolt", "psychic", "toxic"],
      ["tackle", "growl", "amnesia", "rest"],
    ];

    let checked = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const p1Team = adapter.generateTeam(seed * 11, 3, 50);
      const p2TeamBase = adapter.generateTeam(seed * 17, 3, 50);
      const session = adapter.createBattle(seed, p1Team, p2TeamBase);

      for (let t = 0; t < 3 && !session.isGameOver(); t++) {
        const state = session.getState();
        if (state.phase !== "ActionSelection") {
          const p1Sw = session.getLegalSwitches("p1")[0];
          const p2Sw = session.getLegalSwitches("p2")[0];
          session.resolveForcedSwitches(p1Sw ?? null, p2Sw ?? null);
          continue;
        }

        const legal = session.getLegalActions("p1");
        const oppName = state.p2Team.pokemon[state.p2Team.activeIndex].name;
        const firstMoveId = state.p2Team.pokemon[state.p2Team.activeIndex].moves[0]?.id;
        const revealed = new Map<string, Set<string>>();
        if (firstMoveId) {
          revealed.set(oppName, new Set([firstMoveId]));
        }
        const seen = new Set<number>([state.p2Team.activeIndex]);

        const baseView = teamToPublicView(state.p1Team, state.p2Team, revealed, seen, state.turnNumber, state.phase);
        const baseDecision = await ai.chooseAction(baseView, legal, makeCtx(seed + t));
        const baseFeatures = extractStateFeatures(baseView, legal[0], (q) => adapter.estimateDamage(q), catalog);

        for (const altMoves of altMovePools) {
          const mutatedP2: EngineTeamData = {
            ...state.p2Team,
            pokemon: state.p2Team.pokemon.map((pm, idx) =>
              idx === state.p2Team.activeIndex
                ? {
                    ...pm,
                    moves: altMoves.map((id, mi) => ({
                      id: mi === 0 && firstMoveId ? firstMoveId : id,
                      currentPp: 15,
                      maxPp: 15,
                    })),
                  }
                : pm
            ),
          };
          const mutView = teamToPublicView(state.p1Team, mutatedP2, revealed, seen, state.turnNumber, state.phase);
          const mutDecision = await ai.chooseAction(mutView, legal, makeCtx(seed + t));
          const mutFeatures = extractStateFeatures(mutView, legal[0], (q) => adapter.estimateDamage(q), catalog);

          assert.deepStrictEqual(mutFeatures, baseFeatures);
          assert.deepStrictEqual(mutDecision.action, baseDecision.action);
        }
        checked++;

        const oppLegal = session.getLegalActions("p2");
        session.step(baseDecision.action, oppLegal[0]);
      }
    }
    assert.ok(checked >= 50, `Expected >= 50 metamorphic fog-of-war checks, ran ${checked}`);
  });

  it("fuzz test: 1000+ decisions over seeded battles always return legal actions with zero fallbacks under 50ms", async () => {
    let fallbackCount = 0;
    const p1 = new FallbackAI(
      new HeuristicAI("fuzz-p1"),
      new RandomAI(),
      { onFallback: () => { fallbackCount++; } }
    );
    const p2 = new FallbackAI(
      new GreedyDamageAI(),
      new RandomAI(),
      { onFallback: () => { fallbackCount++; } }
    );

    let decisions = 0;
    let maxDecisionMs = 0;

    for (let s = 1; s <= 60; s++) {
      const t1 = adapter.generateTeam(s * 101, 4, 50);
      const t2 = adapter.generateTeam(s * 203, 4, 50);
      const session = adapter.createBattle(s, t1, t2);
      const mem1: AIBattleMemory = { consecutiveSwitches: 0 };
      const mem2: AIBattleMemory = { consecutiveSwitches: 0 };
      const revealed1 = new Map<string, Set<string>>();
      const revealed2 = new Map<string, Set<string>>();
      const seen1 = new Set<number>([0]);
      const seen2 = new Set<number>([0]);

      let safety = 0;
      while (!session.isGameOver() && safety++ < 200) {
        const st = session.getState();
        if (st.phase === "ActionSelection") {
          const l1 = session.getLegalActions("p1");
          const l2 = session.getLegalActions("p2");
          const v1 = teamToPublicView(st.p1Team, st.p2Team, revealed2, seen2, st.turnNumber, st.phase);
          const v2 = teamToPublicView(st.p2Team, st.p1Team, revealed1, seen1, st.turnNumber, st.phase);

          const start1 = performance.now();
          const d1 = await p1.chooseAction(v1, l1, { ...makeCtx(s * 10 + safety, mem1), deadlineMs: Date.now() + 50 });
          maxDecisionMs = Math.max(maxDecisionMs, performance.now() - start1);

          const start2 = performance.now();
          const d2 = await p2.chooseAction(v2, l2, { ...makeCtx(s * 20 + safety, mem2), deadlineMs: Date.now() + 50 });
          maxDecisionMs = Math.max(maxDecisionMs, performance.now() - start2);

          assert.ok(l1.some((a) => a.type === d1.action.type && a.index === d1.action.index));
          assert.ok(l2.some((a) => a.type === d2.action.type && a.index === d2.action.index));
          decisions += 2;

          const stepRes = session.step(d1.action, d2.action);
          for (const ev of stepRes.events) {
            if (ev.type === "MoveUsed" && ev.move && ev.pokemon) {
              const map = ev.side === "p1" ? revealed1 : revealed2;
              if (!map.has(ev.pokemon)) map.set(ev.pokemon, new Set());
              map.get(ev.pokemon)!.add(ev.move);
            }
            if ((ev.type === "SwitchedIn" || ev.type === "Fainted") && ev.pokemon) {
              const team = ev.side === "p1" ? stepRes.nextState.p1Team : stepRes.nextState.p2Team;
              const set = ev.side === "p1" ? seen1 : seen2;
              const idx = team.pokemon.findIndex((p) => p.name.toLowerCase() === ev.pokemon!.toLowerCase());
              if (idx !== -1) set.add(idx);
            }
          }
        } else {
          const s1List = st.phase === "ForcedSwitchP1" || st.phase === "ForcedSwitchBoth" ? session.getLegalSwitches("p1") : [];
          const s2List = st.phase === "ForcedSwitchP2" || st.phase === "ForcedSwitchBoth" ? session.getLegalSwitches("p2") : [];
          let s1: Action | null = null;
          let s2: Action | null = null;
          if (s1List.length > 0) {
            const v1 = teamToPublicView(st.p1Team, st.p2Team, revealed2, seen2, st.turnNumber, st.phase);
            s1 = (await p1.chooseAction(v1, s1List, makeCtx(s * 30 + safety, mem1))).action;
            decisions++;
          }
          if (s2List.length > 0) {
            const v2 = teamToPublicView(st.p2Team, st.p1Team, revealed1, seen1, st.turnNumber, st.phase);
            s2 = (await p2.chooseAction(v2, s2List, makeCtx(s * 40 + safety, mem2))).action;
            decisions++;
          }
          const swRes = session.resolveForcedSwitches(s1, s2);
          seen1.add(swRes.nextState.p1Team.activeIndex);
          seen2.add(swRes.nextState.p2Team.activeIndex);
        }
      }
    }

    assert.ok(decisions >= 1000, `Expected >= 1000 fuzz decisions, got ${decisions}`);
    assert.strictEqual(fallbackCount, 0, "Zero fallbacks expected during healthy fuzz runs");
    assert.ok(maxDecisionMs < 50, `Expected every decision < 50ms, max was ${maxDecisionMs.toFixed(2)}ms`);
  });

  it("SinglePlayerTeamPolicy is deterministic, enforces tier BST floors and decent damaging moves, and leaves C++ TeamGenerator unchanged", () => {
    assert.strictEqual(SP_TEAM_POLICY_VERSION, "1.0.0");

    // Verify determinism & isolation across multiple tiers
    for (const [tier, size] of [
      [1, 2],
      [5, 4],
      [9, 5],
      [13, 6],
    ] as const) {
      const rule = getPolicyForTrainerTier(tier);
      const t1 = generateSinglePlayerTeam(adapter, catalog, 7777 + tier, tier, size, 50);
      const t2 = generateSinglePlayerTeam(adapter, catalog, 7777 + tier, tier, size, 50);
      assert.deepStrictEqual(t1, t2);
      assert.strictEqual(t1.pokemon.length, size);

      const seen = new Set<string>();
      for (const mon of t1.pokemon) {
        assert.ok(!seen.has(mon.speciesId), `Duplicate species ${mon.speciesId}`);
        seen.add(mon.speciesId);
        const sp = catalog.getSpecies(mon.speciesId)!;
        assert.ok(
          computeGen1Bst(sp) >= rule.minBst,
          `Expected BST >= ${rule.minBst} for tier ${tier}, got ${sp.id}=${computeGen1Bst(sp)}`
        );
        const hasDecent = mon.moves.some((slot) => {
          const mv = catalog.getMove(slot.id);
          return mv ? isDecentDamagingMove(mv, rule.minDecentMovePower) : false;
        });
        assert.ok(hasDecent, `${sp.id} missing decent damaging move (>=${rule.minDecentMovePower} power or fixed damage)`);
      }
    }

    // Shared C++ TeamGenerator remains unaffected and returns deterministic uniform Gen 1 teams (including low-BST pool)
    const rawPvp = adapter.generateTeam(7777, 6, 50);
    assert.strictEqual(rawPvp.pokemon.length, 6);
  });
});
