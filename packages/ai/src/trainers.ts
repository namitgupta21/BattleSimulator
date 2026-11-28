import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { TrainerSummary } from "@pokemon/protocol";
import type { EngineAdapter } from "@pokemon/engine-binding";
import type { AIProfile } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const AIProfileWeightsSchema = z.object({
  damage: z.number().min(0).max(500),
  koBonus: z.number().min(0).max(500),
  speedEdge: z.number().min(0).max(200),
  typeMatchup: z.number().min(0).max(200),
  statusValue: z.number().min(0).max(200),
  statBoostValue: z.number().min(0).max(200),
  healValue: z.number().min(0).max(200),
  switchPenalty: z.number().min(0).max(200),
});

export const AIProfileSchema: z.ZodType<AIProfile> = z.object({
  baseType: z.enum(["heuristic", "greedy", "random"]),
  temperature: z.number().min(0).max(100),
  mistakeRate: z.number().min(0).max(1),
  switchTendency: z.number().min(0).max(3),
  weights: AIProfileWeightsSchema,
});

export const TrainerTeamMemberSchema = z.object({
  speciesId: z.string().min(1),
  level: z.number().int().min(1).max(100).default(50),
  moves: z.array(z.string().min(1)).min(1).max(4),
});

export const TrainerDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  specialtyType: z.string().min(1),
  tier: z.number().int().min(1),
  difficultyLabel: z.string().min(1),
  tagline: z.string().min(1),
  teamSize: z.number().int().min(1).max(6),
  team: z.array(TrainerTeamMemberSchema).min(1).max(6),
  aiProfile: AIProfileSchema,
});

export const TrainerRosterFileSchema = z.object({
  version: z.string().min(1),
  trainers: z.array(TrainerDefinitionSchema).min(1),
});

export type TrainerDefinition = z.infer<typeof TrainerDefinitionSchema>;
export type TrainerRosterFile = z.infer<typeof TrainerRosterFileSchema>;

export function toPublicTrainerSummary(trainer: TrainerDefinition): TrainerSummary {
  return {
    id: trainer.id,
    name: trainer.name,
    specialtyType: trainer.specialtyType,
    tier: trainer.tier,
    difficultyLabel: trainer.difficultyLabel,
    teamSize: trainer.teamSize,
    tagline: trainer.tagline,
  };
}

export function resolveTrainersFilePath(customPath?: string): string {
  const candidates = customPath
    ? [path.resolve(customPath)]
    : [
        path.resolve(process.cwd(), "data", "trainers.json"),
        path.resolve(process.cwd(), "../../data", "trainers.json"),
        path.resolve(process.cwd(), "../data", "trainers.json"),
        path.resolve(__dirname, "../../../data", "trainers.json"),
        path.resolve(__dirname, "../../../../data", "trainers.json"),
      ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    throw new Error(`Unable to locate data/trainers.json. Checked: ${candidates.join(", ")}`);
  }
  return found;
}

/**
 * Parses and validates trainer roster JSON and verifies every single trainer team builds cleanly
 * through the C++ engine's buildTeam adapter (fail-loud startup guard).
 */
export function loadAndValidateTrainerRoster(
  adapter: Pick<EngineAdapter, "buildTeam">,
  rosterFilePath?: string
): TrainerRosterFile {
  const resolved = resolveTrainersFilePath(rosterFilePath);
  const raw = fs.readFileSync(resolved, "utf-8");
  const parsed = TrainerRosterFileSchema.parse(JSON.parse(raw));

  const seenIds = new Set<string>();
  for (const trainer of parsed.trainers) {
    if (seenIds.has(trainer.id)) {
      throw new Error(`Duplicate trainer id '${trainer.id}' in ${resolved}`);
    }
    seenIds.add(trainer.id);

    if (trainer.team.length !== trainer.teamSize) {
      throw new Error(
        `Trainer '${trainer.id}' declares teamSize=${trainer.teamSize} but has ${trainer.team.length} Pokémon`
      );
    }

    const built = adapter.buildTeam(trainer.team);
    if (built.pokemon.length !== trainer.teamSize) {
      throw new Error(
        `Trainer '${trainer.id}' team build size mismatch: expected ${trainer.teamSize}, got ${built.pokemon.length}`
      );
    }
  }

  return parsed;
}
