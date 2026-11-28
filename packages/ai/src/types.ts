import type {
  Action,
  TurnPromptPayload,
  TurnResultPayload,
} from "@pokemon/protocol";
import type {
  DamageEstimateQuery,
  DamageEstimateResult,
} from "@pokemon/engine-binding";
import type { SeededRng } from "./rng.js";
import type { AIDataCatalog } from "./dataCatalog.js";

/**
 * Strictly derived from the exact shared protocol payloads a human client receives
 * (TurnResultPayload + TurnPromptPayload phase). Contains zero hidden opponent fields.
 */
export type BattleAIView = Pick<
  TurnResultPayload,
  "turnNumber" | "activeIndex" | "yourTeam" | "opponentPublic"
> &
  Pick<TurnPromptPayload, "phase"> & {
    playerSide?: TurnResultPayload["playerSide"];
    events?: TurnResultPayload["events"];
  };

export type DamageEstimatorFn = (query: DamageEstimateQuery) => DamageEstimateResult;

export interface ScoreComponents {
  damage: number;
  koBonus: number;
  speedEdge: number;
  typeMatchup: number;
  statusValue: number;
  statBoostValue: number;
  healValue: number;
  uselessMovePenalty: number;
  switchValue: number;
  switchLoopPenalty: number;
}

export interface ActionScoreBreakdown {
  action: Action;
  total: number;
  components: ScoreComponents;
  note?: string;
}

export interface AIDecision {
  action: Action;
  breakdown?: ActionScoreBreakdown;
  candidates?: ActionScoreBreakdown[];
  timedOut?: boolean;
  fallbackUsed?: boolean;
}

export interface AIBattleMemory {
  lastActionTurn?: number;
  lastSwitchTurn?: number;
  lastSwitchedFromSpecies?: string;
  lastSwitchedToSpecies?: string;
  consecutiveSwitches: number;
}

export interface AIContext {
  rng: SeededRng;
  /** Wall-clock epoch ms deadline (e.g. Date.now() + 50). Use Infinity to disable wall-clock timeouts. */
  deadlineMs: number;
  signal: AbortSignal;
  estimateDamage: DamageEstimatorFn;
  catalog: AIDataCatalog;
  /** Optional deterministic compute budget (max estimateDamage / candidate scoring calls). */
  maxOperations?: number;
  /** Tracks operation count & per-battle switch history across turns. */
  memory?: AIBattleMemory;
}

export interface BattleAI {
  readonly id: string;
  readonly name: string;
  chooseAction(
    view: BattleAIView,
    legalActions: Action[],
    ctx: AIContext
  ): Promise<AIDecision>;
}

export interface AIProfileWeights {
  damage: number;
  koBonus: number;
  speedEdge: number;
  typeMatchup: number;
  statusValue: number;
  statBoostValue: number;
  healValue: number;
  switchPenalty: number;
}

export interface AIProfile {
  baseType: "heuristic" | "greedy" | "random";
  /** Softmax temperature (<= 0.05 = nearly deterministic argmax; higher = softer choices). */
  temperature: number;
  /** Probability [0, 1] of intentionally making a non-optimal choice for personality/difficulty. */
  mistakeRate: number;
  /** Multiplier on willingness to switch voluntarily (e.g. 0.2 = stubborn, 1.0 = smart). */
  switchTendency: number;
  weights: AIProfileWeights;
}
