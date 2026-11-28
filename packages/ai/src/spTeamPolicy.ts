import type {
  CatalogMove,
  CatalogSpecies,
  EngineAdapter,
  EngineTeamData,
  TeamMemberSpec,
} from "@pokemon/engine-binding";
import type { AIDataCatalog } from "./dataCatalog.js";
import { createSeededRng, type SeededRng } from "./rng.js";

export const SP_TEAM_POLICY_VERSION = "1.0.0";

export interface SinglePlayerTeamPolicyRule {
  tierMin: number;
  tierMax: number;
  label: string;
  minBst: number;
  minDecentMovePower: number;
}

/**
 * Versioned Gen 1 Single-Player player team quality bands.
 * Kept strictly isolated from C++ TeamGenerator and PvP matchmaking so PvP stays untouched.
 */
export const SP_TEAM_POLICY_TIERS: readonly SinglePlayerTeamPolicyRule[] = [
  { tierMin: 1, tierMax: 2, label: "Early Gym (2v2)", minBst: 260, minDecentMovePower: 50 },
  { tierMin: 3, tierMax: 4, label: "Mid-Early Gym (3v3)", minBst: 305, minDecentMovePower: 55 },
  { tierMin: 5, tierMax: 8, label: "Late Gym (4v4-5v5)", minBst: 345, minDecentMovePower: 60 },
  { tierMin: 9, tierMax: 12, label: "Elite Four (5v5)", minBst: 365, minDecentMovePower: 60 },
  { tierMin: 13, tierMax: 99, label: "Champion (6v6)", minBst: 410, minDecentMovePower: 65 },
];

export function computeGen1Bst(species: CatalogSpecies): number {
  const s = species.baseStats;
  return s.hp + s.attack + s.defense + s.special + s.speed;
}

export function getPolicyForTrainerTier(trainerTier: number): SinglePlayerTeamPolicyRule {
  return (
    SP_TEAM_POLICY_TIERS.find(
      (r) => trainerTier >= r.tierMin && trainerTier <= r.tierMax
    ) ?? SP_TEAM_POLICY_TIERS[SP_TEAM_POLICY_TIERS.length - 1]
  );
}

export function isDecentDamagingMove(move: CatalogMove, minDecentMovePower: number): boolean {
  if (move.category !== "Status" && move.power >= minDecentMovePower) {
    return true;
  }
  return (move.effects ?? []).some((ef) => ef.type === "SetDamageLevel");
}

function getMoveSampleWeight(
  move: CatalogMove,
  speciesTypes: readonly string[],
  minDecentMovePower: number
): number {
  const stab = speciesTypes.includes(move.type);
  if (isDecentDamagingMove(move, minDecentMovePower)) {
    return stab ? 4 : 3;
  }
  if (move.category !== "Status" && move.power > 0) {
    return 1;
  }
  const hasHighImpactStatus = (move.effects ?? []).some(
    (ef) =>
      (ef.type === "ApplyStatus" && (ef.status === "SLP" || ef.status === "PAR")) ||
      ef.type === "HealFraction" ||
      (ef.type === "ChangeStatStage" && Math.abs(ef.value) >= 2 && ef.targetSelf)
  );
  return hasHighImpactStatus ? 2 : 1;
}

function sampleWeightedMove(
  pool: readonly CatalogMove[],
  speciesTypes: readonly string[],
  minDecentMovePower: number,
  rng: SeededRng
): CatalogMove {
  if (pool.length === 1) return pool[0];
  let total = 0;
  const weights = pool.map((m) => {
    const w = getMoveSampleWeight(m, speciesTypes, minDecentMovePower);
    total += w;
    return w;
  });
  let roll = rng.nextDouble() * total;
  for (let i = 0; i < pool.length; i++) {
    roll -= weights[i];
    if (roll <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

/**
 * Generates a deterministic, validated Level-50 Single-Player player team according to
 * `SP_TEAM_POLICY_VERSION` without mutating shared TeamGenerator or PvP behavior.
 */
export function generateSinglePlayerTeam(
  adapter: Pick<EngineAdapter, "buildTeam">,
  catalog: AIDataCatalog,
  seed: number,
  trainerTier: number,
  teamSize: number,
  level = 50
): EngineTeamData {
  const rule = getPolicyForTrainerTier(trainerTier);
  const rng = createSeededRng(seed, `sp-policy-${SP_TEAM_POLICY_VERSION}-tier-${trainerTier}`);

  const allSpecies = catalog.getAllSpecies();
  const resolveAvailableMoves = (sp: CatalogSpecies): CatalogMove[] => {
    const rawPool = catalog.getLearnset(sp.id);
    const seen = new Set<string>();
    const out: CatalogMove[] = [];
    for (const mId of rawPool) {
      const m = catalog.getMove(mId);
      if (m && !seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
    return out;
  };

  let eligible = allSpecies
    .map((sp) => {
      const moves = resolveAvailableMoves(sp);
      const decentMoves = moves.filter((m) => isDecentDamagingMove(m, rule.minDecentMovePower));
      return { sp, moves, decentMoves, bst: computeGen1Bst(sp) };
    })
    .filter((entry) => entry.bst >= rule.minBst && entry.decentMoves.length > 0);

  // Defensive fallback only if custom/tiny test catalog has fewer than `teamSize` matches
  if (eligible.length < teamSize) {
    eligible = allSpecies
      .map((sp) => {
        const moves = resolveAvailableMoves(sp);
        const decentMoves = moves.filter((m) => isDecentDamagingMove(m, 1));
        return { sp, moves, decentMoves, bst: computeGen1Bst(sp) };
      })
      .filter((entry) => entry.decentMoves.length > 0);
  }

  if (eligible.length < teamSize) {
    throw new Error(
      `SinglePlayerTeamPolicy(${SP_TEAM_POLICY_VERSION}) found only ${eligible.length} eligible species for teamSize=${teamSize}`
    );
  }

  // Deterministic partial Fisher-Yates shuffle
  const pool = [...eligible];
  for (let i = 0; i < teamSize; i++) {
    const j = rng.nextInt(i, pool.length - 1);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  const specs: TeamMemberSpec[] = [];
  for (let i = 0; i < teamSize; i++) {
    const entry = pool[i];
    const chosen: CatalogMove[] = [];

    // Slot 1: guarantee at least one decent damaging move
    const firstMove = sampleWeightedMove(
      entry.decentMoves,
      entry.sp.types,
      rule.minDecentMovePower,
      rng
    );
    chosen.push(firstMove);

    let remaining = entry.moves.filter((m) => m.id !== firstMove.id);
    while (chosen.length < 4 && remaining.length > 0) {
      const next = sampleWeightedMove(
        remaining,
        entry.sp.types,
        rule.minDecentMovePower,
        rng
      );
      chosen.push(next);
      remaining = remaining.filter((m) => m.id !== next.id);
    }

    specs.push({
      speciesId: entry.sp.id,
      level,
      moves: chosen.map((m) => m.id),
    });
  }

  return adapter.buildTeam(specs);
}
