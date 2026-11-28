import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Action, PlayerSide } from "@pokemon/protocol";
import {
  FEATURE_NAMES,
  FEATURE_SCHEMA_VERSION,
  extractStateFeatures,
  type AIDataCatalog,
  type AIContext,
  type AIDecision,
  type BattleAI,
  type BattleAIView,
  type DamageEstimatorFn,
} from "@pokemon/ai";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ARENA_LOG_SCHEMA_VERSION = "1.0.0";

export interface ArenaLogHeader {
  recordType: "header";
  schemaVersion: string;
  featureSchemaVersion: string;
  featureNames: string[];
  engineVersion: string;
  datasetVersion: string;
  rosterVersion: string;
  seedBase: number;
  epsilon: number;
  temperature: number;
}

export interface ArenaDecisionRecord {
  recordType: "decision";
  schemaVersion: string;
  featureSchemaVersion: string;
  battleSeed: number;
  aIsP1: boolean;
  side: PlayerSide;
  competitor: "a" | "b";
  competitorLabel: string;
  turn: number;
  phase: BattleAIView["phase"];
  view: BattleAIView;
  legalActions: Array<{
    action: Action;
    features: number[];
  }>;
  chosenIndex: number;
  chosenAction: Action;
  gameWinner: PlayerSide | "draw";
  outcome: "win" | "loss" | "draw";
}

function findDataDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "data"),
    path.resolve(process.cwd(), "../../data"),
    path.resolve(__dirname, "../../../data"),
    path.resolve(__dirname, "../../../../data"),
  ];
  return candidates.find((d) => fs.existsSync(path.join(d, "pokemon.json"))) ?? null;
}

export function resolveArenaMetadataVersions(rosterVersion: string): {
  engineVersion: string;
  datasetVersion: string;
  rosterVersion: string;
} {
  let engineVersion = "1.0.0";
  const pkgCandidates = [
    path.resolve(process.cwd(), "package.json"),
    path.resolve(__dirname, "../../../package.json"),
  ];
  const rootPkgPath = pkgCandidates.find((p) => fs.existsSync(p));
  if (rootPkgPath) {
    try {
      const parsed = JSON.parse(fs.readFileSync(rootPkgPath, "utf-8")) as { version?: string };
      if (parsed.version) engineVersion = parsed.version;
    } catch {
      // Fallback to default version
    }
  }

  let datasetVersion = "unknown";
  const dataDir = findDataDir();
  if (dataDir) {
    const hash = crypto.createHash("sha256");
    for (const file of ["pokemon.json", "moves.json", "type_chart.json", "excluded_moves.json"]) {
      const fp = path.join(dataDir, file);
      if (fs.existsSync(fp)) {
        hash.update(fs.readFileSync(fp));
      }
    }
    datasetVersion = `sha256:${hash.digest("hex").slice(0, 12)}`;
  }

  return { engineVersion, datasetVersion, rosterVersion };
}

/**
 * Deterministic epsilon-greedy + softmax exploration wrapper used when collecting
 * training/evaluation trajectories in `tools/ai-arena`.
 */
export class ExplorationAI implements BattleAI {
  readonly id: string;
  readonly name: string;

  constructor(
    private readonly base: BattleAI,
    private readonly epsilon: number,
    private readonly temperature: number
  ) {
    this.id = base.id;
    this.name = base.name;
  }

  async chooseAction(
    view: BattleAIView,
    legalActions: Action[],
    ctx: AIContext
  ): Promise<AIDecision> {
    const exploreRng = ctx.rng.fork("explore");
    const decision = await this.base.chooseAction(view, legalActions, ctx);

    if (legalActions.length <= 1) {
      return decision;
    }

    if (this.epsilon > 0 && exploreRng.nextDouble() < this.epsilon) {
      const idx = exploreRng.nextInt(0, legalActions.length - 1);
      return {
        ...decision,
        action: legalActions[idx],
      };
    }

    if (this.temperature > 0 && decision.candidates && decision.candidates.length > 0) {
      const cands = decision.candidates;
      let maxScore = -Infinity;
      for (const c of cands) {
        if (c.total > maxScore) maxScore = c.total;
      }
      const weights = cands.map((c) => Math.exp((c.total - maxScore) / this.temperature));
      const sum = weights.reduce((acc, w) => acc + w, 0);
      if (Number.isFinite(sum) && sum > 0) {
        let r = exploreRng.nextDouble() * sum;
        for (let i = 0; i < cands.length; i++) {
          r -= weights[i];
          if (r <= 0) {
            return {
              ...decision,
              action: cands[i].action,
            };
          }
        }
        return {
          ...decision,
          action: cands[cands.length - 1].action,
        };
      }
    }

    return decision;
  }
}

export interface PendingDecisionInput {
  side: PlayerSide;
  competitor: "a" | "b";
  competitorLabel: string;
  view: BattleAIView;
  legalActions: Action[];
  chosenAction: Action;
  estimateDamage: DamageEstimatorFn;
  catalog: AIDataCatalog;
}

export class JsonlArenaLogger {
  private readonly fd: number;
  private closed = false;
  public readonly filePath: string;
  public recordsWritten = 0;

  constructor(
    filePath: string,
    headerMeta: {
      engineVersion: string;
      datasetVersion: string;
      rosterVersion: string;
      seedBase: number;
      epsilon: number;
      temperature: number;
    }
  ) {
    this.filePath = path.resolve(filePath);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.fd = fs.openSync(this.filePath, "w");

    const header: ArenaLogHeader = {
      recordType: "header",
      schemaVersion: ARENA_LOG_SCHEMA_VERSION,
      featureSchemaVersion: FEATURE_SCHEMA_VERSION,
      featureNames: [...FEATURE_NAMES],
      engineVersion: headerMeta.engineVersion,
      datasetVersion: headerMeta.datasetVersion,
      rosterVersion: headerMeta.rosterVersion,
      seedBase: headerMeta.seedBase,
      epsilon: headerMeta.epsilon,
      temperature: headerMeta.temperature,
    };
    fs.writeSync(this.fd, `${JSON.stringify(header)}\n`, null, "utf-8");
  }

  createGameBuffer(battleSeed: number, aIsP1: boolean): {
    recordDecision: (input: PendingDecisionInput) => void;
    finalizeGame: (gameWinner: PlayerSide | "draw") => void;
  } {
    const buffer: Array<Omit<ArenaDecisionRecord, "gameWinner" | "outcome">> = [];

    return {
      recordDecision: (input) => {
        const chosenIndex = input.legalActions.findIndex(
          (a) => a.type === input.chosenAction.type && a.index === input.chosenAction.index
        );
        const legalWithFeatures = input.legalActions.map((action) => ({
          action,
          features: extractStateFeatures(
            input.view,
            action,
            input.estimateDamage,
            input.catalog
          ),
        }));

        buffer.push({
          recordType: "decision",
          schemaVersion: ARENA_LOG_SCHEMA_VERSION,
          featureSchemaVersion: FEATURE_SCHEMA_VERSION,
          battleSeed,
          aIsP1,
          side: input.side,
          competitor: input.competitor,
          competitorLabel: input.competitorLabel,
          turn: input.view.turnNumber,
          phase: input.view.phase,
          view: input.view,
          legalActions: legalWithFeatures,
          chosenIndex,
          chosenAction: input.chosenAction,
        });
      },
      finalizeGame: (gameWinner) => {
        if (this.closed) return;
        let chunk = "";
        for (const entry of buffer) {
          const outcome: ArenaDecisionRecord["outcome"] =
            gameWinner === "draw"
              ? "draw"
              : gameWinner === entry.side
              ? "win"
              : "loss";
          const full: ArenaDecisionRecord = {
            ...entry,
            gameWinner,
            outcome,
          };
          chunk += `${JSON.stringify(full)}\n`;
          this.recordsWritten++;
        }
        if (chunk.length > 0) {
          fs.writeSync(this.fd, chunk, null, "utf-8");
        }
        buffer.length = 0;
      },
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    fs.closeSync(this.fd);
  }
}
