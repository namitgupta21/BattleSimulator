import type { Server } from "socket.io";
import {
  ServerEvents,
  type BattleEndPayload,
  type BattleStartPayload,
  type PlayerSide,
  type TurnPromptPayload,
  type TurnResultPayload,
} from "@pokemon/protocol";
import type { Room } from "./room.js";

/**
 * Hexagonal participant port consumed by SocketHandler / BattleOrchestrator
 * so human sockets and AI bot seats are driven through identical sanitized events.
 */
export interface BattleParticipantPort {
  readonly side: PlayerSide;
  readonly isBot: boolean;
  onBattleStart(payload: BattleStartPayload): void;
  onTurnPrompt(payload: TurnPromptPayload): void;
  onTurnResult(payload: TurnResultPayload): void;
  onBattleEnd(payload: BattleEndPayload): void;
  dispose(): void;
}

export class SocketParticipant implements BattleParticipantPort {
  readonly isBot = false;

  constructor(
    private readonly io: Server,
    private readonly room: Room,
    readonly side: PlayerSide
  ) {}

  onBattleStart(payload: BattleStartPayload): void {
    const player = this.room.getPlayer(this.side);
    if (player?.socketId && !player.isBot) {
      this.io.to(player.socketId).emit(ServerEvents.BATTLE_START, payload);
    }
  }

  onTurnPrompt(payload: TurnPromptPayload): void {
    const player = this.room.getPlayer(this.side);
    if (player?.socketId && !player.isBot) {
      this.io.to(player.socketId).emit(ServerEvents.TURN_PROMPT, payload);
    }
  }

  onTurnResult(payload: TurnResultPayload): void {
    const player = this.room.getPlayer(this.side);
    if (player?.socketId && !player.isBot) {
      this.io.to(player.socketId).emit(ServerEvents.TURN_RESULT, payload);
    }
  }

  onBattleEnd(_payload: BattleEndPayload): void {
    // room-wide BATTLE_END emission handled by SocketHandler
  }

  dispose(): void {
    // Socket lifecycle managed by Socket.IO
  }
}
