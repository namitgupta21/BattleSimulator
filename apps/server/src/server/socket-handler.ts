import crypto from "node:crypto";
import type { Server, Socket } from "socket.io";
import {
  BattleActionSchema,
  BattleForfeitSchema,
  BattleSwitchSchema,
  ClientEvents,
  ErrorCode,
  PlayerReadySchema,
  RoomCreateSchema,
  RoomJoinSchema,
  RoomReconnectSchema,
  ServerEvents,
  SpPrepareSchema,
  SpRerollSchema,
  SpRosterGetSchema,
  SpStartSchema,
  type TrainerSummary,
} from "@pokemon/protocol";
import type { EngineAdapter, EngineTeamData } from "@pokemon/engine-binding";
import {
  AIDataCatalog,
  generateSinglePlayerTeam,
  loadAndValidateTrainerRoster,
  toPublicTrainerSummary,
  type BattleAIView,
  type TrainerDefinition,
} from "@pokemon/ai";
import type { Clock, TimerHandle } from "../clock/clock.js";
import type { RoomStore } from "../store/room-store.js";
import type { BattleLogStore } from "../store/battle-log-store.js";
import { Room } from "../room/room.js";
import { SocketParticipant, type BattleParticipantPort } from "../room/participant.js";
import { BattleOrchestrator, randomSeed } from "../battle/orchestrator.js";
import { BattleSanitizer } from "../battle/fog-of-war.js";
import { BotParticipant } from "../ai/bot-participant.js";

export interface SocketHandlerOptions {
  trainerRosterPath?: string;
  maxConcurrentPveBattles?: number;
  botDelayMultiplier?: number;
  botThinkingMinMs?: number;
  botThinkingMaxMs?: number;
  botDecisionBudgetMs?: number;
  pveInactivityTimeoutMs?: number;
  spPreviewTtlMs?: number;
  onBotViewCaptured?: (roomId: string, view: BattleAIView) => void;
}

interface PreparedPreview {
  socketId: string;
  opponentId: string;
  trainer: TrainerDefinition;
  timerEnabled: boolean;
  playerName: string;
  seed: number;
  p1Team: EngineTeamData;
  rerollsRemaining: number;
  expiresHandle: TimerHandle;
}

function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let result = "";
  for (let i = 0; i < 6; i++) {
    result += chars[Math.floor(Math.random() * chars.length)];
  }
  return result;
}

export function getClientIp(socket: Socket): string {
  const forwarded = socket.handshake.headers["x-forwarded-for"];
  if (typeof forwarded === "string") {
    return forwarded.split(",")[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0].split(",")[0].trim();
  }
  return socket.handshake.address;
}

export class SocketHandler {
  private orchestrators = new Map<string, BattleOrchestrator>();
  private participants = new Map<
    string,
    { p1: BattleParticipantPort; p2: BattleParticipantPort }
  >();
  private activePveRooms = new Set<string>();
  private spPreviews = new Map<string, PreparedPreview>();
  private spRateWindow = new Map<string, number[]>();
  private isShuttingDown = false;

  readonly catalog: AIDataCatalog;
  private readonly trainersById = new Map<string, TrainerDefinition>();
  private readonly trainerSummaries: TrainerSummary[] = [];
  private readonly maxConcurrentPveBattles: number;
  private readonly botDelayMultiplier: number;
  private readonly botThinkingMinMs: number;
  private readonly botThinkingMaxMs: number;
  private readonly botDecisionBudgetMs: number;
  private readonly pveInactivityTimeoutMs: number;
  private readonly spPreviewTtlMs: number;

  constructor(
    private readonly io: Server,
    private readonly roomStore: RoomStore,
    private readonly logStore: BattleLogStore,
    private readonly adapter: EngineAdapter,
    private readonly clock: Clock,
    private readonly options: SocketHandlerOptions = {}
  ) {
    this.catalog = new AIDataCatalog(adapter.getDataCatalog());
    BattleSanitizer.setDefaultCatalog(this.catalog);

    // Fail loudly on startup if any trainer entry or team fails C++ buildTeam validation
    const rosterPath = options.trainerRosterPath ?? process.env.TRAINER_ROSTER_PATH;
    const roster = loadAndValidateTrainerRoster(adapter, rosterPath);
    for (const trainer of roster.trainers) {
      this.trainersById.set(trainer.id, trainer);
      this.trainerSummaries.push(toPublicTrainerSummary(trainer));
    }
    console.log(
      `[Server] Validated ${roster.trainers.length} single-player trainers (version=${roster.version})`
    );

    const envDelayMult = Number(process.env.BOT_DELAY_MULTIPLIER ?? 1);
    this.maxConcurrentPveBattles =
      options.maxConcurrentPveBattles ??
      Number(process.env.MAX_CONCURRENT_PVE_BATTLES ?? 20);
    this.botDelayMultiplier =
      options.botDelayMultiplier ??
      (Number.isFinite(envDelayMult) && envDelayMult >= 0 ? envDelayMult : 1);
    this.botThinkingMinMs = options.botThinkingMinMs ?? 600;
    this.botThinkingMaxMs = options.botThinkingMaxMs ?? 1500;
    this.botDecisionBudgetMs = options.botDecisionBudgetMs ?? 50;
    this.pveInactivityTimeoutMs =
      options.pveInactivityTimeoutMs ??
      Number(process.env.PVE_INACTIVITY_TIMEOUT_MS ?? 30 * 60 * 1000);
    this.spPreviewTtlMs = options.spPreviewTtlMs ?? 10 * 60 * 1000;
  }

  getTrainerSummaries(): TrainerSummary[] {
    return this.trainerSummaries;
  }

  getActivePveBattleCount(): number {
    return this.activePveRooms.size;
  }

  hasPreparedPreview(socketId: string): boolean {
    return this.spPreviews.has(socketId);
  }

  setShuttingDown(val: boolean): void {
    this.isShuttingDown = val;
  }

  isShutdown(): boolean {
    return this.isShuttingDown;
  }

  getOrchestrator(roomId: string): BattleOrchestrator | undefined {
    return this.orchestrators.get(roomId.toUpperCase());
  }

  setOrchestrator(roomId: string, orch: BattleOrchestrator): void {
    this.orchestrators.set(roomId.toUpperCase(), orch);
  }

  private allocateRoomCode(): string {
    let roomCode = generateRoomCode();
    let existing = this.roomStore.get(roomCode);
    while (existing && existing.state !== "Finished" && existing.state !== "Abandoned") {
      roomCode = generateRoomCode();
      existing = this.roomStore.get(roomCode);
    }
    if (existing) {
      this.cleanupRoom(roomCode);
    }
    return roomCode;
  }

  private clearPreview(socketId: string): void {
    const existing = this.spPreviews.get(socketId);
    if (existing) {
      existing.expiresHandle.cancel();
      this.spPreviews.delete(socketId);
    }
  }

  private schedulePreviewExpiration(preview: PreparedPreview): void {
    preview.expiresHandle.cancel();
    preview.expiresHandle = this.clock.setTimeout(() => {
      if (this.spPreviews.get(preview.socketId) === preview) {
        this.spPreviews.delete(preview.socketId);
      }
    }, this.spPreviewTtlMs);
  }

  private checkSpRateLimit(socket: Socket): boolean {
    const now = this.clock.now();
    const recent = (this.spRateWindow.get(socket.id) ?? []).filter((ts) => now - ts < 10_000);
    if (recent.length >= 25) {
      socket.emit(ServerEvents.ERROR, {
        code: ErrorCode.RATE_LIMITED,
        message: "Too many single-player requests. Please wait a moment.",
      });
      return false;
    }
    recent.push(now);
    this.spRateWindow.set(socket.id, recent);
    return true;
  }

  private cleanupRoom(roomId: string): void {
    const code = roomId.toUpperCase();
    const pair = this.participants.get(code);
    if (pair) {
      pair.p1.dispose();
      pair.p2.dispose();
      this.participants.delete(code);
    }
    this.activePveRooms.delete(code);
    this.orchestrators.delete(code);
    this.roomStore.delete(code);
  }

  registerSocket(socket: Socket): void {
    socket.on(ClientEvents.SP_ROSTER_GET, (rawPayload: unknown) => {
      const parsed = SpRosterGetSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: "Invalid roster request",
        });
        return;
      }
      socket.emit(ServerEvents.SP_ROSTER, { trainers: this.trainerSummaries });
    });

    socket.on(ClientEvents.SP_PREPARE, (rawPayload: unknown) => {
      if (this.isShuttingDown) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_NOT_JOINABLE,
          message: "Server is restarting for maintenance. Cannot prepare battles.",
        });
        return;
      }
      if (!this.checkSpRateLimit(socket)) return;

      const parsed = SpPrepareSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: parsed.error.issues[0]?.message ?? "Invalid single-player prepare payload",
        });
        return;
      }

      if (this.roomStore.findBySocketId(socket.id)) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ALREADY_IN_ROOM,
          message: "Finish or leave your current room before starting another battle",
        });
        return;
      }

      if (this.activePveRooms.size >= this.maxConcurrentPveBattles) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.RATE_LIMITED,
          message: "Single-player arena is at capacity. Please try again shortly.",
        });
        return;
      }

      const trainer = this.trainersById.get(parsed.data.opponentId);
      if (!trainer) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: `Unknown opponent trainer '${parsed.data.opponentId}'`,
        });
        return;
      }

      this.clearPreview(socket.id);

      const seed = crypto.randomInt(1, 1_000_000_000);
      const p1Team = generateSinglePlayerTeam(
        this.adapter,
        this.catalog,
        seed,
        trainer.tier,
        trainer.teamSize,
        50
      );
      const noopHandle: TimerHandle = { cancel: () => {} };
      const preview: PreparedPreview = {
        socketId: socket.id,
        opponentId: trainer.id,
        trainer,
        timerEnabled: parsed.data.timerEnabled,
        playerName: parsed.data.playerName || "Trainer",
        seed,
        p1Team,
        rerollsRemaining: 2,
        expiresHandle: noopHandle,
      };
      this.spPreviews.set(socket.id, preview);
      this.schedulePreviewExpiration(preview);

      socket.emit(ServerEvents.SP_PREVIEW, {
        opponentId: trainer.id,
        trainer: toPublicTrainerSummary(trainer),
        timerEnabled: preview.timerEnabled,
        team: p1Team.pokemon.map((p) => BattleSanitizer.toPlayerPokemon(p, this.catalog)),
        rerollsRemaining: preview.rerollsRemaining,
      });
    });

    socket.on(ClientEvents.SP_REROLL, (rawPayload: unknown) => {
      if (this.isShuttingDown) return;
      if (!this.checkSpRateLimit(socket)) return;

      const parsed = SpRerollSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: "Invalid reroll request",
        });
        return;
      }

      const preview = this.spPreviews.get(socket.id);
      if (!preview) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: "No prepared single-player team found; prepare before rerolling",
        });
        return;
      }

      if (preview.rerollsRemaining <= 0) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.RATE_LIMITED,
          message: "No rerolls remaining for this battle",
        });
        return;
      }

      preview.rerollsRemaining -= 1;
      preview.seed = crypto.randomInt(1, 1_000_000_000);
      preview.p1Team = generateSinglePlayerTeam(
        this.adapter,
        this.catalog,
        preview.seed,
        preview.trainer.tier,
        preview.trainer.teamSize,
        50
      );
      this.schedulePreviewExpiration(preview);

      socket.emit(ServerEvents.SP_PREVIEW, {
        opponentId: preview.opponentId,
        trainer: toPublicTrainerSummary(preview.trainer),
        timerEnabled: preview.timerEnabled,
        team: preview.p1Team.pokemon.map((p) => BattleSanitizer.toPlayerPokemon(p, this.catalog)),
        rerollsRemaining: preview.rerollsRemaining,
      });
    });

    socket.on(ClientEvents.SP_START, (rawPayload: unknown) => {
      if (this.isShuttingDown) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_NOT_JOINABLE,
          message: "Server is restarting for maintenance. Cannot start battles.",
        });
        return;
      }
      if (!this.checkSpRateLimit(socket)) return;

      const parsed = SpStartSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: parsed.error.issues[0]?.message ?? "Invalid single-player start payload",
        });
        return;
      }

      if (this.roomStore.findBySocketId(socket.id)) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ALREADY_IN_ROOM,
          message: "Already in an active room",
        });
        return;
      }

      const preview = this.spPreviews.get(socket.id);
      if (!preview || preview.opponentId !== parsed.data.opponentId) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: "Prepared preview missing or expired; call sp:prepare first",
        });
        return;
      }

      if (this.activePveRooms.size >= this.maxConcurrentPveBattles) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.RATE_LIMITED,
          message: "Single-player arena is at capacity. Please try again shortly.",
        });
        return;
      }

      this.clearPreview(socket.id);

      const trainer = preview.trainer;
      const summary = toPublicTrainerSummary(trainer);
      const p2Team = this.adapter.buildTeam(trainer.team);
      const roomCode = this.allocateRoomCode();
      const room = new Room(
        roomCode,
        {
          teamSize: trainer.teamSize,
          timerEnabled: parsed.data.timerEnabled,
          mode: "pve",
          opponentTrainerId: trainer.id,
        },
        summary
      );

      const p1 = room.addPlayer(preview.playerName, socket.id);
      room.addBot(trainer.name, "p2");
      room.setPlayerReady("p1", true);
      room.startBattle();
      this.roomStore.save(room);

      socket.join(room.id);

      socket.emit(ServerEvents.ROOM_JOINED, {
        roomCode: room.id,
        playerSide: p1.side,
        sessionToken: p1.sessionToken,
        config: room.config,
        mode: "pve",
        trainer: summary,
      });

      this.broadcastRoomState(room);
      // Not preview.seed: the player's own team is derived from it.
      this.startPveBattleForRoom(room, randomSeed(), preview.p1Team, p2Team, trainer);
    });

    socket.on(ClientEvents.ROOM_CREATE, (rawPayload: unknown) => {
      if (this.isShuttingDown) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_NOT_JOINABLE,
          message: "Server is restarting for maintenance. Cannot create new rooms.",
        });
        return;
      }
      const parsed = RoomCreateSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: parsed.error.issues[0]?.message ?? "Invalid create room payload",
        });
        return;
      }

      const { playerName, teamSize, timerEnabled } = parsed.data;
      const roomCode = this.allocateRoomCode();

      const room = new Room(roomCode, { teamSize, timerEnabled });
      const p1 = room.addPlayer(playerName, socket.id);
      this.roomStore.save(room);

      socket.join(room.id);

      socket.emit(ServerEvents.ROOM_JOINED, {
        roomCode: room.id,
        playerSide: p1.side,
        sessionToken: p1.sessionToken,
        config: room.config,
      });

      this.broadcastRoomState(room);
    });

    socket.on(ClientEvents.ROOM_JOIN, (rawPayload: unknown) => {
      const parsed = RoomJoinSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: parsed.error.issues[0]?.message ?? "Invalid join room payload",
        });
        return;
      }

      const { roomCode, playerName } = parsed.data;
      const room = this.roomStore.get(roomCode);
      if (!room) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_NOT_FOUND,
          message: `Room ${roomCode} not found`,
        });
        return;
      }

      if (room.isFull() || room.kind === "pve") {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_FULL,
          message: `Room ${roomCode} is already full`,
        });
        return;
      }

      if (room.state !== "WaitingForPlayers") {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_NOT_JOINABLE,
          message: `Room ${roomCode} is not joinable`,
        });
        return;
      }

      try {
        const p2 = room.addPlayer(playerName, socket.id);
        this.roomStore.save(room);
        socket.join(room.id);

        socket.emit(ServerEvents.ROOM_JOINED, {
          roomCode: room.id,
          playerSide: p2.side,
          sessionToken: p2.sessionToken,
          config: room.config,
        });

        this.broadcastRoomState(room);
      } catch (err: any) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_FULL,
          message: err.message,
        });
      }
    });

    socket.on(ClientEvents.ROOM_RECONNECT, (rawPayload: unknown) => {
      const parsed = RoomReconnectSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: parsed.error.issues[0]?.message ?? "Invalid reconnect payload",
        });
        return;
      }

      const { roomCode, sessionToken } = parsed.data;
      const room = this.roomStore.get(roomCode);
      if (!room) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_NOT_FOUND,
          message: `Room ${roomCode} not found`,
        });
        return;
      }

      const player = room.getPlayerByToken(sessionToken);
      if (!player || player.isBot) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.UNAUTHORIZED,
          message: "Invalid session token",
        });
        return;
      }

      player.socketId = socket.id;
      player.isConnected = true;
      socket.join(room.id);

      socket.emit(ServerEvents.ROOM_JOINED, {
        roomCode: room.id,
        playerSide: player.side,
        sessionToken: player.sessionToken,
        config: room.config,
        ...(room.kind === "pve"
          ? { mode: "pve" as const, trainer: room.trainerSummary }
          : {}),
      });

      this.broadcastRoomState(room);

      const orchestrator = this.orchestrators.get(room.id);
      if (orchestrator && !orchestrator.isBattleFinished()) {
        orchestrator.handleReconnect(player.side);
      }
    });

    socket.on(ClientEvents.PLAYER_READY, (rawPayload: unknown) => {
      const parsed = PlayerReadySchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: "Invalid ready payload",
        });
        return;
      }

      const room = this.roomStore.findBySocketId(socket.id);
      if (!room) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_NOT_FOUND,
          message: "Not in a room",
        });
        return;
      }

      const player = room.getPlayerBySocketId(socket.id);
      if (!player) return;

      room.setPlayerReady(player.side, parsed.data.ready);
      this.roomStore.save(room);
      this.broadcastRoomState(room);

      if (room.state === "Ready") {
        room.startBattle();
        this.roomStore.save(room);
        this.broadcastRoomState(room);

        this.startBattleForRoom(room);
      }
    });

    socket.on(ClientEvents.ROOM_LEAVE, () => {
      this.clearPreview(socket.id);
      const room = this.roomStore.findBySocketId(socket.id);
      if (!room) return;
      const leavingPlayer = room.getPlayerBySocketId(socket.id);
      socket.leave(room.id);
      room.removePlayer(socket.id);

      const orchestrator = this.orchestrators.get(room.id);
      // Leaving mid-battle forfeits, in PvP as well as PvE.
      if (leavingPlayer && orchestrator && !orchestrator.isBattleFinished()) {
        orchestrator.forfeitBattle(leavingPlayer.side, "forfeit");
      }

      const noHumansLeft =
        (!room.p1 || room.p1.isBot) && (!room.p2 || room.p2.isBot);
      if (noHumansLeft) {
        this.cleanupRoom(room.id);
      } else {
        this.roomStore.save(room);
        this.broadcastRoomState(room);
      }
    });

    socket.on(ClientEvents.BATTLE_ACTION, (rawPayload: unknown) => {
      const parsed = BattleActionSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: parsed.error.issues[0]?.message ?? "Invalid battle action",
        });
        return;
      }

      const room = this.roomStore.findBySocketId(socket.id);
      if (!room) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.ROOM_NOT_FOUND,
          message: "Not in a room",
        });
        return;
      }

      const player = room.getPlayerBySocketId(socket.id);
      if (!player) return;

      const orchestrator = this.orchestrators.get(room.id);
      if (!orchestrator || orchestrator.isBattleFinished()) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BATTLE_NOT_FOUND,
          message: "Battle is not in progress",
        });
        return;
      }

      try {
        orchestrator.submitAction(player.side, parsed.data.action);
      } catch (err: any) {
        socket.emit(ServerEvents.ERROR, {
          code: err.message.startsWith("ERR_") ? err.message : ErrorCode.ACTION_ILLEGAL,
          message: err.message,
        });
      }
    });

    socket.on(ClientEvents.BATTLE_SWITCH, (rawPayload: unknown) => {
      const parsed = BattleSwitchSchema.safeParse(rawPayload);
      if (!parsed.success) {
        socket.emit(ServerEvents.ERROR, {
          code: ErrorCode.BAD_REQUEST,
          message: "Invalid battle switch payload",
        });
        return;
      }

      const room = this.roomStore.findBySocketId(socket.id);
      if (!room) return;
      const player = room.getPlayerBySocketId(socket.id);
      if (!player) return;

      const orchestrator = this.orchestrators.get(room.id);
      if (!orchestrator || orchestrator.isBattleFinished()) return;

      try {
        orchestrator.submitForcedSwitch(player.side, {
          type: "switch",
          index: parsed.data.index,
        });
      } catch (err: any) {
        socket.emit(ServerEvents.ERROR, {
          code: err.message.startsWith("ERR_") ? err.message : ErrorCode.ACTION_ILLEGAL,
          message: err.message,
        });
      }
    });

    socket.on(ClientEvents.BATTLE_CANCEL_ACTION, () => {
      const room = this.roomStore.findBySocketId(socket.id);
      if (!room) return;
      const player = room.getPlayerBySocketId(socket.id);
      if (!player) return;

      const orchestrator = this.orchestrators.get(room.id);
      if (orchestrator && !orchestrator.isBattleFinished()) {
        orchestrator.cancelAction(player.side);
      }
    });

    socket.on(ClientEvents.BATTLE_FORFEIT, () => {
      const room = this.roomStore.findBySocketId(socket.id);
      if (!room) return;
      const player = room.getPlayerBySocketId(socket.id);
      if (!player) return;

      const orchestrator = this.orchestrators.get(room.id);
      if (orchestrator && !orchestrator.isBattleFinished()) {
        orchestrator.forfeitBattle(player.side, "forfeit");
      }
    });

    socket.on("disconnect", () => {
      this.clearPreview(socket.id);
      this.spRateWindow.delete(socket.id);

      const room = this.roomStore.findBySocketId(socket.id);
      if (!room) return;

      const player = room.getPlayerBySocketId(socket.id);
      if (!player) return;

      player.isConnected = false;
      this.broadcastRoomState(room);

      const orchestrator = this.orchestrators.get(room.id);
      if (orchestrator && !orchestrator.isBattleFinished()) {
        orchestrator.handleDisconnect(player.side);
      } else {
        const p1HumanConnected = Boolean(room.p1 && !room.p1.isBot && room.p1.isConnected);
        const p2HumanConnected = Boolean(room.p2 && !room.p2.isBot && room.p2.isConnected);
        if (!p1HumanConnected && !p2HumanConnected) {
          this.cleanupRoom(room.id);
        }
      }
    });
  }

  private startPveBattleForRoom(
    room: Room,
    battleSeed: number,
    p1Team: EngineTeamData,
    p2Team: EngineTeamData,
    trainer: TrainerDefinition
  ): BattleOrchestrator {
    let orchestratorRef: BattleOrchestrator | null = null;
    const p1Port = new SocketParticipant(this.io, room, "p1");
    const p2Port = new BotParticipant({
      side: "p2",
      battleSeed,
      trainer,
      adapter: this.adapter,
      catalog: this.catalog,
      clock: this.clock,
      thinkingDelayMinMs: this.botThinkingMinMs,
      thinkingDelayMaxMs: this.botThinkingMaxMs,
      delayMultiplier: this.botDelayMultiplier,
      decisionBudgetMs: this.botDecisionBudgetMs,
      onViewCaptured: (view) => this.options.onBotViewCaptured?.(room.id, view),
      onSubmitAction: (side, action) => orchestratorRef?.submitAction(side, action),
      onSubmitForcedSwitch: (side, action) => orchestratorRef?.submitForcedSwitch(side, action),
    });

    this.participants.set(room.id, { p1: p1Port, p2: p2Port });
    this.activePveRooms.add(room.id);

    const orchestrator = new BattleOrchestrator(
      room,
      this.adapter,
      this.clock,
      this.logStore,
      {
        onBattleStart: (side, payload) => {
          (side === "p1" ? p1Port : p2Port).onBattleStart(payload);
        },
        onTurnPrompt: (side, payload) => {
          (side === "p1" ? p1Port : p2Port).onTurnPrompt(payload);
        },
        onTurnResult: (side, payload) => {
          (side === "p1" ? p1Port : p2Port).onTurnResult(payload);
        },
        onBattleEnd: (payload) => {
          p1Port.onBattleEnd(payload);
          p2Port.onBattleEnd(payload);
          this.io.to(room.id).emit(ServerEvents.BATTLE_END, payload);
          this.broadcastRoomState(room);
          // Free PvE concurrency slot and dispose bot immediately when match ends
          this.activePveRooms.delete(room.id);
          this.clock.setTimeout(() => {
            this.cleanupRoom(room.id);
          }, 15000);
        },
      },
      battleSeed,
      {
        p1Team,
        p2Team,
        catalog: this.catalog,
        pveInactivityTimeoutMs: this.pveInactivityTimeoutMs,
        onInactivityTimeout: () => {
          this.cleanupRoom(room.id);
        },
      }
    );

    orchestratorRef = orchestrator;
    this.orchestrators.set(room.id, orchestrator);
    orchestrator.start();
    return orchestrator;
  }

  startBattleForRoom(room: Room, injectedSeed?: number): BattleOrchestrator {
    const p1Port = new SocketParticipant(this.io, room, "p1");
    const p2Port = new SocketParticipant(this.io, room, "p2");
    this.participants.set(room.id, { p1: p1Port, p2: p2Port });

    const orchestrator = new BattleOrchestrator(
      room,
      this.adapter,
      this.clock,
      this.logStore,
      {
        onBattleStart: (side, payload) => {
          (side === "p1" ? p1Port : p2Port).onBattleStart(payload);
        },
        onTurnPrompt: (side, payload) => {
          (side === "p1" ? p1Port : p2Port).onTurnPrompt(payload);
        },
        onTurnResult: (side, payload) => {
          (side === "p1" ? p1Port : p2Port).onTurnResult(payload);
        },
        onBattleEnd: (payload) => {
          this.io.to(room.id).emit(ServerEvents.BATTLE_END, payload);
          this.broadcastRoomState(room);
          this.clock.setTimeout(() => {
            this.cleanupRoom(room.id);
          }, 15000);
        },
      },
      injectedSeed,
      { catalog: this.catalog }
    );

    this.orchestrators.set(room.id, orchestrator);
    orchestrator.start();
    return orchestrator;
  }

  private broadcastRoomState(room: Room): void {
    const players = [];
    if (room.p1) {
      players.push({
        name: room.p1.name,
        side: "p1" as const,
        isConnected: room.p1.isConnected,
        isReady: room.p1.isReady,
      });
    }
    if (room.p2) {
      players.push({
        name: room.p2.name,
        side: "p2" as const,
        isConnected: room.p2.isConnected,
        isReady: room.p2.isReady,
      });
    }

    this.io.to(room.id).emit(ServerEvents.ROOM_STATE, {
      state: room.state,
      players,
    });
  }
}
