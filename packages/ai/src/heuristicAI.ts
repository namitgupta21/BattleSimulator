import type { Action, OpponentPublicPokemon, PlayerPokemon } from "@pokemon/protocol";
import type { DamageEstimateResult } from "@pokemon/engine-binding";
import type {
  ActionScoreBreakdown,
  AIBattleMemory,
  AIContext,
  AIDecision,
  AIProfile,
  BattleAI,
  BattleAIView,
  DamageEstimatorFn,
  ScoreComponents,
} from "./types.js";
import type { AIDataCatalog } from "./dataCatalog.js";

export const DEFAULT_HEURISTIC_PROFILE: AIProfile = {
  baseType: "heuristic",
  temperature: 0,
  mistakeRate: 0,
  switchTendency: 1.0,
  weights: {
    damage: 86,
    koBonus: 82,
    speedEdge: 14,
    typeMatchup: 14,
    statusValue: 30,
    statBoostValue: 15,
    healValue: 42,
    switchPenalty: 22,
  },
};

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

function sumComponents(c: ScoreComponents): number {
  return (
    c.damage +
    c.koBonus +
    c.speedEdge +
    c.typeMatchup +
    c.statusValue +
    c.statBoostValue +
    c.healValue +
    c.uselessMovePenalty +
    c.switchValue +
    c.switchLoopPenalty
  );
}

function resolveTypes(
  speciesId: string,
  declaredTypes: readonly string[],
  catalog: AIDataCatalog
): readonly string[] {
  if (declaredTypes.length > 0) return declaredTypes;
  return catalog.getSpecies(speciesId)?.types ?? [];
}

function createBudgetedEstimator(ctx: AIContext): DamageEstimatorFn {
  if (ctx.maxOperations === undefined || !Number.isFinite(ctx.maxOperations)) {
    return ctx.estimateDamage;
  }
  let used = 0;
  const maxOps = Math.max(1, ctx.maxOperations);
  return (query) => {
    used += 1;
    if (used > maxOps) {
      throw new Error(`AI compute budget exceeded (${maxOps} operations)`);
    }
    return ctx.estimateDamage(query);
  };
}

interface ThreatSummary {
  maxExpectedFrac: number;
  maxDamageFrac: number;
  maxExpectedMaxHpFrac: number;
  oppEffectiveSpeed: number;
  myEffectiveSpeed: number;
}

function evaluatePublicOpponentThreat(
  oppActive: OpponentPublicPokemon,
  defender: PlayerPokemon,
  estimateDamage: DamageEstimatorFn,
  catalog: AIDataCatalog
): ThreatSummary {
  const threatMoveIds = catalog.getPublicOpponentThreatMoveIds(oppActive);
  let maxExpectedFrac = 0;
  let maxDamageFrac = 0;
  let maxExpectedMaxHpFrac = 0;
  let oppEffectiveSpeed = 1;
  let myEffectiveSpeed = 1;

  for (const moveId of threatMoveIds) {
    const est = estimateDamage({
      attacker: {
        speciesId: oppActive.speciesId,
        level: oppActive.level,
        status: oppActive.status,
        statStages: oppActive.statStages,
      },
      defender: {
        speciesId: defender.speciesId,
        level: defender.level,
        status: defender.status,
        statStages: defender.statStages,
      },
      moveId,
    });
    oppEffectiveSpeed = est.attackerEffectiveSpeed;
    myEffectiveSpeed = est.defenderEffectiveSpeed;
    const myHp = Math.max(1, defender.currentHp);
    const myMaxHp = Math.max(1, defender.maxHp);
    maxExpectedFrac = Math.max(maxExpectedFrac, est.expectedDamage / myHp);
    maxDamageFrac = Math.max(maxDamageFrac, est.maxDamage / myHp);
    maxExpectedMaxHpFrac = Math.max(maxExpectedMaxHpFrac, est.expectedDamage / myMaxHp);
  }

  return { maxExpectedFrac, maxDamageFrac, maxExpectedMaxHpFrac, oppEffectiveSpeed, myEffectiveSpeed };
}

function bestOffensiveFraction(
  attacker: PlayerPokemon,
  oppActive: OpponentPublicPokemon,
  estimateDamage: DamageEstimatorFn
): { bestFrac: number; bestMinFrac: number; bestEffectiveness: number } {
  let bestFrac = 0;
  let bestMinFrac = 0;
  let bestEff = 0;
  for (const m of attacker.moves) {
    if (m.currentPp <= 0) continue;
    const est = estimateDamage({
      attacker: {
        speciesId: attacker.speciesId,
        level: attacker.level,
        status: attacker.status,
        statStages: attacker.statStages,
      },
      defender: {
        speciesId: oppActive.speciesId,
        level: oppActive.level,
        status: oppActive.status,
        statStages: oppActive.statStages,
      },
      moveId: m.id,
    });
    const oppVisHp = Math.max(1, (oppActive.hpPercent / 100) * Math.max(1, est.defenderMaxHp));
    const frac = est.isDamaging ? est.expectedDamage / oppVisHp : 0;
    const minFrac = est.isDamaging ? (est.minDamage * est.hitChance) / oppVisHp : 0;
    if (frac > bestFrac) {
      bestFrac = frac;
    }
    if (minFrac > bestMinFrac) {
      bestMinFrac = minFrac;
    }
    if (est.isDamaging) {
      bestEff = Math.max(bestEff, est.effectiveness);
    }
  }
  return { bestFrac, bestMinFrac, bestEffectiveness: bestEff };
}

export class HeuristicAI implements BattleAI {
  readonly id: string;
  readonly name: string;
  readonly profile: AIProfile;

  constructor(id = "heuristic", profile: Partial<AIProfile> = {}, name?: string) {
    this.id = id;
    this.name = name ?? `HeuristicAI(${id})`;
    this.profile = {
      baseType: profile.baseType ?? DEFAULT_HEURISTIC_PROFILE.baseType,
      temperature: profile.temperature ?? DEFAULT_HEURISTIC_PROFILE.temperature,
      mistakeRate: profile.mistakeRate ?? DEFAULT_HEURISTIC_PROFILE.mistakeRate,
      switchTendency: profile.switchTendency ?? DEFAULT_HEURISTIC_PROFILE.switchTendency,
      weights: {
        ...DEFAULT_HEURISTIC_PROFILE.weights,
        ...(profile.weights ?? {}),
      },
    };
  }

  evaluateActions(
    view: BattleAIView,
    legalActions: Action[],
    ctx: AIContext
  ): ActionScoreBreakdown[] {
    const estimateDamage = createBudgetedEstimator(ctx);
    const active = view.yourTeam[view.activeIndex];
    const opp = view.opponentPublic.active;
    const isForcedSwitch = view.phase.startsWith("ForcedSwitch");
    const aliveCount = view.yourTeam.filter((p) => p.currentHp > 0).length;

    const memory: AIBattleMemory = ctx.memory ?? { consecutiveSwitches: 0 };

    // Compute current field threat & active offensive baseline
    let currentThreat: ThreatSummary = {
      maxExpectedFrac: 0,
      maxDamageFrac: 0,
      maxExpectedMaxHpFrac: 0,
      oppEffectiveSpeed: 1,
      myEffectiveSpeed: 1,
    };
    let currentBestOffense = 0;

    if (active && opp && !isForcedSwitch) {
      currentThreat = evaluatePublicOpponentThreat(opp, active, estimateDamage, ctx.catalog);
      currentBestOffense = bestOffensiveFraction(active, opp, estimateDamage).bestFrac;
    }

    const myHpFrac = active ? active.currentHp / Math.max(1, active.maxHp) : 0;
    const oppHpFrac = opp ? opp.hpPercent / 100 : 0;
    const oppTypes = opp ? resolveTypes(opp.speciesId, opp.types, ctx.catalog) : [];

    // Precompute move estimates to know max expected damage across all legal moves (e.g. PP conservation)
    const moveEstimates = new Map<number, DamageEstimateResult>();
    let bestDamageMoveFrac = 0;
    let someOtherMoveCleanlyKos = false;
    let hasPhysicalAttack = false;
    let hasSpecialAttack = false;

    if (active && opp && !isForcedSwitch) {
      for (const act of legalActions) {
        if (act.type !== "move") continue;
        const slot = active.moves[act.index];
        if (!slot) continue;
        const catMove = ctx.catalog.getMove(slot.id);
        if (catMove?.category === "Physical" && catMove.power > 0) hasPhysicalAttack = true;
        if (catMove?.category === "Special" && catMove.power > 0) hasSpecialAttack = true;

        const est = estimateDamage({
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
        moveEstimates.set(act.index, est);
        const oppVisHp = Math.max(1, oppHpFrac * Math.max(1, est.defenderMaxHp));
        const frac = est.isDamaging ? est.expectedDamage / oppVisHp : 0;
        if (frac > bestDamageMoveFrac) bestDamageMoveFrac = frac;
        if (est.isDamaging && est.minDamage >= oppVisHp && slot.currentPp >= 4) {
          someOtherMoveCleanlyKos = true;
        }
      }
    }

    const oppSpeciesStats = opp ? ctx.catalog.getSpecies(opp.speciesId)?.baseStats : undefined;
    const oppIsPhysicalLeaning = oppSpeciesStats
      ? oppSpeciesStats.attack >= oppSpeciesStats.special
      : true;

    const currentMatchupScore =
      Math.min(1.2, currentBestOffense) * 1.15 -
      Math.min(1.4, currentThreat.maxExpectedFrac) * 1.1 +
      myHpFrac * 0.25 +
      (currentThreat.myEffectiveSpeed >= currentThreat.oppEffectiveSpeed ? 0.12 : -0.08);
    const currentIsWalled = currentBestOffense <= 0.05;
    const myTurnsToKo = currentBestOffense > 0.01 ? 1 / currentBestOffense : 20;
    const oppTurnsToKo = currentThreat.maxExpectedFrac > 0.01 ? 1 / currentThreat.maxExpectedFrac : 20;
    const dyingBeforeActing =
      currentThreat.maxExpectedFrac >= 0.92 &&
      currentThreat.oppEffectiveSpeed > currentThreat.myEffectiveSpeed &&
      myHpFrac < 0.7;
    const currentMatchupBad =
      currentIsWalled ||
      (myHpFrac >= 0.5 &&
        currentBestOffense < 0.34 &&
        myTurnsToKo >= oppTurnsToKo + 1.5 &&
        currentThreat.maxExpectedMaxHpFrac >= 0.34);

    const breakdowns: ActionScoreBreakdown[] = legalActions.map((action) => {
      const components = zeroComponents();

      if (action.type === "move" && active && opp) {
        const slot = active.moves[action.index];
        const catMove = slot ? ctx.catalog.getMove(slot.id) : undefined;
        const est = moveEstimates.get(action.index);
        if (!slot || !est) {
          components.uselessMovePenalty = -120;
          return { action, total: sumComponents(components), components };
        }

        const oppVisHp = Math.max(1, oppHpFrac * Math.max(1, est.defenderMaxHp));
        // Cap effective damage at 100% of remaining HP so overkill never makes a low-accuracy nuke outscore a guaranteed 100% KO
        const rawExpFrac = est.isDamaging ? est.expectedDamage / oppVisHp : 0;
        const cappedMinFrac = est.isDamaging ? Math.min(1.0, est.minDamage / oppVisHp) : 0;
        const effectiveFrac = est.isDamaging
          ? est.minDamage >= oppVisHp
            ? Math.max(0.95, cappedMinFrac) * est.hitChance
            : Math.min(1.05, rawExpFrac)
          : 0;
        const movesFirst =
          est.priority > 0 || est.attackerEffectiveSpeed >= est.defenderEffectiveSpeed;

        if (est.isDamaging) {
          components.damage = effectiveFrac * this.profile.weights.damage;

          // Subtle type-chart tiebreaker only (expectedDamage already applies effectiveness & STAB accurately)
          if (est.effectiveness >= 2) {
            components.typeMatchup = this.profile.weights.typeMatchup * 0.2;
          }

          // KO-now urgency bonus heavily weighted by accuracy
          if (est.minDamage >= oppVisHp) {
            components.koBonus =
              this.profile.weights.koBonus *
              est.hitChance *
              est.hitChance *
              (currentThreat.maxExpectedFrac >= 0.7 || !movesFirst ? 1.2 : 1.0);
          } else if (est.expectedDamage >= oppVisHp) {
            components.koBonus = this.profile.weights.koBonus * 0.72 * est.hitChance;
          } else if (est.maxDamage >= oppVisHp) {
            components.koBonus = this.profile.weights.koBonus * 0.28 * est.hitChance;
          }

          // Priority / speed edge
          if (est.priority > 0 && est.attackerEffectiveSpeed < est.defenderEffectiveSpeed && effectiveFrac >= 0.2) {
            components.speedEdge = this.profile.weights.speedEdge * 1.1;
          } else if (movesFirst && effectiveFrac >= 0.35) {
            components.speedEdge = this.profile.weights.speedEdge * 0.4;
          }

          // Recoil / SelfFaint awareness: blow up when critically low OR losing race badly with a KO shot and bench alive
          const effects = catMove?.effects ?? [];
          if (effects.some((e) => e.type === "SelfFaint")) {
            if (aliveCount <= 1 || (myHpFrac > 0.42 && myTurnsToKo <= oppTurnsToKo)) {
              components.uselessMovePenalty -= 120;
            } else if (myHpFrac <= 0.42 && effectiveFrac >= 0.75) {
              components.koBonus += 24;
            }
          }

          // PP conservation: save low-PP nukes when a higher-PP move also guarantees the KO
          if (slot.currentPp <= 2 && someOtherMoveCleanlyKos && est.minDamage >= oppVisHp && catMove && catMove.pp <= 10) {
            components.uselessMovePenalty -= 8;
          }
        } else if (catMove && catMove.power > 0 && est.effectiveness <= 0) {
          // Immune damaging move (e.g. Thunderbolt vs Golem, Normal vs Ghost)
          components.uselessMovePenalty = -120;
        }

        // Secondary & status move evaluation
        const effects = catMove?.effects ?? [];
        if (effects.length > 0 && est.effectiveness > 0) {
          for (const ef of effects) {
            if (ef.type === "ApplyStatus" && !ef.targetSelf) {
              const targetHasStatus = opp.status !== "NONE";
              const typeImmuneStatus =
                (ef.status === "BRN" && oppTypes.includes("Fire")) ||
                (ef.status === "PSN" && oppTypes.includes("Poison")) ||
                (ef.status === "FRZ" && oppTypes.includes("Ice"));

              if (catMove?.category === "Status" && (targetHasStatus || typeImmuneStatus)) {
                components.uselessMovePenalty = -120;
              } else if (!targetHasStatus && !typeImmuneStatus) {
                const chanceMult = (ef.chancePercent / 100) * est.hitChance;
                let baseStatusVal = 0;
                if (ef.status === "SLP") {
                  baseStatusVal = oppHpFrac >= 0.55 && bestDamageMoveFrac < 0.42 ? 1.25 : 0.4;
                } else if (ef.status === "PAR") {
                  baseStatusVal =
                    currentThreat.oppEffectiveSpeed > currentThreat.myEffectiveSpeed && bestDamageMoveFrac < 0.4
                      ? 1.05
                      : 0.2;
                } else if (ef.status === "BRN") {
                  baseStatusVal = oppIsPhysicalLeaning && bestDamageMoveFrac < 0.25 ? 0.4 : 0.05;
                } else if (ef.status === "PSN") {
                  baseStatusVal = bestDamageMoveFrac < 0.14 && oppHpFrac >= 0.65 ? 0.35 : 0.02;
                }
                const urgencyDampener =
                  bestDamageMoveFrac >= 0.45 || (currentThreat.maxExpectedFrac >= 0.8 && !movesFirst)
                    ? 0.08
                    : oppHpFrac < 0.35
                    ? 0.2
                    : 1.0;
                components.statusValue +=
                  baseStatusVal * chanceMult * urgencyDampener * this.profile.weights.statusValue;
              }
            } else if (ef.type === "ChangeStatStage") {
              const isMajorOffensiveBuff =
                ef.targetSelf &&
                Math.abs(ef.value) >= 2 &&
                (ef.targetStat === "Attack" || ef.targetStat === "Special" || ef.targetStat === "Speed");

              const stageObj = ef.targetSelf ? active.statStages : opp.statStages;
              const statKey = ef.targetStat.toLowerCase() as keyof typeof stageObj;
              const currentStage = stageObj[statKey] ?? 0;

              if (catMove?.category === "Status") {
                if ((ef.value > 0 && currentStage >= 6) || (ef.value < 0 && currentStage <= -6)) {
                  components.uselessMovePenalty = -120;
                } else if (ef.targetSelf && ef.targetStat === "Attack" && !hasPhysicalAttack) {
                  components.uselessMovePenalty = -50;
                } else if (ef.targetSelf && ef.targetStat === "Special" && !hasSpecialAttack && myHpFrac < 0.4) {
                  components.uselessMovePenalty = -30;
                } else if (
                  !isMajorOffensiveBuff ||
                  bestDamageMoveFrac >= 0.55 ||
                  currentThreat.maxExpectedMaxHpFrac >= 0.36 ||
                  myHpFrac < 0.65 ||
                  Math.abs(currentStage) >= 3
                ) {
                  // Only invest a turn in +2 setup moves when comfortably tanking hits; avoid minor +1/-1 tempo losses
                  components.statBoostValue -= 14;
                } else {
                  components.statBoostValue += 0.9 * this.profile.weights.statBoostValue;
                }
              }
            } else if (ef.type === "HealFraction" && ef.targetSelf && catMove?.category === "Status") {
              const isRest = catMove.id === "rest";
              if (myHpFrac >= 0.88 || (isRest && active.status === "SLP")) {
                components.uselessMovePenalty = -95;
              } else if (
                !isRest &&
                myHpFrac <= 0.52 &&
                currentThreat.maxExpectedMaxHpFrac <= 0.36 &&
                bestDamageMoveFrac < 0.65
              ) {
                const need = 1 - myHpFrac;
                components.healValue += need * this.profile.weights.healValue * 1.1;
              } else if (isRest && myHpFrac <= 0.32 && currentThreat.maxExpectedMaxHpFrac <= 0.25) {
                components.healValue += 0.45 * this.profile.weights.healValue;
              }
            }
          }
        }

        // Neutral penalty for non-damaging moves when their effect wasn't helpful
        if (catMove?.category === "Status" && sumComponents(components) === 0) {
          components.uselessMovePenalty = -45;
        }

        return {
          action,
          total: sumComponents(components),
          components,
          note: slot.id,
        };
      }

      if (action.type === "switch") {
        const cand = view.yourTeam[action.index];
        if (!cand || cand.currentHp <= 0) {
          components.uselessMovePenalty = -200;
          return { action, total: sumComponents(components), components };
        }

        const candHpFrac = cand.currentHp / Math.max(1, cand.maxHp);
        const candOff = opp
          ? bestOffensiveFraction(cand, opp, estimateDamage)
          : { bestFrac: 0, bestMinFrac: 0, bestEffectiveness: 1 };
        const candThreat = opp
          ? evaluatePublicOpponentThreat(opp, cand, estimateDamage, ctx.catalog)
          : {
              maxExpectedFrac: 0,
              maxDamageFrac: 0,
              maxExpectedMaxHpFrac: 0,
              oppEffectiveSpeed: 1,
              myEffectiveSpeed: 1,
            };

        const candMovesFirst = candThreat.myEffectiveSpeed >= candThreat.oppEffectiveSpeed;
        const candMatchupScore =
          Math.min(1.25, candOff.bestFrac) * 1.2 -
          Math.min(1.4, candThreat.maxExpectedFrac) * 1.15 +
          candHpFrac * 0.25 +
          (candMovesFirst ? 0.18 : -0.06);

        if (isForcedSwitch) {
          // Forced switch: strongly reward fast guaranteed OHKOs (0 damage taken) and healthy non-sleeping counters
          const incapacitationPenalty =
            cand.status === "SLP" || cand.status === "FRZ" ? 32 : cand.status === "NONE" ? -6 : 6;
          const cleanSpeedKoBonus =
            candMovesFirst && candOff.bestMinFrac >= 0.95 ? 28 : candOff.bestMinFrac >= 0.95 ? 10 : 0;
          const forcedScore =
            candMatchupScore * 45 +
            candHpFrac * 24 +
            cleanSpeedKoBonus -
            incapacitationPenalty -
            (candThreat.maxExpectedFrac >= 0.9 && !candMovesFirst ? 40 : 0);
          components.switchValue = forcedScore;
          return {
            action,
            total: sumComponents(components),
            components,
            note: `forced->${cand.name}`,
          };
        }

        // Voluntary switch: only pivot out when walled or completely hopeless matchup vs a tanky counter
        const delta = candMatchupScore - currentMatchupScore;
        const switchIntoKoRisk = candThreat.maxExpectedFrac >= 0.42;
        const tradingStronglyNow =
          !currentIsWalled && (myTurnsToKo <= oppTurnsToKo || currentBestOffense >= 0.35);
        const safeTank = candThreat.maxExpectedMaxHpFrac <= 0.22 && candOff.bestFrac >= 0.55;
        const advantageBase =
          delta * 32 * this.profile.switchTendency -
          this.profile.weights.switchPenalty -
          16 +
          (currentIsWalled && candOff.bestFrac > 0.15 ? 74 : 0) +
          (currentMatchupBad && delta > 0.5 && safeTank ? 36 * this.profile.switchTendency : 0) -
          (dyingBeforeActing ? 55 : 0) -
          (tradingStronglyNow ? 48 : 0) -
          (switchIntoKoRisk ? 70 : 0);

        components.switchValue = advantageBase;

        // Hysteresis / switch-loop guard (relaxed only when active Pokémon is completely walled)
        const recentlySwitched =
          memory.lastSwitchTurn !== undefined && view.turnNumber - memory.lastSwitchTurn <= 2;
        const switchingBack =
          memory.lastSwitchedFromSpecies !== undefined &&
          memory.lastSwitchedFromSpecies.toLowerCase() === cand.speciesId.toLowerCase() &&
          view.turnNumber - (memory.lastSwitchTurn ?? 0) <= 3;

        if (!currentIsWalled) {
          if (switchingBack || memory.consecutiveSwitches >= 2) {
            components.switchLoopPenalty = -90;
          } else if (recentlySwitched) {
            components.switchLoopPenalty = -45;
          }
        }

        return {
          action,
          total: sumComponents(components),
          components,
          note: `switch->${cand.name}`,
        };
      }

      components.uselessMovePenalty = -150;
      return { action, total: sumComponents(components), components };
    });

    return breakdowns.sort((a, b) => b.total - a.total);
  }

  async chooseAction(
    view: BattleAIView,
    legalActions: Action[],
    ctx: AIContext
  ): Promise<AIDecision> {
    if (legalActions.length === 0) {
      throw new Error("HeuristicAI received empty legalActions");
    }

    const candidates = this.evaluateActions(view, legalActions, ctx);
    let chosen = candidates[0];

    // Controlled mistake injection for lower-difficulty gym leaders
    if (
      candidates.length > 1 &&
      this.profile.mistakeRate > 0 &&
      ctx.rng.nextDouble() < this.profile.mistakeRate
    ) {
      const nonCatastrophic = candidates.slice(1).filter((c) => c.total > -50);
      const pool = nonCatastrophic.length > 0 ? nonCatastrophic : candidates.slice(1);
      chosen = pool[ctx.rng.nextInt(0, pool.length - 1)];
    } else if (candidates.length > 1 && this.profile.temperature > 0.05) {
      // Softmax sampling centered at max score for numerical stability
      const maxScore = candidates[0].total;
      const temp = Math.max(0.05, this.profile.temperature);
      const weights = candidates.map((c) => Math.exp(Math.max(-20, (c.total - maxScore) / temp)));
      const weightSum = weights.reduce((acc, w) => acc + w, 0);
      let roll = ctx.rng.nextDouble() * weightSum;
      for (let i = 0; i < candidates.length; i++) {
        roll -= weights[i];
        if (roll <= 0) {
          chosen = candidates[i];
          break;
        }
      }
    } else if (candidates.length > 1) {
      // Deterministic tie-break using seeded RNG only among nearly identical top candidates
      const topScore = candidates[0].total;
      const tied = candidates.filter((c) => Math.abs(c.total - topScore) <= 1e-4);
      chosen = tied[ctx.rng.nextInt(0, tied.length - 1)] ?? candidates[0];
    }

    if (ctx.memory) {
      const active = view.yourTeam[view.activeIndex];
      ctx.memory.lastActionTurn = view.turnNumber;
      if (chosen.action.type === "switch") {
        ctx.memory.lastSwitchTurn = view.turnNumber;
        ctx.memory.lastSwitchedFromSpecies = active?.speciesId;
        ctx.memory.lastSwitchedToSpecies = view.yourTeam[chosen.action.index]?.speciesId;
        ctx.memory.consecutiveSwitches += 1;
      } else {
        ctx.memory.consecutiveSwitches = 0;
      }
    }

    return {
      action: chosen.action,
      breakdown: chosen,
      candidates,
    };
  }
}
