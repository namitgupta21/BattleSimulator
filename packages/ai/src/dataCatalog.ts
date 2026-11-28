import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CatalogMove,
  CatalogSpecies,
  EngineDataCatalog,
} from "@pokemon/engine-binding";
import type { OpponentPublicPokemon } from "@pokemon/protocol";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const GEN1_TYPES = [
  "Normal",
  "Fire",
  "Water",
  "Grass",
  "Electric",
  "Ice",
  "Fighting",
  "Poison",
  "Ground",
  "Flying",
  "Psychic",
  "Bug",
  "Rock",
  "Ghost",
  "Dragon",
] as const;

export type Gen1TypeName = (typeof GEN1_TYPES)[number];

/**
 * Documented fog-of-war STAB proxy moves assumed for unrevealed opponent movesets.
 * Only inferred from the opponent's visible species types — never real hidden moves.
 * All IDs verified against data/moves.json.
 */
export const ASSUMED_FOE_STAB_MOVE_BY_TYPE: Record<string, string> = {
  Normal: "body-slam",
  Fire: "flamethrower",
  Water: "surf",
  Grass: "razor-leaf",
  Electric: "thunderbolt",
  Ice: "ice-beam",
  Fighting: "submission",
  Poison: "sludge",
  Ground: "earthquake",
  Flying: "drill-peck",
  Psychic: "psychic",
  Bug: "leech-life",
  Rock: "rock-throw",
  Ghost: "lick",
  Dragon: "body-slam",
};

interface TypeChartFile {
  types: string[];
  effectiveness: Record<string, Record<string, number>>;
}

function findDataFile(fileName: string, dataDir?: string): string {
  const candidates = dataDir
    ? [path.resolve(dataDir, fileName)]
    : [
        path.resolve(process.cwd(), "data", fileName),
        path.resolve(process.cwd(), "../../data", fileName),
        path.resolve(process.cwd(), "../data", fileName),
        path.resolve(__dirname, "../../../data", fileName),
        path.resolve(__dirname, "../../../../data", fileName),
      ];
  const match = candidates.find((p) => fs.existsSync(p));
  if (!match) {
    throw new Error(`Unable to locate data/${fileName}. Checked: ${candidates.join(", ")}`);
  }
  return match;
}

export class AIDataCatalog {
  private readonly speciesMap = new Map<string, CatalogSpecies>();
  private readonly moveMap = new Map<string, CatalogMove>();
  private readonly moveByNameMap = new Map<string, CatalogMove>();
  private readonly learnsetsById = new Map<string, readonly string[]>();
  private readonly typeChart: Record<string, Record<string, number>>;

  constructor(
    catalog: EngineDataCatalog,
    typeChart?: Record<string, Record<string, number>>,
    dataDir?: string
  ) {
    for (const sp of catalog.species) {
      this.speciesMap.set(sp.id.toLowerCase(), sp);
    }
    for (const mv of catalog.moves) {
      this.moveMap.set(mv.id.toLowerCase(), mv);
      this.moveByNameMap.set(mv.name.toLowerCase(), mv);
    }
    this.typeChart = typeChart ?? AIDataCatalog.loadTypeChartFromDisk(dataDir);
    AIDataCatalog.loadLearnsetsInto(this.learnsetsById, dataDir);
  }

  private static loadLearnsetsInto(target: Map<string, readonly string[]>, dataDir?: string): void {
    try {
      const raw = fs.readFileSync(findDataFile("pokemon.json", dataDir), "utf-8");
      const parsed = JSON.parse(raw) as {
        pokemon?: Array<{ id: string; learnset?: string[]; defaultMoves?: string[] }>;
      };
      for (const p of parsed.pokemon ?? []) {
        const pool = p.learnset && p.learnset.length > 0 ? p.learnset : p.defaultMoves ?? [];
        target.set(p.id.toLowerCase(), pool);
      }
    } catch {
      // Optional when operating with pure in-memory mocks
    }
  }

  private static loadTypeChartFromDisk(dataDir?: string): Record<string, Record<string, number>> {
    const raw = fs.readFileSync(findDataFile("type_chart.json", dataDir), "utf-8");
    const parsed = JSON.parse(raw) as TypeChartFile;
    if (!parsed?.effectiveness) {
      throw new Error("Invalid type_chart.json: missing effectiveness map");
    }
    return parsed.effectiveness;
  }

  static loadFromDataDir(dataDir?: string): AIDataCatalog {
    const pokemonRaw = fs.readFileSync(findDataFile("pokemon.json", dataDir), "utf-8");
    const movesRaw = fs.readFileSync(findDataFile("moves.json", dataDir), "utf-8");
    const chart = AIDataCatalog.loadTypeChartFromDisk(dataDir);

    const pokemonJson = JSON.parse(pokemonRaw) as { pokemon: CatalogSpecies[] };
    const movesJson = JSON.parse(movesRaw) as { moves: CatalogMove[] };
    return new AIDataCatalog(
      { species: pokemonJson.pokemon, moves: movesJson.moves },
      chart
    );
  }

  getSpecies(speciesId: string): CatalogSpecies | undefined {
    return this.speciesMap.get(speciesId.toLowerCase());
  }

  getAllSpecies(): CatalogSpecies[] {
    return Array.from(this.speciesMap.values());
  }

  getLearnset(speciesId: string): readonly string[] {
    return this.learnsetsById.get(speciesId.toLowerCase()) ?? [];
  }

  getMove(moveIdOrName: string): CatalogMove | undefined {
    const key = moveIdOrName.toLowerCase();
    return this.moveMap.get(key) ?? this.moveByNameMap.get(key);
  }

  getTypeMultiplier(attackType: string, defenderTypes: readonly string[]): number {
    if (!this.typeChart) return 1.0;
    const normalizedAtk =
      this.typeChart[attackType] ??
      Object.entries(this.typeChart).find(([k]) => k.toLowerCase() === attackType.toLowerCase())?.[1];
    if (!normalizedAtk) return 1.0;
    let mult = 1.0;
    for (const defType of defenderTypes) {
      const val =
        normalizedAtk[defType] ??
        Object.entries(normalizedAtk).find(([k]) => k.toLowerCase() === defType.toLowerCase())?.[1];
      if (typeof val === "number") {
        mult *= val;
      }
    }
    return mult;
  }

  /**
   * Computes defensive weakness multiplier against an attacker's visible types.
   * Used for switch scoring & matchup intuition without touching hidden move data.
   */
  getBestTypeAdvantage(attackerTypes: readonly string[], defenderTypes: readonly string[]): number {
    let best = 0.5;
    for (const atkType of attackerTypes) {
      best = Math.max(best, this.getTypeMultiplier(atkType, defenderTypes));
    }
    return best;
  }

  /**
   * Resolves visible public threats for an opponent active Pokémon:
   * uses all revealedMoves plus documented STAB proxy moves for unrevealed slots.
   */
  getPublicOpponentThreatMoveIds(oppActive: OpponentPublicPokemon): string[] {
    const moveIds: string[] = [];
    const seen = new Set<string>();

    for (const rev of oppActive.revealedMoves) {
      const resolved = this.getMove(rev);
      if (resolved && !seen.has(resolved.id)) {
        seen.add(resolved.id);
        moveIds.push(resolved.id);
      }
    }

    // Fill unrevealed coverage slots using ONLY visible species types
    if (moveIds.length < 4) {
      const speciesTypes =
        oppActive.types.length > 0
          ? oppActive.types
          : this.getSpecies(oppActive.speciesId)?.types ?? ["Normal"];

      for (const t of speciesTypes) {
        const proxy = ASSUMED_FOE_STAB_MOVE_BY_TYPE[t];
        if (proxy && !seen.has(proxy) && this.getMove(proxy)) {
          seen.add(proxy);
          moveIds.push(proxy);
        }
      }

      if (!seen.has("body-slam") && this.getMove("body-slam") && moveIds.length < 4) {
        seen.add("body-slam");
        moveIds.push("body-slam");
      }
    }

    return moveIds;
  }
}
