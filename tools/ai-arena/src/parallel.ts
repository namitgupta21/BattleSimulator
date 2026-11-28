import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { NativeEngineAdapter } from "@pokemon/engine-binding";
import {
  AIDataCatalog,
  GreedyDamageAI,
  HeuristicAI,
  RandomAI,
  createAIFromProfile,
  loadAndValidateTrainerRoster,
  type TrainerDefinition,
} from "@pokemon/ai";
import {
  runPairedArenaMatchup,
  runSingleGame,
  wilsonInterval,
  type ArenaCompetitor,
  type ArenaGameResult,
  type MatchupStats,
} from "./runner.js";
import type { JsonlArenaLogger } from "./logger.js";
import type { WorkerPayload } from "./worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export type CompetitorSpec = WorkerPayload["specA"];

export function parseCompetitorSpec(token: string, trainers: TrainerDefinition[]): CompetitorSpec {
  const norm = token.trim().toLowerCase();
  if (norm === "random" || norm === "greedy" || norm === "heuristic") {
    return { kind: norm };
  }
  const found = trainers.find((t) => t.id.toLowerCase() === norm);
  if (!found) {
    throw new Error(`Unknown competitor '${token}'. Use random|greedy|heuristic|<trainerId>`);
  }
  return { kind: "trainer", trainerId: found.id };
}

export function buildLocalCompetitor(
  spec: CompetitorSpec,
  adapter: NativeEngineAdapter,
  trainers: TrainerDefinition[]
): ArenaCompetitor {
  if (spec.kind === "random") {
    return { name: "RandomAI", createAI: () => new RandomAI(), spPolicyTier: spec.spPolicyTier };
  }
  if (spec.kind === "greedy") {
    return {
      name: spec.spPolicyTier !== undefined ? "GreedyDamageAI (SP Policy)" : "GreedyDamageAI",
      createAI: () => new GreedyDamageAI(),
      spPolicyTier: spec.spPolicyTier,
    };
  }
  if (spec.kind === "heuristic") {
    return {
      name: spec.spPolicyTier !== undefined ? "HeuristicAI (SP Policy)" : "HeuristicAI",
      createAI: () => new HeuristicAI("heuristic-default"),
      spPolicyTier: spec.spPolicyTier,
    };
  }
  const t = trainers.find((tr) => tr.id === spec.trainerId);
  if (!t) throw new Error(`Trainer '${spec.trainerId}' not found`);
  return {
    name: `${t.name} (Tier ${t.tier})`,
    createAI: () => createAIFromProfile(t.id, t.aiProfile, t.name),
    fixedTeam: spec.profileOnly ? undefined : adapter.buildTeam(t.team),
  };
}

export async function runMatchup(params: {
  adapter: NativeEngineAdapter;
  catalog: AIDataCatalog;
  trainers: TrainerDefinition[];
  specA: CompetitorSpec;
  specB: CompetitorSpec;
  pairedSeeds: number;
  baseSeed: number;
  teamSize: number;
  jobs?: number;
  maxOperations?: number;
  logger?: JsonlArenaLogger;
  epsilon?: number;
  temperature?: number;
}): Promise<MatchupStats> {
  const jobs = Math.max(1, Math.floor(params.jobs ?? 1));
  const maxOps = params.maxOperations ?? 250;

  // Run in-process when single-threaded, tiny batch, or JSONL logging/exploration is enabled
  if (
    jobs <= 1 ||
    params.pairedSeeds < jobs * 2 ||
    params.logger !== undefined ||
    (params.epsilon ?? 0) > 0 ||
    (params.temperature ?? 0) > 0
  ) {
    return runPairedArenaMatchup({
      adapter: params.adapter,
      catalog: params.catalog,
      competitorA: buildLocalCompetitor(params.specA, params.adapter, params.trainers),
      competitorB: buildLocalCompetitor(params.specB, params.adapter, params.trainers),
      pairedSeeds: params.pairedSeeds,
      baseSeed: params.baseSeed,
      teamSize: params.teamSize,
      maxOperations: maxOps,
      logger: params.logger,
      epsilon: params.epsilon,
      temperature: params.temperature,
    });
  }

  // Parallel sharding across worker_threads using deterministic per-seed slices
  const buckets: number[][] = Array.from({ length: jobs }, () => []);
  for (let i = 0; i < params.pairedSeeds; i++) {
    buckets[i % jobs].push(params.baseSeed + i);
  }

  const workerPath = path.resolve(__dirname, "worker.js");
  const allResults = await Promise.all(
    buckets
      .filter((b) => b.length > 0)
      .map(
        (seeds) =>
          new Promise<ArenaGameResult[]>((resolve, reject) => {
            const worker = new Worker(workerPath, {
              workerData: {
                seeds,
                teamSize: params.teamSize,
                maxOperations: maxOps,
                specA: params.specA,
                specB: params.specB,
              } satisfies WorkerPayload,
            });
            worker.on("message", (res: ArenaGameResult[]) => resolve(res));
            worker.on("error", reject);
            worker.on("exit", (code) => {
              if (code !== 0) reject(new Error(`Arena worker exited with code ${code}`));
            });
          })
      )
  );

  const flat = allResults.flat().sort((a, b) => a.seed - b.seed);
  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let totalTurns = 0;
  let fallbacks = 0;
  let illegalActions = 0;
  let errors = 0;
  const hasher = crypto.createHash("sha256");

  for (const r of flat) {
    if (r.winner === "a") winsA++;
    else if (r.winner === "b") winsB++;
    else draws++;
    totalTurns += r.turns;
    fallbacks += r.fallbacks;
    illegalActions += r.illegalActions;
    errors += r.errors;
    hasher.update(r.hash);
  }

  const totalGames = flat.length;
  const compA = buildLocalCompetitor(params.specA, params.adapter, params.trainers);
  const compB = buildLocalCompetitor(params.specB, params.adapter, params.trainers);

  const r1 = await runSingleGame({
    adapter: params.adapter,
    catalog: params.catalog,
    seed: params.baseSeed,
    teamSize: params.teamSize,
    competitorA: compA,
    competitorB: compB,
    aIsP1: true,
    maxOperations: maxOps,
  });
  const r2 = await runSingleGame({
    adapter: params.adapter,
    catalog: params.catalog,
    seed: params.baseSeed,
    teamSize: params.teamSize,
    competitorA: compA,
    competitorB: compB,
    aIsP1: true,
    maxOperations: maxOps,
  });

  const [wilson95Low, wilson95High] = wilsonInterval(winsA, totalGames);
  return {
    labelA: compA.name,
    labelB: compB.name,
    pairedSeeds: params.pairedSeeds,
    totalGames,
    winsA,
    winsB,
    draws,
    winRateA: totalGames > 0 ? winsA / totalGames : 0,
    wilson95Low,
    wilson95High,
    avgTurns: totalGames > 0 ? totalTurns / totalGames : 0,
    fallbacks,
    illegalActions,
    errors,
    determinismVerified: r1.hash === r2.hash,
    digest: hasher.digest("hex"),
  };
}
