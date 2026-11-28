import type { Action, PlayerPokemon, StatusEffect } from "@pokemon/protocol";
import type { DamageEstimateResult } from "@pokemon/engine-binding";
import type { AIDataCatalog } from "./dataCatalog.js";
import { GEN1_TYPES } from "./dataCatalog.js";
import type { BattleAIView, DamageEstimatorFn } from "./types.js";

export const FEATURE_SCHEMA_VERSION = "1.0.0";

const STATUS_CODES: readonly StatusEffect[] = ["NONE", "PAR", "BRN", "PSN", "SLP", "FRZ"];

function buildFeatureNames(): string[] {
  const names: string[] = [
    "turn_norm",
    "is_forced_switch",
    "action_is_move",
    "action_is_switch",
    "my_active_hp_frac",
    ...GEN1_TYPES.map((t) => `my_type_${t.toLowerCase()}`),
    ...STATUS_CODES.map((s) => `my_status_${s.toLowerCase()}`),
    "my_stage_atk",
    "my_stage_def",
    "my_stage_spc",
    "my_stage_spd",
    "my_stage_acc",
    "my_stage_eva",
    "opp_active_present",
    "opp_active_hp_frac",
    ...GEN1_TYPES.map((t) => `opp_type_${t.toLowerCase()}`),
    ...STATUS_CODES.map((s) => `opp_status_${s.toLowerCase()}`),
    "opp_stage_atk",
    "opp_stage_def",
    "opp_stage_spc",
    "opp_stage_spd",
    "opp_stage_acc",
    "opp_stage_eva",
    "opp_revealed_moves_frac",
    "my_alive_frac",
    "opp_alive_frac",
    "my_total_hp_frac",
    "opp_revealed_bench_frac",
    "speed_advantage",
    "speed_ratio_norm",
    "bench_best_matchup",
    // Candidate action specific features
    "cand_est_min_frac",
    "cand_est_max_frac",
    "cand_est_expected_frac",
    "cand_effectiveness_norm",
    "cand_is_stab",
    "cand_hit_chance",
    "cand_crit_chance",
    "cand_priority",
    "cand_can_ko_min",
    "cand_can_ko_expected",
    "cand_moves_first",
    "cand_pp_frac",
    "cand_is_status_move",
    "cand_status_useful",
    "cand_is_boost_move",
    "cand_is_heal_move",
    "cand_is_self_faint",
    "opp_max_expected_threat_frac",
    "opp_can_ko_me",
    "cand_switch_hp_frac",
    "cand_switch_healthy",
    "cand_switch_offense_frac",
    "cand_switch_incoming_threat_frac",
    "cand_switch_ko_risk",
  ];
  return names;
}

export const FEATURE_NAMES: readonly string[] = buildFeatureNames();

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function resolveTypes(speciesId: string, declaredTypes: readonly string[], catalog: AIDataCatalog): readonly string[] {
  if (declaredTypes.length > 0) return declaredTypes;
  return catalog.getSpecies(speciesId)?.types ?? [];
}

function estimateBestPublicThreat(
  oppActive: NonNullable<BattleAIView["opponentPublic"]["active"]>,
  defender: PlayerPokemon,
  estimateDamage: DamageEstimatorFn,
  catalog: AIDataCatalog
): { maxExpectedFrac: number; maxDamageFrac: number; oppEffectiveSpeed: number; myEffectiveSpeed: number } {
  const threatMoveIds = catalog.getPublicOpponentThreatMoveIds(oppActive);
  let maxExpectedFrac = 0;
  let maxDamageFrac = 0;
  let oppEffectiveSpeed = 0;
  let myEffectiveSpeed = 0;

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
    const targetHp = Math.max(1, defender.currentHp);
    maxExpectedFrac = Math.max(maxExpectedFrac, est.expectedDamage / targetHp);
    maxDamageFrac = Math.max(maxDamageFrac, est.maxDamage / targetHp);
  }

  return { maxExpectedFrac, maxDamageFrac, oppEffectiveSpeed, myEffectiveSpeed };
}

function estimatePokemonBestMoveFrac(
  attacker: PlayerPokemon,
  oppActive: NonNullable<BattleAIView["opponentPublic"]["active"]>,
  estimateDamage: DamageEstimatorFn
): number {
  let best = 0;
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
    best = Math.max(best, Math.min(1.5, est.expectedDamage / oppVisHp));
  }
  return best;
}

/**
 * Converts visible player state + candidate action into a deterministic numeric vector
 * of length FEATURE_NAMES.length. Strictly uses BattleAIView public fields only.
 */
export function extractStateFeatures(
  view: BattleAIView,
  action: Action,
  estimateDamage: DamageEstimatorFn,
  catalog: AIDataCatalog
): number[] {
  const myActive = view.yourTeam[view.activeIndex];
  const oppActive = view.opponentPublic.active;
  const totalSize = Math.max(1, view.opponentPublic.totalTeamSize, view.yourTeam.length);

  const vec: number[] = [];

  // 1. Global / action flags
  vec.push(clamp01(view.turnNumber / 50));
  vec.push(view.phase.startsWith("ForcedSwitch") ? 1 : 0);
  vec.push(action.type === "move" ? 1 : 0);
  vec.push(action.type === "switch" ? 1 : 0);

  // 2. Own active features
  const myHpFrac = myActive ? clamp01(myActive.currentHp / Math.max(1, myActive.maxHp)) : 0;
  vec.push(myHpFrac);
  const myTypes = myActive ? resolveTypes(myActive.speciesId, myActive.types, catalog) : [];
  for (const t of GEN1_TYPES) {
    vec.push(myTypes.includes(t) ? 1 : 0);
  }
  for (const s of STATUS_CODES) {
    vec.push(myActive?.status === s ? 1 : 0);
  }
  vec.push((myActive?.statStages.attack ?? 0) / 6);
  vec.push((myActive?.statStages.defense ?? 0) / 6);
  vec.push((myActive?.statStages.special ?? 0) / 6);
  vec.push((myActive?.statStages.speed ?? 0) / 6);
  vec.push((myActive?.statStages.accuracy ?? 0) / 6);
  vec.push((myActive?.statStages.evasion ?? 0) / 6);

  // 3. Opponent active public features (zero hidden fields)
  vec.push(oppActive ? 1 : 0);
  vec.push(oppActive ? clamp01(oppActive.hpPercent / 100) : 0);
  const oppTypes = oppActive ? resolveTypes(oppActive.speciesId, oppActive.types, catalog) : [];
  for (const t of GEN1_TYPES) {
    vec.push(oppTypes.includes(t) ? 1 : 0);
  }
  for (const s of STATUS_CODES) {
    vec.push(oppActive?.status === s ? 1 : 0);
  }
  vec.push((oppActive?.statStages.attack ?? 0) / 6);
  vec.push((oppActive?.statStages.defense ?? 0) / 6);
  vec.push((oppActive?.statStages.special ?? 0) / 6);
  vec.push((oppActive?.statStages.speed ?? 0) / 6);
  vec.push((oppActive?.statStages.accuracy ?? 0) / 6);
  vec.push((oppActive?.statStages.evasion ?? 0) / 6);
  vec.push(oppActive ? clamp01(oppActive.revealedMoves.length / 4) : 0);

  // 4. Team summaries
  const myAlive = view.yourTeam.filter((p) => p.currentHp > 0).length;
  const myTotalHpSum = view.yourTeam.reduce(
    (acc, p) => acc + clamp01(p.currentHp / Math.max(1, p.maxHp)),
    0
  );
  vec.push(clamp01(myAlive / Math.max(1, view.yourTeam.length)));
  vec.push(clamp01(view.opponentPublic.aliveCount / totalSize));
  vec.push(clamp01(myTotalHpSum / Math.max(1, view.yourTeam.length)));
  vec.push(clamp01((view.opponentPublic.revealedBench?.length ?? 0) / totalSize));

  // 5. Speed & threat context against opponent active
  let oppThreat = { maxExpectedFrac: 0, maxDamageFrac: 0, oppEffectiveSpeed: 1, myEffectiveSpeed: 1 };
  if (myActive && oppActive) {
    oppThreat = estimateBestPublicThreat(oppActive, myActive, estimateDamage, catalog);
  }
  const speedAdv =
    oppThreat.myEffectiveSpeed > oppThreat.oppEffectiveSpeed
      ? 1
      : oppThreat.myEffectiveSpeed < oppThreat.oppEffectiveSpeed
      ? -1
      : 0;
  const speedRatio =
    oppThreat.oppEffectiveSpeed > 0
      ? Math.min(2, oppThreat.myEffectiveSpeed / Math.max(1, oppThreat.oppEffectiveSpeed)) / 2
      : 0.5;
  vec.push(speedAdv);
  vec.push(speedRatio);

  // Bench best matchup summary
  let benchBestMatchup = 0;
  if (oppActive) {
    for (let i = 0; i < view.yourTeam.length; i++) {
      if (i === view.activeIndex || view.yourTeam[i].currentHp <= 0) continue;
      const candOff = estimatePokemonBestMoveFrac(view.yourTeam[i], oppActive, estimateDamage);
      benchBestMatchup = Math.max(benchBestMatchup, clamp01(candOff));
    }
  }
  vec.push(benchBestMatchup);

  // 6. Candidate move vs switch features
  let est: DamageEstimateResult | null = null;
  let movePpFrac = 0;
  let isStatusMove = 0;
  let statusUseful = 0;
  let isBoostMove = 0;
  let isHealMove = 0;
  let isSelfFaint = 0;

  if (action.type === "move" && myActive && oppActive) {
    const slot = myActive.moves[action.index];
    if (slot) {
      movePpFrac = clamp01(slot.currentPp / Math.max(1, slot.maxPp));
      const catMove = catalog.getMove(slot.id);
      est = estimateDamage({
        attacker: {
          speciesId: myActive.speciesId,
          level: myActive.level,
          status: myActive.status,
          statStages: myActive.statStages,
        },
        defender: {
          speciesId: oppActive.speciesId,
          level: oppActive.level,
          status: oppActive.status,
          statStages: oppActive.statStages,
        },
        moveId: slot.id,
      });

      const effects = catMove?.effects ?? [];
      if (catMove?.category === "Status") {
        isStatusMove = 1;
      }
      if (effects.some((e) => e.type === "ApplyStatus" && !e.targetSelf)) {
        const stEff = effects.find((e) => e.type === "ApplyStatus" && !e.targetSelf);
        const immuneFire = stEff?.status === "BRN" && oppTypes.includes("Fire");
        const immunePoison = stEff?.status === "PSN" && oppTypes.includes("Poison");
        const immuneFreeze = stEff?.status === "FRZ" && oppTypes.includes("Ice");
        if (oppActive.status === "NONE" && est.effectiveness > 0 && !immuneFire && !immunePoison && !immuneFreeze) {
          statusUseful = 1;
        }
      }
      if (effects.some((e) => e.type === "ChangeStatStage")) {
        isBoostMove = 1;
      }
      if (effects.some((e) => e.type === "HealFraction" && e.targetSelf)) {
        isHealMove = 1;
      }
      if (effects.some((e) => e.type === "SelfFaint")) {
        isSelfFaint = 1;
      }
    }
  }

  const oppVisHp =
    est && oppActive
      ? Math.max(1, (oppActive.hpPercent / 100) * Math.max(1, est.defenderMaxHp))
      : 100;

  const estMinFrac = est ? Math.min(1.5, est.minDamage / oppVisHp) : 0;
  const estMaxFrac = est ? Math.min(1.5, est.maxDamage / oppVisHp) : 0;
  const estExpectedFrac = est ? Math.min(1.5, est.expectedDamage / oppVisHp) : 0;
  const canKoMin = est && est.isDamaging && est.minDamage >= oppVisHp ? 1 : 0;
  const canKoExp = est && est.isDamaging && est.expectedDamage >= oppVisHp ? 1 : 0;
  const movesFirst = est
    ? est.priority > 0 || est.attackerEffectiveSpeed >= est.defenderEffectiveSpeed
      ? 1
      : 0
    : 0;

  vec.push(estMinFrac);
  vec.push(estMaxFrac);
  vec.push(estExpectedFrac);
  vec.push(est ? clamp01(est.effectiveness / 4) : 0);
  vec.push(est?.isStab ? 1 : 0);
  vec.push(est ? clamp01(est.hitChance) : 0);
  vec.push(est ? clamp01(est.critChance) : 0);
  vec.push(est ? clamp01((est.priority + 1) / 2) : 0.5);
  vec.push(canKoMin);
  vec.push(canKoExp);
  vec.push(movesFirst);
  vec.push(movePpFrac);
  vec.push(isStatusMove);
  vec.push(statusUseful);
  vec.push(isBoostMove);
  vec.push(isHealMove);
  vec.push(isSelfFaint);

  vec.push(Math.min(1.5, oppThreat.maxExpectedFrac));
  vec.push(oppThreat.maxExpectedFrac >= 1 ? 1 : 0);

  // Switch target features
  let swHpFrac = 0;
  let swHealthy = 0;
  let swOffense = 0;
  let swThreat = 0;
  let swKoRisk = 0;

  if (action.type === "switch") {
    const cand = view.yourTeam[action.index];
    if (cand && cand.currentHp > 0) {
      swHpFrac = clamp01(cand.currentHp / Math.max(1, cand.maxHp));
      swHealthy = cand.status === "NONE" ? 1 : 0;
      if (oppActive) {
        swOffense = Math.min(1.5, estimatePokemonBestMoveFrac(cand, oppActive, estimateDamage));
        const inc = estimateBestPublicThreat(oppActive, cand, estimateDamage, catalog);
        swThreat = Math.min(1.5, inc.maxExpectedFrac);
        swKoRisk = inc.maxExpectedFrac >= 0.85 ? 1 : 0;
      }
    }
  }

  vec.push(swHpFrac);
  vec.push(swHealthy);
  vec.push(swOffense);
  vec.push(swThreat);
  vec.push(swKoRisk);

  return vec;
}
