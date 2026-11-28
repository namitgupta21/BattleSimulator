import { GreedyDamageAI } from "./greedyDamageAI.js";
import { HeuristicAI } from "./heuristicAI.js";
import { RandomAI } from "./randomAI.js";
import type { AIProfile, BattleAI } from "./types.js";

export function createAIFromProfile(
  id: string,
  profile: AIProfile,
  name?: string
): BattleAI {
  switch (profile.baseType) {
    case "random":
      return new RandomAI();
    case "greedy":
      return new GreedyDamageAI();
    case "heuristic":
    default:
      return new HeuristicAI(id, profile, name);
  }
}
