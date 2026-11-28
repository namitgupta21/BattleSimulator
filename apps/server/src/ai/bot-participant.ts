import type {
  Action,
  BattleEndPayload,
  BattleStartPayload,
  PlayerSide,
  TurnPromptPayload,
  TurnResultPayload,
} from "@pokemon/protocol";
import type { EngineAdapter } from "@pokemon/engine-binding";
import {
  AIDataCatalog,
  FallbackAI,
  RandomAI,
  createAIFromProfile,
  createSeededRng,
  type AIBattleMemory,
  type BattleAI,
  type BattleAIView,
  type SeededRng,
  type TrainerDefinition,
} from "@pokemon/ai";
import type { Clock, TimerHandle } from "../clock/clock.js";
import type { BattleParticipantPort } from "../room/participant.js";

export interface BotParticipantOptions {
  side: PlayerSide;
  battleSeed: number;
  trainer: TrainerDefinition;
  adapter: EngineAdapter;
  catalog: AIDataCatalog;
  clock: Clock;
  onSubmitAction: (side: PlayerSide, action: Action) => void;
  onSubmitForcedSwitch: (side: PlayerSide, action: Action) => void;
  thinkingDelayMinMs?: number;
  thinkingDelayMaxMs?: number;
  delayMultiplier?: number;
  decisionBudgetMs?: number;
  onViewCaptured?: (view: BattleAIView) => void;
}

/**
 * Hexagonal AI seat implementing BattleParticipantPort.
 * Receives ONLY the exact sanitized payloads a human socket receives,
 * derives its PRNG from battleSeed + trainer.id, and never stalls a battle.
 */
export class BotParticipant implements BattleParticipantPort {
  readonly isBot = true;
  readonly side: PlayerSide;

  private readonly ai: BattleAI;
  private readonly rng: SeededRng;
  private readonly memory: AIBattleMemory = { consecutiveSwitches: 0 };
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly delayMultiplier: number;
  private readonly decisionBudgetMs: number;

  private latestView: BattleAIView | null = null;
  private pendingTimer?: TimerHandle;
  private abortController?: AbortController;
  private disposed = false;

  constructor(private readonly opts: BotParticipantOptions) {
    this.side = opts.side;
    this.rng = createSeededRng(opts.battleSeed, opts.trainer.id);
    this.minDelayMs = opts.thinkingDelayMinMs ?? 600;
    this.maxDelayMs = opts.thinkingDelayMaxMs ?? 1500;
    this.delayMultiplier = opts.delayMultiplier ?? 1;
    this.decisionBudgetMs = opts.decisionBudgetMs ?? 50;

    const primary = createAIFromProfile(
      opts.trainer.id,
      opts.trainer.aiProfile,
      opts.trainer.name
    );
    this.ai = new FallbackAI(primary, new RandomAI(), {
      onFallback: (reason, err) => {
        if (this.disposed || this.abortController?.signal.aborted) return;
        console.warn(
          `[BotParticipant:${opts.trainer.id}] Fallback (${reason}) used during battle seed ${opts.battleSeed}:`,
          err instanceof Error ? err.message : String(err ?? "")
        );
      },
    });
  }

  getLastCapturedView(): BattleAIView | null {
    return this.latestView;
  }

  onBattleStart(payload: BattleStartPayload): void {
    if (this.disposed) return;
    this.latestView = {
      turnNumber: 1,
      phase: "ActionSelection",
      playerSide: payload.playerSide ?? this.side,
      activeIndex: payload.activeIndex,
      yourTeam: payload.team,
      opponentPublic: payload.opponentPublic,
      events: [],
    };
  }

  onTurnResult(payload: TurnResultPayload): void {
    if (this.disposed) return;
    this.latestView = {
      turnNumber: payload.turnNumber,
      phase: this.latestView?.phase ?? "ActionSelection",
      playerSide: payload.playerSide ?? this.side,
      activeIndex: payload.activeIndex,
      yourTeam: payload.yourTeam,
      opponentPublic: payload.opponentPublic,
      events: payload.events,
    };
  }

  onTurnPrompt(payload: TurnPromptPayload): void {
    if (this.disposed || payload.legalActions.length === 0) return;

    const baseView = this.latestView;
    if (!baseView) return;

    const turnView: BattleAIView = {
      ...baseView,
      turnNumber: payload.turnNumber,
      phase: payload.phase,
    };
    this.latestView = turnView;
    this.opts.onViewCaptured?.(turnView);

    this.cancelPendingDecision();
    const controller = new AbortController();
    this.abortController = controller;

    const turnRng = this.rng.fork(`turn:${payload.turnNumber}:${payload.phase}`);
    const rawDelay =
      this.minDelayMs >= this.maxDelayMs
        ? this.minDelayMs
        : turnRng.nextInt(this.minDelayMs, this.maxDelayMs);
    const delayMs = Math.max(0, Math.round(rawDelay * this.delayMultiplier));

    const executeDecision = async () => {
      if (this.disposed || controller.signal.aborted) return;
      try {
        const decision = await this.ai.chooseAction(turnView, payload.legalActions, {
          rng: turnRng.fork("decision"),
          deadlineMs: Date.now() + this.decisionBudgetMs,
          signal: controller.signal,
          estimateDamage: (q) => this.opts.adapter.estimateDamage(q),
          catalog: this.opts.catalog,
          memory: this.memory,
        });
        if (this.disposed || controller.signal.aborted) return;

        if (payload.phase === "ActionSelection") {
          this.opts.onSubmitAction(this.side, decision.action);
        } else {
          this.opts.onSubmitForcedSwitch(this.side, decision.action);
        }
      } catch (err) {
        if (this.disposed || controller.signal.aborted) return;
        console.warn(`[BotParticipant:${this.opts.trainer.id}] Unexpected error, submitting legal fallback:`, err);
        const fallbackAct = payload.legalActions[0];
        if (payload.phase === "ActionSelection") {
          this.opts.onSubmitAction(this.side, fallbackAct);
        } else {
          this.opts.onSubmitForcedSwitch(this.side, fallbackAct);
        }
      }
    };

    if (delayMs <= 0) {
      void executeDecision();
    } else {
      this.pendingTimer = this.opts.clock.setTimeout(() => {
        this.pendingTimer = undefined;
        void executeDecision();
      }, delayMs);
    }
  }

  onBattleEnd(_payload: BattleEndPayload): void {
    this.dispose();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPendingDecision();
  }

  private cancelPendingDecision(): void {
    if (this.pendingTimer) {
      this.pendingTimer.cancel();
      this.pendingTimer = undefined;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = undefined;
    }
  }
}
