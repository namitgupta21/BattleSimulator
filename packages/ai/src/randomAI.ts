import type { Action } from "@pokemon/protocol";
import type { AIContext, AIDecision, BattleAI, BattleAIView } from "./types.js";

export class RandomAI implements BattleAI {
  readonly id = "random";
  readonly name = "RandomAI";

  async chooseAction(
    _view: BattleAIView,
    legalActions: Action[],
    ctx: AIContext
  ): Promise<AIDecision> {
    if (legalActions.length === 0) {
      throw new Error("RandomAI received empty legalActions");
    }
    const idx = ctx.rng.nextInt(0, legalActions.length - 1);
    const chosen = legalActions[idx];
    return {
      action: chosen,
      breakdown: {
        action: chosen,
        total: 1,
        components: {
          damage: 0,
          koBonus: 0,
          speedEdge: 0,
          typeMatchup: 0,
          statusValue: 0,
          statBoostValue: 0,
          healValue: 0,
          uselessMovePenalty: 0,
          switchValue: 0,
          switchLoopPenalty: 0,
        },
        note: "uniform random selection",
      },
    };
  }
}
