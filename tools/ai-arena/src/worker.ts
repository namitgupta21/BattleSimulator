import { parentPort, workerData } from "node:worker_threads";
import { NativeEngineAdapter } from "@pokemon/engine-binding";
import {
  AIDataCatalog,
  GreedyDamageAI,
  HeuristicAI,
  RandomAI,
  createAIFromProfile,
  loadAndValidateTrainerRoster,
} from "@pokemon/ai";
import { runSingleGame, type ArenaCompetitor } from "./runner.js";

export interface WorkerPayload {
  seeds: number[];
  teamSize: number;
  maxOperations: number;
  specA: {
    kind: "random" | "greedy" | "heuristic" | "trainer";
    trainerId?: string;
    profileOnly?: boolean;
    spPolicyTier?: number;
  };
  specB: {
    kind: "random" | "greedy" | "heuristic" | "trainer";
    trainerId?: string;
    profileOnly?: boolean;
    spPolicyTier?: number;
  };
}

function buildCompetitor(
  spec: WorkerPayload["specA"],
  adapter: NativeEngineAdapter,
  trainersById: Map<string, ReturnType<typeof loadAndValidateTrainerRoster>["trainers"][number]>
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
  const t = trainersById.get(spec.trainerId ?? "");
  if (!t) throw new Error(`Unknown trainerId in arena worker: ${spec.trainerId}`);
  return {
    name: `${t.name} (Tier ${t.tier})`,
    createAI: () => createAIFromProfile(t.id, t.aiProfile, t.name),
    fixedTeam: spec.profileOnly ? undefined : adapter.buildTeam(t.team),
  };
}

async function run(): Promise<void> {
  const payload = workerData as WorkerPayload;
  const adapter = new NativeEngineAdapter();
  adapter.loadData();
  const catalog = new AIDataCatalog(adapter.getDataCatalog());
  const roster = loadAndValidateTrainerRoster(adapter);
  const byId = new Map(roster.trainers.map((t) => [t.id, t]));

  const compA = buildCompetitor(payload.specA, adapter, byId);
  const compB = buildCompetitor(payload.specB, adapter, byId);

  const results = [];
  for (const seed of payload.seeds) {
    for (const aIsP1 of [true, false]) {
      results.push(
        await runSingleGame({
          adapter,
          catalog,
          seed,
          teamSize: payload.teamSize,
          competitorA: compA,
          competitorB: compB,
          aIsP1,
          maxOperations: payload.maxOperations,
        })
      );
    }
  }
  parentPort?.postMessage(results);
}

void run();
