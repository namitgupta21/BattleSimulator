import { z } from "zod";
import { ErrorCode } from "./errors.js";

// Client -> Server Schemas
export const RoomCreateSchema = z.object({
  playerName: z.string().trim().min(1, "Player name cannot be empty").max(30, "Player name too long"),
  teamSize: z.number().int().min(1).max(6).optional().default(6),
  timerEnabled: z.boolean().default(true),
});

export const RoomJoinSchema = z.object({
  roomCode: z.string().trim().toUpperCase().min(3).max(12),
  playerName: z.string().trim().min(1, "Player name cannot be empty").max(30, "Player name too long"),
});

export const RoomLeaveSchema = z.object({}).optional();

export const RoomReconnectSchema = z.object({
  roomCode: z.string().trim().toUpperCase().min(3).max(12),
  sessionToken: z.string().trim().min(1, "Session token required"),
});

export const PlayerReadySchema = z.object({
  ready: z.boolean(),
});

export const BattleActionSchema = z.object({
  action: z.object({
    type: z.enum(["move", "switch"]),
    index: z.number().int().min(0).max(5),
  }),
});

export const BattleSwitchSchema = z.object({
  index: z.number().int().min(0).max(5),
});

export const BattleCancelActionSchema = z.object({}).optional();

export const BattleForfeitSchema = z.object({}).optional();

// Single-Player (PvE) Client -> Server Schemas (clients never send seeds or teams)
export const SpRosterGetSchema = z.object({}).optional();

export const SpPrepareSchema = z.object({
  opponentId: z.string().trim().min(1, "Opponent trainer ID is required").max(40),
  timerEnabled: z.boolean().default(true),
  playerName: z.string().trim().min(1).max(30).optional(),
});

export const SpRerollSchema = z.object({}).optional();

export const SpStartSchema = z.object({
  opponentId: z.string().trim().min(1, "Opponent trainer ID is required").max(40),
  timerEnabled: z.boolean().default(true),
});

export const TrainerSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  specialtyType: z.string(),
  tier: z.number().int(),
  difficultyLabel: z.string(),
  teamSize: z.number().int().min(1).max(6),
  tagline: z.string(),
});

// Server -> Client Payloads
export const RoomConfigSchema = z.object({
  teamSize: z.number().int().min(1).max(6),
  timerEnabled: z.boolean(),
  turnDurationSeconds: z.number().int().default(90),
  mode: z.enum(["pvp", "pve"]).optional(),
  opponentTrainerId: z.string().optional(),
});

export const RoomPlayerInfoSchema = z.object({
  name: z.string(),
  side: z.enum(["p1", "p2"]),
  isConnected: z.boolean(),
  isReady: z.boolean(),
});

export const RoomJoinedPayloadSchema = z.object({
  roomCode: z.string(),
  playerSide: z.enum(["p1", "p2"]),
  sessionToken: z.string(),
  config: RoomConfigSchema,
  mode: z.enum(["pvp", "pve"]).optional(),
  trainer: TrainerSummarySchema.optional(),
});

export const RoomStatePayloadSchema = z.object({
  state: z.enum(["WaitingForPlayers", "Ready", "InProgress", "Finished", "Abandoned"]),
  players: z.array(RoomPlayerInfoSchema),
});

export const MoveSlotSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  currentPp: z.number().int().min(0),
  maxPp: z.number().int().min(0),
  basePower: z.number().int(),
  accuracy: z.number().int(),
});

export const StatStagesSchema = z.object({
  attack: z.number().int(),
  defense: z.number().int(),
  special: z.number().int(),
  speed: z.number().int(),
  accuracy: z.number().int(),
  evasion: z.number().int(),
});

export const PlayerPokemonSchema = z.object({
  speciesId: z.string(),
  name: z.string(),
  level: z.number().int(),
  types: z.array(z.string()),
  currentHp: z.number().int().min(0),
  maxHp: z.number().int().min(1),
  status: z.enum(["NONE", "PAR", "BRN", "PSN", "SLP", "FRZ", "CONF"]),
  statStages: StatStagesSchema,
  moves: z.array(MoveSlotSchema),
});

export const OpponentPublicPokemonSchema = z.object({
  speciesId: z.string(),
  name: z.string(),
  level: z.number().int(),
  types: z.array(z.string()),
  hpPercent: z.number().min(0).max(100),
  status: z.enum(["NONE", "PAR", "BRN", "PSN", "SLP", "FRZ", "CONF"]),
  statStages: StatStagesSchema,
  revealedMoves: z.array(z.string()),
});

export const OpponentPublicStateSchema = z.object({
  active: OpponentPublicPokemonSchema.nullable(),
  totalTeamSize: z.number().int(),
  aliveCount: z.number().int(),
  faintedCount: z.number().int(),
  revealedBench: z.array(OpponentPublicPokemonSchema).optional(),
});

export const BattleStartPayloadSchema = z.object({
  playerSide: z.enum(["p1", "p2"]).optional(),
  activeIndex: z.number().int().default(0),
  team: z.array(PlayerPokemonSchema),
  opponentPublic: OpponentPublicStateSchema,
});

export const TurnPromptPayloadSchema = z.object({
  turnNumber: z.number().int(),
  phase: z.enum(["ActionSelection", "ForcedSwitchP1", "ForcedSwitchP2", "ForcedSwitchBoth", "GameOver"]),
  legalActions: z.array(
    z.object({
      type: z.enum(["move", "switch"]),
      index: z.number().int(),
    })
  ),
  serverTime: z.number(),
  deadline: z.number().optional(),
  remainingMs: z.number().optional(),
});

export const BattleEventSchema = z.object({
  type: z.string(),
  side: z.enum(["p1", "p2"]),
  pokemon: z.string().optional(),
  move: z.string().optional(),
  intValue1: z.number().optional(),
  intValue2: z.number().optional(),
  doubleValue: z.number().optional(),
  hpPercent: z.number().min(0).max(100).optional(),
  status: z.string().optional(),
  stat: z.string().optional(),
  message: z.string().optional(),
});

export const TurnResultPayloadSchema = z.object({
  turnNumber: z.number().int(),
  playerSide: z.enum(["p1", "p2"]).optional(),
  activeIndex: z.number().int().default(0),
  events: z.array(BattleEventSchema),
  yourTeam: z.array(PlayerPokemonSchema),
  opponentPublic: OpponentPublicStateSchema,
});

export const BattleEndPayloadSchema = z.object({
  winner: z.enum(["p1", "p2", "draw"]),
  reason: z.enum(["knockout", "timeout", "disconnect", "forfeit"]),
  replayLogId: z.string(),
});

export const ProtocolErrorSchema = z.object({
  code: z.nativeEnum(ErrorCode),
  message: z.string(),
});

export const SpRosterPayloadSchema = z.object({
  trainers: z.array(TrainerSummarySchema),
});

export const SpPreviewPayloadSchema = z.object({
  opponentId: z.string(),
  trainer: TrainerSummarySchema,
  timerEnabled: z.boolean(),
  team: z.array(PlayerPokemonSchema),
  rerollsRemaining: z.number().int().min(0).max(2),
});

export type BattleStartPayload = z.infer<typeof BattleStartPayloadSchema>;
export type TurnPromptPayload = z.infer<typeof TurnPromptPayloadSchema>;
export type TurnResultPayload = z.infer<typeof TurnResultPayloadSchema>;
export type BattleEndPayload = z.infer<typeof BattleEndPayloadSchema>;
export type SpRosterPayload = z.infer<typeof SpRosterPayloadSchema>;
export type SpPreviewPayload = z.infer<typeof SpPreviewPayloadSchema>;
