import crypto from "node:crypto";
import type { Action, BattleEventData, OpponentPublicPokemon, OpponentPublicState, PlayerPokemon, PlayerSide } from "@pokemon/protocol";
import {
  NativeEngineAdapter,
  type EngineAdapter,
  type EngineBattleState,
  type EngineTeamData,
} from "@pokemon/engine-binding";
import {
  AIDataCatalog,
  FallbackAI,
  RandomAI,
  createSeededRng,
  generateSinglePlayerTeam,
  type AIBattleMemory,
  type BattleAI,
  type BattleAIView,
} from "@pokemon/ai";
import { ExplorationAI, type JsonlArenaLogger } from "./logger.js";

export interface ArenaCompetitor {
  name: string;
  createAI: () => BattleAI;
  fixedTeam?: EngineTeamData;
  spPolicyTier?: number;
}

export interface ArenaGameResult {
  seed: number;
  winner: "a" | "b" | "draw";
  turns: number;
  decisionsA: number;
  decisionsB: number;
  fallbacks: number;
  illegalActions: number;
  errors: number;
  hash: string;
}

export interface MatchupStats {
  labelA: string;
  labelB: string;
  pairedSeeds: number;
  totalGames: number;
  winsA: number;
  winsB: number;
  draws: number;
  winRateA: number;
  wilson95Low: number;
  wilson95High: number;
  avgTurns: number;
  fallbacks: number;
  illegalActions: number;
  errors: number;
  determinismVerified: boolean;
  digest: string;
}

export function buildPublicViewFromState(
  state: EngineBattleState,
  side: PlayerSide,
  catalog: AIDataCatalog,
  revealedOppMoves: Map<string, Set<string>>,
  seenOppIndices: ReadonlySet<number>
): BattleAIView {
  const ownTeam = side === "p1" ? state.p1Team : state.p2Team;
  const oppTeam = side === "p1" ? state.p2Team : state.p1Team;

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
        const cm = catalog.getMove(sl.id);
        return {
          id: sl.id,
          name: cm?.name ?? sl.id,
          type: cm?.type ?? "Normal",
          currentPp: sl.currentPp,
          maxPp: sl.maxPp,
          basePower: cm?.power ?? 0,
          accuracy: cm?.accuracy ?? 100,
        };
      }),
    };
  });

  const oppActiveMember = oppTeam.pokemon[oppTeam.activeIndex];
  const aliveCount = oppTeam.pokemon.filter((p) => p.currentHp > 0).length;
  const toOppPub = (m: (typeof oppTeam.pokemon)[number]): OpponentPublicPokemon => ({
    speciesId: m.speciesId,
    name: m.name,
    level: m.level,
    types: catalog.getSpecies(m.speciesId)?.types ?? [],
    hpPercent: Math.max(0, Math.min(100, Math.ceil((m.currentHp / Math.max(1, m.maxHp)) * 100))),
    status: m.status as OpponentPublicPokemon["status"],
    statStages: { ...m.statStages },
    revealedMoves: Array.from(revealedOppMoves.get(m.name) ?? []),
  });

  const revealedBench: OpponentPublicPokemon[] = [];
  oppTeam.pokemon.forEach((m, idx) => {
    if (idx !== oppTeam.activeIndex && seenOppIndices.has(idx)) {
      revealedBench.push(toOppPub(m));
    }
  });

  const opponentPublic: OpponentPublicState = {
    active: oppActiveMember ? toOppPub(oppActiveMember) : null,
    totalTeamSize: oppTeam.pokemon.length,
    aliveCount,
    faintedCount: oppTeam.pokemon.length - aliveCount,
    revealedBench,
  };

  return {
    turnNumber: state.turnNumber,
    phase: state.phase,
    playerSide: side,
    activeIndex: ownTeam.activeIndex,
    yourTeam,
    opponentPublic,
  };
}

function recordEvents(
  events: BattleEventData[],
  state: EngineBattleState,
  revealedP1: Map<string, Set<string>>,
  revealedP2: Map<string, Set<string>>,
  seenP1: Set<number>,
  seenP2: Set<number>
): void {
  seenP1.add(state.p1Team.activeIndex);
  seenP2.add(state.p2Team.activeIndex);
  for (const ev of events) {
    if (ev.type === "MoveUsed" && ev.move && ev.pokemon) {
      const map = ev.side === "p1" ? revealedP1 : revealedP2;
      if (!map.has(ev.pokemon)) map.set(ev.pokemon, new Set());
      map.get(ev.pokemon)!.add(ev.move);
    }
    if ((ev.type === "SwitchedIn" || ev.type === "Fainted") && ev.pokemon) {
      const team = ev.side === "p1" ? state.p1Team : state.p2Team;
      const set = ev.side === "p1" ? seenP1 : seenP2;
      const idx = team.pokemon.findIndex((p) => p.name.toLowerCase() === ev.pokemon!.toLowerCase());
      if (idx !== -1) set.add(idx);
    }
  }
}

export async function runSingleGame(params: {
  adapter: EngineAdapter;
  catalog: AIDataCatalog;
  seed: number;
  teamSize: number;
  competitorA: ArenaCompetitor;
  competitorB: ArenaCompetitor;
  aIsP1: boolean;
  maxOperations?: number;
  logger?: JsonlArenaLogger;
  epsilon?: number;
  temperature?: number;
}): Promise<ArenaGameResult> {
  const { adapter, catalog, seed, teamSize, competitorA, competitorB, aIsP1 } = params;
  const maxOperations = params.maxOperations ?? 250;
  const epsilon = params.epsilon ?? 0;
  const temperature = params.temperature ?? 0;

  const teamA = competitorA.fixedTeam
    ? competitorA.fixedTeam
    : competitorA.spPolicyTier !== undefined
    ? generateSinglePlayerTeam(adapter, catalog, seed * 31 + 1, competitorA.spPolicyTier, teamSize, 50)
    : adapter.generateTeam(seed * 31 + 1, teamSize, 50);
  const teamB = competitorB.fixedTeam
    ? competitorB.fixedTeam
    : competitorB.spPolicyTier !== undefined
    ? generateSinglePlayerTeam(adapter, catalog, seed * 31 + 2, competitorB.spPolicyTier, teamSize, 50)
    : adapter.generateTeam(seed * 31 + 2, teamSize, 50);

  const p1Team = aIsP1 ? teamA : teamB;
  const p2Team = aIsP1 ? teamB : teamA;
  const session = adapter.createBattle(seed, p1Team, p2Team);

  let fallbacks = 0;
  let illegalActions = 0;
  let errors = 0;
  let decisionsA = 0;
  let decisionsB = 0;

  const wrapSafe = (raw: BattleAI): BattleAI => {
    const explored = epsilon > 0 || temperature > 0 ? new ExplorationAI(raw, epsilon, temperature) : raw;
    return new FallbackAI(explored, new RandomAI(), {
      enforceWallClock: false,
      onFallback: (reason) => {
        fallbacks++;
        if (reason === "illegal_action") illegalActions++;
        else errors++;
      },
    });
  };

  const aiP1 = wrapSafe(aIsP1 ? competitorA.createAI() : competitorB.createAI());
  const aiP2 = wrapSafe(aIsP1 ? competitorB.createAI() : competitorA.createAI());

  const gameLogBuffer = params.logger?.createGameBuffer(seed, aIsP1);
  const compP1: "a" | "b" = aIsP1 ? "a" : "b";
  const compP2: "a" | "b" = aIsP1 ? "b" : "a";
  const labelP1 = aIsP1 ? competitorA.name : competitorB.name;
  const labelP2 = aIsP1 ? competitorB.name : competitorA.name;

  const memP1: AIBattleMemory = { consecutiveSwitches: 0 };
  const memP2: AIBattleMemory = { consecutiveSwitches: 0 };
  const revealedP1 = new Map<string, Set<string>>();
  const revealedP2 = new Map<string, Set<string>>();
  const seenP1 = new Set<number>([0]);
  const seenP2 = new Set<number>([0]);
  const rngP1 = createSeededRng(seed, aIsP1 ? "A" : "B");
  const rngP2 = createSeededRng(seed, aIsP1 ? "B" : "A");

  const hasher = crypto.createHash("sha256");
  const controller = new AbortController();
  const estFn = (q: Parameters<EngineAdapter["estimateDamage"]>[0]) => adapter.estimateDamage(q);

  let turns = 0;
  const MAX_STEPS = 400;

  while (!session.isGameOver() && turns < MAX_STEPS) {
    const state = session.getState();
    turns = Math.max(turns, state.turnNumber);

    if (state.phase === "ActionSelection") {
      const legal1 = session.getLegalActions("p1");
      const legal2 = session.getLegalActions("p2");

      const view1 = buildPublicViewFromState(state, "p1", catalog, revealedP2, seenP2);
      const view2 = buildPublicViewFromState(state, "p2", catalog, revealedP1, seenP1);

      const d1 = await aiP1.chooseAction(view1, legal1, {
        rng: rngP1,
        deadlineMs: Infinity,
        signal: controller.signal,
        estimateDamage: estFn,
        catalog,
        maxOperations,
        memory: memP1,
      });
      const d2 = await aiP2.chooseAction(view2, legal2, {
        rng: rngP2,
        deadlineMs: Infinity,
        signal: controller.signal,
        estimateDamage: estFn,
        catalog,
        maxOperations,
        memory: memP2,
      });

      if (!legal1.some((a) => a.type === d1.action.type && a.index === d1.action.index)) {
        illegalActions++;
      }
      if (!legal2.some((a) => a.type === d2.action.type && a.index === d2.action.index)) {
        illegalActions++;
      }

      gameLogBuffer?.recordDecision({
        side: "p1",
        competitor: compP1,
        competitorLabel: labelP1,
        view: view1,
        legalActions: legal1,
        chosenAction: d1.action,
        estimateDamage: estFn,
        catalog,
      });
      gameLogBuffer?.recordDecision({
        side: "p2",
        competitor: compP2,
        competitorLabel: labelP2,
        view: view2,
        legalActions: legal2,
        chosenAction: d2.action,
        estimateDamage: estFn,
        catalog,
      });

      if (aIsP1) {
        decisionsA++;
        decisionsB++;
      } else {
        decisionsB++;
        decisionsA++;
      }

      const stepRes = session.step(d1.action, d2.action);
      recordEvents(stepRes.events, stepRes.nextState, revealedP1, revealedP2, seenP1, seenP2);
      hasher.update(
        JSON.stringify({ t: state.turnNumber, a1: d1.action, a2: d2.action, ev: stepRes.events })
      );
    } else {
      const need1 = state.phase === "ForcedSwitchP1" || state.phase === "ForcedSwitchBoth";
      const need2 = state.phase === "ForcedSwitchP2" || state.phase === "ForcedSwitchBoth";

      let s1: Action | null = null;
      let s2: Action | null = null;

      if (need1) {
        const sw1 = session.getLegalSwitches("p1");
        if (sw1.length > 0) {
          const v1 = buildPublicViewFromState(state, "p1", catalog, revealedP2, seenP2);
          const d1 = await aiP1.chooseAction(v1, sw1, {
            rng: rngP1,
            deadlineMs: Infinity,
            signal: controller.signal,
            estimateDamage: estFn,
            catalog,
            maxOperations,
            memory: memP1,
          });
          s1 = d1.action;
          gameLogBuffer?.recordDecision({
            side: "p1",
            competitor: compP1,
            competitorLabel: labelP1,
            view: v1,
            legalActions: sw1,
            chosenAction: d1.action,
            estimateDamage: estFn,
            catalog,
          });
          if (aIsP1) decisionsA++;
          else decisionsB++;
        }
      }

      if (need2) {
        const sw2 = session.getLegalSwitches("p2");
        if (sw2.length > 0) {
          const v2 = buildPublicViewFromState(state, "p2", catalog, revealedP1, seenP1);
          const d2 = await aiP2.chooseAction(v2, sw2, {
            rng: rngP2,
            deadlineMs: Infinity,
            signal: controller.signal,
            estimateDamage: estFn,
            catalog,
            maxOperations,
            memory: memP2,
          });
          s2 = d2.action;
          gameLogBuffer?.recordDecision({
            side: "p2",
            competitor: compP2,
            competitorLabel: labelP2,
            view: v2,
            legalActions: sw2,
            chosenAction: d2.action,
            estimateDamage: estFn,
            catalog,
          });
          if (aIsP1) decisionsB++;
          else decisionsA++;
        }
      }

      const swRes = session.resolveForcedSwitches(s1, s2);
      recordEvents(swRes.events, swRes.nextState, revealedP1, revealedP2, seenP1, seenP2);
      hasher.update(
        JSON.stringify({ t: state.turnNumber, s1, s2, ev: swRes.events })
      );
    }
  }

  const rawWinner = session.getWinner();
  const gameWinner: PlayerSide | "draw" =
    rawWinner === "p1" ? "p1" : rawWinner === "p2" ? "p2" : "draw";
  gameLogBuffer?.finalizeGame(gameWinner);

  let winner: "a" | "b" | "draw" = "draw";
  if (rawWinner === "p1") winner = aIsP1 ? "a" : "b";
  else if (rawWinner === "p2") winner = aIsP1 ? "b" : "a";

  return {
    seed,
    winner,
    turns,
    decisionsA,
    decisionsB,
    fallbacks,
    illegalActions,
    errors,
    hash: hasher.digest("hex"),
  };
}

export function wilsonInterval(successes: number, total: number, z = 1.96): [number, number] {
  if (total <= 0) return [0, 0];
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total)) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

export async function runPairedArenaMatchup(params: {
  adapter?: EngineAdapter;
  catalog?: AIDataCatalog;
  competitorA: ArenaCompetitor;
  competitorB: ArenaCompetitor;
  pairedSeeds: number;
  baseSeed: number;
  teamSize: number;
  maxOperations?: number;
  verifyDeterministicRepeat?: boolean;
  logger?: JsonlArenaLogger;
  epsilon?: number;
  temperature?: number;
}): Promise<MatchupStats> {
  const adapter = params.adapter ?? (() => {
    const a = new NativeEngineAdapter();
    a.loadData();
    return a;
  })();
  const catalog = params.catalog ?? new AIDataCatalog(adapter.getDataCatalog());

  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let totalTurns = 0;
  let fallbacks = 0;
  let illegalActions = 0;
  let errors = 0;
  const combinedHasher = crypto.createHash("sha256");

  for (let i = 0; i < params.pairedSeeds; i++) {
    const seed = params.baseSeed + i;
    for (const aIsP1 of [true, false]) {
      const res = await runSingleGame({
        adapter,
        catalog,
        seed,
        teamSize: params.teamSize,
        competitorA: params.competitorA,
        competitorB: params.competitorB,
        aIsP1,
        maxOperations: params.maxOperations,
        logger: params.logger,
        epsilon: params.epsilon,
        temperature: params.temperature,
      });

      if (res.winner === "a") winsA++;
      else if (res.winner === "b") winsB++;
      else draws++;

      totalTurns += res.turns;
      fallbacks += res.fallbacks;
      illegalActions += res.illegalActions;
      errors += res.errors;
      combinedHasher.update(res.hash);
    }
  }

  const totalGames = params.pairedSeeds * 2;
  const digest = combinedHasher.digest("hex");

  let determinismVerified = true;
  if (params.verifyDeterministicRepeat !== false && params.pairedSeeds > 0) {
    const r1 = await runSingleGame({
      adapter,
      catalog,
      seed: params.baseSeed,
      teamSize: params.teamSize,
      competitorA: params.competitorA,
      competitorB: params.competitorB,
      aIsP1: true,
      maxOperations: params.maxOperations,
      epsilon: params.epsilon,
      temperature: params.temperature,
    });
    const r2 = await runSingleGame({
      adapter,
      catalog,
      seed: params.baseSeed,
      teamSize: params.teamSize,
      competitorA: params.competitorA,
      competitorB: params.competitorB,
      aIsP1: true,
      maxOperations: params.maxOperations,
      epsilon: params.epsilon,
      temperature: params.temperature,
    });
    determinismVerified = r1.hash === r2.hash;
  }

  const winRateA = totalGames > 0 ? winsA / totalGames : 0;
  const [wilson95Low, wilson95High] = wilsonInterval(winsA, totalGames);

  return {
    labelA: params.competitorA.name,
    labelB: params.competitorB.name,
    pairedSeeds: params.pairedSeeds,
    totalGames,
    winsA,
    winsB,
    draws,
    winRateA,
    wilson95Low,
    wilson95High,
    avgTurns: totalGames > 0 ? totalTurns / totalGames : 0,
    fallbacks,
    illegalActions,
    errors,
    determinismVerified,
    digest,
  };
}
