import type { Action } from "@pokemon/protocol";
import type { AIContext, AIDecision, BattleAI, BattleAIView } from "./types.js";

export interface FallbackAIOptions {
  enforceWallClock?: boolean;
  onFallback?: (reason: string, err?: unknown) => void;
}

function isLegalAction(action: Action | undefined, legalActions: Action[]): action is Action {
  if (!action) return false;
  return legalActions.some((a) => a.type === action.type && a.index === action.index);
}

/**
 * Decorator wrapping a primary AI with compute/time budget guards, exception catching,
 * and legality enforcement so server bots can never stall or emit illegal moves.
 */
export class FallbackAI implements BattleAI {
  readonly id: string;
  readonly name: string;

  constructor(
    private readonly primary: BattleAI,
    private readonly fallback: BattleAI,
    private readonly options: FallbackAIOptions = {}
  ) {
    this.id = primary.id;
    this.name = `Fallback(${primary.name}->${fallback.name})`;
  }

  async chooseAction(
    view: BattleAIView,
    legalActions: Action[],
    ctx: AIContext
  ): Promise<AIDecision> {
    if (legalActions.length === 0) {
      throw new Error("FallbackAI received empty legalActions");
    }

    const enforceWallClock =
      (this.options.enforceWallClock ?? true) && Number.isFinite(ctx.deadlineMs);

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;

    try {
      let decision: AIDecision;
      if (enforceWallClock) {
        const remainingMs = Math.max(1, ctx.deadlineMs - Date.now());
        decision = await Promise.race([
          this.primary.chooseAction(view, legalActions, ctx),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              reject(new Error(`AI decision exceeded deadline (${remainingMs}ms)`));
            }, remainingMs);
          }),
        ]);
      } else {
        if (ctx.signal.aborted) {
          throw new Error("AI decision aborted before start");
        }
        decision = await this.primary.chooseAction(view, legalActions, ctx);
      }

      if (ctx.signal.aborted) {
        throw new Error("AI decision aborted");
      }

      if (!isLegalAction(decision?.action, legalActions)) {
        this.options.onFallback?.("illegal_action", decision?.action);
        return await this.runSafeFallback(view, legalActions, ctx, false);
      }

      return decision;
    } catch (err) {
      this.options.onFallback?.(timedOut ? "timeout" : "error", err);
      return await this.runSafeFallback(view, legalActions, ctx, timedOut);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private async runSafeFallback(
    view: BattleAIView,
    legalActions: Action[],
    ctx: AIContext,
    timedOut: boolean
  ): Promise<AIDecision> {
    try {
      const fb = await this.fallback.chooseAction(view, legalActions, ctx);
      if (isLegalAction(fb?.action, legalActions)) {
        return { ...fb, timedOut, fallbackUsed: true };
      }
    } catch {
      // Ultimate safe floor below
    }
    return {
      action: legalActions[0],
      timedOut,
      fallbackUsed: true,
    };
  }
}
