import crypto from "node:crypto";
import type {
  Action,
  BattleEndReason,
  BattleEventData,
  PlayerSide,
} from "@pokemon/protocol";
import { ErrorCode } from "@pokemon/protocol";
import type {
  BattleSession,
  EngineAdapter,
  EngineBattleState,
  EngineTeamData,
} from "@pokemon/engine-binding";
import type { AIDataCatalog } from "@pokemon/ai";
import type { Clock, TimerHandle } from "../clock/clock.js";
import { BattleSanitizer } from "./fog-of-war.js";
import type { BattleLogStore, BattleRecord, TurnLogEntry } from "../store/battle-log-store.js";
import type { Room } from "../room/room.js";

export interface BattleOrchestratorOptions {
  p1Team?: EngineTeamData;
  p2Team?: EngineTeamData;
  catalog?: AIDataCatalog | null;
  pveInactivityTimeoutMs?: number;
  onInactivityTimeout?: () => void;
}

export interface TurnPromptData {
  turnNumber: number;
  phase: "ActionSelection" | "ForcedSwitchP1" | "ForcedSwitchP2" | "ForcedSwitchBoth" | "GameOver";
  legalActions: Action[];
  serverTime: number;
  deadline?: number;
  remainingMs?: number;
}

export interface TurnResultData {
  turnNumber: number;
  playerSide?: PlayerSide;
  activeIndex: number;
  events: BattleEventData[];
  yourTeam: any[];
  opponentPublic: any;
}

export interface BattleStartData {
  playerSide?: PlayerSide;
  activeIndex: number;
  team: any[];
  opponentPublic: any;
}

export interface BattleEndData {
  winner: "p1" | "p2" | "draw";
  reason: BattleEndReason;
  replayLogId: string;
}

// Unpredictable seed. Never sent to clients while a battle is running.
export function randomSeed(): number {
  return crypto.randomInt(1, 2 ** 31);
}

export interface BattleOrchestratorCallbacks {
  onBattleStart(side: PlayerSide, payload: BattleStartData): void;
  onTurnPrompt(side: PlayerSide, payload: TurnPromptData): void;
  onTurnResult(side: PlayerSide, payload: TurnResultData): void;
  onBattleEnd(payload: BattleEndData): void;
  onPlayerDisconnected?(side: PlayerSide): void;
  onPlayerReconnected?(side: PlayerSide): void;
}

export class BattleOrchestrator {
  readonly battleId: string;
  readonly roomId: string;
  readonly seed: number;

  private session: BattleSession;
  private p1Team: EngineTeamData;
  private p2Team: EngineTeamData;

  private revealedMovesP1 = new Map<string, Set<string>>();
  private revealedMovesP2 = new Map<string, Set<string>>();
  private seenPokemonP1 = new Set<number>();
  private seenPokemonP2 = new Set<number>();

  private pendingActions: { p1?: Action; p2?: Action } = {};
  private pendingSwitches: { p1?: Action; p2?: Action } = {};

  private turnDeadline: number = 0;
  private turnTimerHandle?: TimerHandle;
  private disconnectTimerHandleP1?: TimerHandle;
  private disconnectTimerHandleP2?: TimerHandle;
  private inactivityTimerHandle?: TimerHandle;

  private turnLogs: TurnLogEntry[] = [];
  private isFinished: boolean = false;
  private readonly pveInactivityTimeoutMs: number;

  constructor(
    private readonly room: Room,
    private readonly adapter: EngineAdapter,
    private readonly clock: Clock,
    private readonly logStore: BattleLogStore,
    private readonly callbacks: BattleOrchestratorCallbacks,
    injectedSeed?: number,
    private readonly options?: BattleOrchestratorOptions
  ) {
    this.battleId = crypto.randomUUID();
    this.roomId = room.id;
    this.seed = injectedSeed ?? randomSeed();
    this.pveInactivityTimeoutMs = options?.pveInactivityTimeoutMs ?? 30 * 60 * 1000;

    // Use prebuilt custom PvE teams, or generate balanced ones. Team and battle seeds are
    // independent so a player cannot recover the others by searching from their own team.
    // (An injected seed derives all three, for reproducible tests.)
    this.p1Team =
      options?.p1Team ??
      this.adapter.generateTeam(injectedSeed ?? randomSeed(), this.room.config.teamSize);
    this.p2Team =
      options?.p2Team ??
      this.adapter.generateTeam(
        injectedSeed !== undefined ? injectedSeed + 1 : randomSeed(),
        this.room.config.teamSize
      );

    // Create pure engine session with disabled engine timer (enforced by adapter)
    this.session = this.adapter.createBattle(this.seed, this.p1Team, this.p2Team);
  }

  start(): void {
    this.recordSeenPokemon(this.session.getState());
    // Send initial battle:start with sanitized views to both players
    this.sendBattleStart("p1");
    this.sendBattleStart("p2");

    this.resetInactivityTimer();
    this.startTurn();
  }

  private recordSeenPokemon(state: EngineBattleState, events?: BattleEventData[]): void {
    if (state.p1Team.activeIndex >= 0) {
      this.seenPokemonP1.add(state.p1Team.activeIndex);
    }
    if (state.p2Team.activeIndex >= 0) {
      this.seenPokemonP2.add(state.p2Team.activeIndex);
    }
    if (events) {
      for (const event of events) {
        if ((event.type === "SwitchedIn" || event.type === "Fainted") && event.pokemon) {
          const team = event.side === "p1" ? state.p1Team : state.p2Team;
          const seenSet = event.side === "p1" ? this.seenPokemonP1 : this.seenPokemonP2;
          const idx = team.pokemon.findIndex(
            (p) => p.name.toLowerCase() === event.pokemon!.toLowerCase()
          );
          if (idx !== -1) {
            seenSet.add(idx);
          }
        }
      }
    }
  }

  get currentState(): EngineBattleState {
    return this.session.getState();
  }

  isBattleFinished(): boolean {
    return this.isFinished;
  }

  getTurnDeadline(): number {
    return this.turnDeadline;
  }

  submitAction(side: PlayerSide, action: Action): void {
    if (this.isFinished) {
      throw new Error(ErrorCode.BATTLE_NOT_FOUND);
    }

    if (!action || typeof action !== "object") {
      throw new Error(ErrorCode.ACTION_ILLEGAL);
    }

    const state = this.session.getState();

    // Check if in forced switch phase
    if (state.phase.startsWith("ForcedSwitch")) {
      this.submitForcedSwitch(side, action);
      return;
    }

    if (state.phase !== "ActionSelection") {
      throw new Error(ErrorCode.ACTION_OUT_OF_TURN);
    }

    if (this.pendingActions[side]) {
      throw new Error(ErrorCode.ACTION_OUT_OF_TURN);
    }

    // Validate legality with engine
    const legalActions = this.session.getLegalActions(side);
    const isLegal = legalActions.some(
      (a) => a.type === action.type && a.index === action.index
    );

    if (!isLegal) {
      throw new Error(ErrorCode.ACTION_ILLEGAL);
    }

    this.pendingActions[side] = action;
    if (!this.room.getPlayer(side)?.isBot) {
      this.resetInactivityTimer();
      // In PvE, move timer applies strictly to the human: pause countdown once human acts
      if (this.room.kind === "pve") {
        this.clearTurnTimer();
      }
    }

    // Resolve immediately when both actions have arrived
    if (this.pendingActions.p1 && this.pendingActions.p2) {
      this.clearTurnTimer();
      this.resolveTurn();
    }
  }

  cancelAction(side: PlayerSide): boolean {
    if (this.isFinished) return false;
    const state = this.session.getState();
    if (state.phase !== "ActionSelection") return false;
    if (this.pendingActions[side]) {
      delete this.pendingActions[side];
      if (!this.room.getPlayer(side)?.isBot) {
        this.resetInactivityTimer();
        this.resumeTurnTimer();
      }
      return true;
    }
    return false;
  }

  submitForcedSwitch(side: PlayerSide, action: Action): void {
    if (!action || typeof action !== "object" || action.type !== "switch") {
      throw new Error(ErrorCode.ACTION_ILLEGAL);
    }

    const state = this.session.getState();
    const needsP1 = state.phase === "ForcedSwitchP1" || state.phase === "ForcedSwitchBoth";
    const needsP2 = state.phase === "ForcedSwitchP2" || state.phase === "ForcedSwitchBoth";

    if (side === "p1" && !needsP1) throw new Error(ErrorCode.ACTION_OUT_OF_TURN);
    if (side === "p2" && !needsP2) throw new Error(ErrorCode.ACTION_OUT_OF_TURN);

    const legalSwitches = this.session.getLegalSwitches(side);
    const isLegal = legalSwitches.some(
      (s) => s.type === action.type && s.index === action.index
    );

    if (!isLegal) {
      throw new Error(ErrorCode.ACTION_ILLEGAL);
    }

    this.pendingSwitches[side] = action;
    if (!this.room.getPlayer(side)?.isBot) {
      this.resetInactivityTimer();
      if (this.room.kind === "pve") {
        this.clearTurnTimer();
      }
    }

    const readyP1 = !needsP1 || Boolean(this.pendingSwitches.p1);
    const readyP2 = !needsP2 || Boolean(this.pendingSwitches.p2);

    if (readyP1 && readyP2) {
      this.clearTurnTimer();
      this.resolveForcedSwitches();
    }
  }

  handleDisconnect(side: PlayerSide): void {
    if (this.isFinished) return;

    const player = this.room.getPlayer(side);
    if (player) {
      player.isConnected = false;
    }

    this.callbacks.onPlayerDisconnected?.(side);

    // Turn timer keeps running during disconnect!
    // Disconnect grace period: min(30s, remaining turn time if timer enabled)
    const now = this.clock.now();
    let graceMs = 30000;
    if (this.room.config.timerEnabled && this.turnDeadline > now) {
      graceMs = Math.min(30000, this.turnDeadline - now);
    }

    const timer = this.clock.setTimeout(() => {
      this.forfeitBattle(side, "disconnect");
    }, graceMs);

    if (side === "p1") {
      this.disconnectTimerHandleP1?.cancel();
      this.disconnectTimerHandleP1 = timer;
    } else {
      this.disconnectTimerHandleP2?.cancel();
      this.disconnectTimerHandleP2 = timer;
    }
  }

  handleReconnect(side: PlayerSide): void {
    if (this.isFinished) return;

    if (side === "p1") {
      this.disconnectTimerHandleP1?.cancel();
      this.disconnectTimerHandleP1 = undefined;
    } else {
      this.disconnectTimerHandleP2?.cancel();
      this.disconnectTimerHandleP2 = undefined;
    }

    const player = this.room.getPlayer(side);
    if (player) {
      player.isConnected = true;
    }

    this.callbacks.onPlayerReconnected?.(side);
    if (!player?.isBot) {
      this.resetInactivityTimer();
    }

    // Send authoritative current battle state to the reconnecting player
    this.sendBattleStart(side);

    // Re-send current turn prompt with remaining time and full state
    this.sendTurnPrompt(side);
  }

  forfeitBattle(forfeitingSide: PlayerSide, reason: BattleEndReason): void {
    if (this.isFinished) return;

    this.clearAllTimers();
    this.isFinished = true;
    this.room.finishBattle();

    const winner: "p1" | "p2" = forfeitingSide === "p1" ? "p2" : "p1";

    const record: BattleRecord = {
      id: this.battleId,
      roomId: this.roomId,
      seed: this.seed,
      p1Team: this.p1Team,
      p2Team: this.p2Team,
      turns: this.turnLogs,
      winner,
      endReason: reason,
      createdAt: this.room.createdAt,
      endedAt: this.clock.now(),
    };
    this.logStore.save(record);

    this.callbacks.onBattleEnd({
      winner,
      reason,
      replayLogId: this.battleId,
    });
  }

  private sendBattleStart(side: PlayerSide): void {
    const state = this.session.getState();
    this.recordSeenPokemon(state);
    const ownTeamData = side === "p1" ? state.p1Team : state.p2Team;
    const oppTeamData = side === "p1" ? state.p2Team : state.p1Team;
    const oppRevealedMoves = side === "p1" ? this.revealedMovesP2 : this.revealedMovesP1;
    const oppSeenIndices = side === "p1" ? this.seenPokemonP2 : this.seenPokemonP1;

    const catalog = this.options?.catalog ?? undefined;
    const yourTeam = ownTeamData.pokemon.map((p) => BattleSanitizer.toPlayerPokemon(p, catalog));
    const opponentPublic = BattleSanitizer.getOpponentPublicState(
      oppTeamData,
      oppRevealedMoves,
      oppSeenIndices,
      catalog
    );

    this.callbacks.onBattleStart(side, {
      playerSide: side,
      activeIndex: ownTeamData.activeIndex ?? 0,
      team: yourTeam,
      opponentPublic,
    });
  }

  private startTurn(): void {
    if (this.isFinished) return;

    const state = this.session.getState();
    if (state.phase === "GameOver" || this.session.isGameOver()) {
      const winner = this.session.getWinner() ?? "draw";
      this.finishGame(winner, "knockout");
      return;
    }

    this.pendingActions = {};
    this.pendingSwitches = {};

    const now = this.clock.now();
    const humanNeedsInput =
      this.room.kind !== "pve" ||
      state.phase === "ActionSelection" ||
      state.phase === "ForcedSwitchBoth" ||
      (state.phase === "ForcedSwitchP1" && !this.room.p1?.isBot) ||
      (state.phase === "ForcedSwitchP2" && !this.room.p2?.isBot);

    if (this.room.config.timerEnabled && humanNeedsInput) {
      const durationMs = this.room.config.turnDurationSeconds * 1000;
      this.turnDeadline = now + durationMs;
      this.turnTimerHandle = this.clock.setTimeout(() => {
        this.onTurnTimeout();
      }, durationMs);
    } else {
      this.turnDeadline = 0;
    }

    this.sendTurnPrompt("p1");
    this.sendTurnPrompt("p2");
  }

  private sendTurnPrompt(side: PlayerSide): void {
    const state = this.session.getState();

    let legalActions: Action[] = [];
    if (state.phase === "ActionSelection") {
      legalActions = this.session.getLegalActions(side);
    } else if (
      (side === "p1" && (state.phase === "ForcedSwitchP1" || state.phase === "ForcedSwitchBoth")) ||
      (side === "p2" && (state.phase === "ForcedSwitchP2" || state.phase === "ForcedSwitchBoth"))
    ) {
      legalActions = this.session.getLegalSwitches(side);
    }

    const now = this.clock.now();
    const remainingMs = this.turnDeadline > 0 ? Math.max(0, this.turnDeadline - now) : undefined;

    const payload: TurnPromptData = {
      turnNumber: state.turnNumber,
      phase: state.phase,
      legalActions,
      serverTime: now,
      deadline: this.turnDeadline > 0 ? this.turnDeadline : undefined,
      remainingMs,
    };

    this.callbacks.onTurnPrompt(side, payload);
  }

  private resolveTurn(): void {
    const action1 = this.pendingActions.p1!;
    const action2 = this.pendingActions.p2!;

    const result = this.session.step(action1, action2);

    // Update revealed moves for opponent public fog-of-war per pokemon
    for (const event of result.events) {
      if (event.type === "MoveUsed" && event.move) {
        const moveMap = event.side === "p1" ? this.revealedMovesP1 : this.revealedMovesP2;
        const pokeName = event.pokemon || "unknown";
        if (!moveMap.has(pokeName)) {
          moveMap.set(pokeName, new Set());
        }
        moveMap.get(pokeName)!.add(event.move);
      }
    }

    // Record turn in log store
    this.turnLogs.push({
      turnNumber: result.nextState.turnNumber - 1,
      actions: { p1: action1, p2: action2 },
      events: result.events,
    });

    this.emitTurnResult(result.nextState, result.events);

    if (this.session.isGameOver() || result.nextState.phase === "GameOver") {
      const winner = this.session.getWinner() ?? "draw";
      this.finishGame(winner, "knockout");
    } else {
      this.startTurn();
    }
  }

  private resolveForcedSwitches(): void {
    const s1 = this.pendingSwitches.p1 ?? null;
    const s2 = this.pendingSwitches.p2 ?? null;

    const result = this.session.resolveForcedSwitches(s1, s2);

    this.turnLogs.push({
      turnNumber: result.nextState.turnNumber,
      actions: {
        p1: s1 ? { type: s1.type, index: s1.index } : undefined,
        p2: s2 ? { type: s2.type, index: s2.index } : undefined,
      },
      events: result.events,
    });

    this.emitTurnResult(result.nextState, result.events);

    if (this.session.isGameOver() || result.nextState.phase === "GameOver") {
      const winner = this.session.getWinner() ?? "draw";
      this.finishGame(winner, "knockout");
    } else {
      this.startTurn();
    }
  }

  private emitTurnResult(state: EngineBattleState, events: BattleEventData[]): void {
    this.recordSeenPokemon(state, events);
    const catalog = this.options?.catalog ?? undefined;
    // Send sanitized turn:result to each player
    for (const side of ["p1", "p2"] as PlayerSide[]) {
      const ownTeamData = side === "p1" ? state.p1Team : state.p2Team;
      const oppTeamData = side === "p1" ? state.p2Team : state.p1Team;
      const oppRevealedMoves = side === "p1" ? this.revealedMovesP2 : this.revealedMovesP1;
      const oppSeenIndices = side === "p1" ? this.seenPokemonP2 : this.seenPokemonP1;

      const yourTeam = ownTeamData.pokemon.map((p) => BattleSanitizer.toPlayerPokemon(p, catalog));
      const opponentPublic = BattleSanitizer.getOpponentPublicState(
        oppTeamData,
        oppRevealedMoves,
        oppSeenIndices,
        catalog
      );

      this.callbacks.onTurnResult(side, {
        turnNumber: state.turnNumber,
        playerSide: side,
        activeIndex: ownTeamData.activeIndex ?? 0,
        events: BattleSanitizer.toEventsForSide(events, side, state),
        yourTeam,
        opponentPublic,
      });
    }
  }

  private onTurnTimeout(): void {
    if (this.isFinished) return;

    const state = this.session.getState();
    let timedOutSide: PlayerSide | null = null;

    if (state.phase === "ActionSelection") {
      const p1TimedOut = !this.pendingActions.p1 && !this.room.p1?.isBot;
      const p2TimedOut = !this.pendingActions.p2 && !this.room.p2?.isBot;
      if (p1TimedOut) {
        timedOutSide = "p1";
      } else if (p2TimedOut) {
        timedOutSide = "p2";
      }
    } else if (state.phase.startsWith("ForcedSwitch")) {
      const needsP1 = state.phase === "ForcedSwitchP1" || state.phase === "ForcedSwitchBoth";
      const needsP2 = state.phase === "ForcedSwitchP2" || state.phase === "ForcedSwitchBoth";

      if (needsP1 && !this.pendingSwitches.p1 && !this.room.p1?.isBot) {
        timedOutSide = "p1";
      } else if (needsP2 && !this.pendingSwitches.p2 && !this.room.p2?.isBot) {
        timedOutSide = "p2";
      }
    }

    if (timedOutSide) {
      this.forfeitBattle(timedOutSide, "timeout");
    }
  }

  private finishGame(winner: "p1" | "p2" | "draw", reason: BattleEndReason): void {
    if (this.isFinished) return;

    this.clearAllTimers();
    this.isFinished = true;
    this.room.finishBattle();

    const record: BattleRecord = {
      id: this.battleId,
      roomId: this.roomId,
      seed: this.seed,
      p1Team: this.p1Team,
      p2Team: this.p2Team,
      turns: this.turnLogs,
      winner: winner === "draw" ? null : winner,
      endReason: reason,
      createdAt: this.room.createdAt,
      endedAt: this.clock.now(),
    };
    this.logStore.save(record);

    this.callbacks.onBattleEnd({
      winner,
      reason,
      replayLogId: this.battleId,
    });
  }

  private clearTurnTimer(): void {
    if (this.turnTimerHandle) {
      this.turnTimerHandle.cancel();
      this.turnTimerHandle = undefined;
    }
  }

  // Restarts a move timer that was paused by a PvE submission, keeping the original deadline.
  private resumeTurnTimer(): void {
    if (this.turnTimerHandle || this.turnDeadline <= 0) return;
    this.turnTimerHandle = this.clock.setTimeout(() => {
      this.onTurnTimeout();
    }, Math.max(0, this.turnDeadline - this.clock.now()));
  }

  private resetInactivityTimer(): void {
    if (this.room.kind !== "pve" || this.isFinished || this.pveInactivityTimeoutMs <= 0) {
      return;
    }
    if (this.inactivityTimerHandle) {
      this.inactivityTimerHandle.cancel();
    }
    this.inactivityTimerHandle = this.clock.setTimeout(() => {
      this.inactivityTimerHandle = undefined;
      if (this.isFinished) return;
      const humanSide: PlayerSide = this.room.p2?.isBot ? "p1" : "p2";
      this.forfeitBattle(humanSide, "timeout");
      this.options?.onInactivityTimeout?.();
    }, this.pveInactivityTimeoutMs);
  }

  private clearAllTimers(): void {
    this.clearTurnTimer();
    this.disconnectTimerHandleP1?.cancel();
    this.disconnectTimerHandleP1 = undefined;
    this.disconnectTimerHandleP2?.cancel();
    this.disconnectTimerHandleP2 = undefined;
    this.inactivityTimerHandle?.cancel();
    this.inactivityTimerHandle = undefined;
  }
}
