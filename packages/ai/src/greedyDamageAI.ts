import type { Action } from "@pokemon/protocol";
import type {
  ActionScoreBreakdown,
  AIContext,
  AIDecision,
  BattleAI,
  BattleAIView,
  ScoreComponents,
} from "./types.js";

function zeroComponents(): ScoreComponents {
  return {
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
  };
}

export class GreedyDamageAI implements BattleAI {
  readonly id = "greedy";
  readonly name = "GreedyDamageAI";

  async chooseAction(
    view: BattleAIView,
    legalActions: Action[],
    ctx: AIContext
  ): Promise<AIDecision> {
    if (legalActions.length === 0) {
      throw new Error("GreedyDamageAI received empty legalActions");
    }

    const active = view.yourTeam[view.activeIndex];
    const opp = view.opponentPublic.active;

    const scored: ActionScoreBreakdown[] = legalActions.map((action) => {
      const components = zeroComponents();

      if (action.type === "move" && active && opp) {
        const slot = active.moves[action.index];
        if (slot) {
          const est = ctx.estimateDamage({
            attacker: {
              speciesId: active.speciesId,
              level: active.level,
              status: active.status,
              statStages: active.statStages,
            },
            defender: {
              speciesId: opp.speciesId,
              level: opp.level,
              status: opp.status,
              statStages: opp.statStages,
            },
            moveId: slot.id,
          });
          const oppVisHp = Math.max(1, (opp.hpPercent / 100) * Math.max(1, est.defenderMaxHp));
          const frac = est.isDamaging ? est.expectedDamage / oppVisHp : 0;
          components.damage = frac * 100;
          if (!est.isDamaging || est.effectiveness <= 0) {
            components.uselessMovePenalty = -50;
          }
          return {
            action,
            total: components.damage + components.uselessMovePenalty,
            components,
            note: slot.id,
          };
        }
      }

      if (action.type === "switch") {
        const target = view.yourTeam[action.index];
        const hpFrac = target ? target.currentHp / Math.max(1, target.maxHp) : 0;
        let offBonus = 0;
        if (target && opp) {
          const targetTypes =
            target.types.length > 0
              ? target.types
              : ctx.catalog.getSpecies(target.speciesId)?.types ?? [];
          const oppTypes =
            opp.types.length > 0 ? opp.types : ctx.catalog.getSpecies(opp.speciesId)?.types ?? [];
          const adv = ctx.catalog.getBestTypeAdvantage(targetTypes, oppTypes);
          offBonus = adv * 5;
        }
        // Only switch voluntarily if no move deals damage (forced switch ignores moves anyway)
        components.switchValue = hpFrac * 10 + offBonus - 20;
        return {
          action,
          total: components.switchValue,
          components,
          note: target?.name ?? `slot-${action.index}`,
        };
      }

      return { action, total: -100, components };
    });

    let bestScore = -Infinity;
    let tied: ActionScoreBreakdown[] = [];
    for (const s of scored) {
      if (s.total > bestScore + 1e-6) {
        bestScore = s.total;
        tied = [s];
      } else if (Math.abs(s.total - bestScore) <= 1e-6) {
        tied.push(s);
      }
    }

    const pick = tied[ctx.rng.nextInt(0, tied.length - 1)] ?? scored[0];
    return {
      action: pick.action,
      breakdown: pick,
      candidates: scored,
    };
  }
}
