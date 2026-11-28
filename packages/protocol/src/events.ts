import { z } from "zod";
import * as schemas from "./schemas.js";

export const ClientEvents = {
  ROOM_CREATE: "room:create",
  ROOM_JOIN: "room:join",
  ROOM_LEAVE: "room:leave",
  ROOM_RECONNECT: "room:reconnect",
  PLAYER_READY: "player:ready",
  BATTLE_ACTION: "battle:action",
  BATTLE_CANCEL_ACTION: "battle:cancel_action",
  BATTLE_SWITCH: "battle:switch",
  BATTLE_FORFEIT: "battle:forfeit",
  SP_ROSTER_GET: "sp:roster_get",
  SP_PREPARE: "sp:prepare",
  SP_REROLL: "sp:reroll",
  SP_START: "sp:start",
} as const;

export const ServerEvents = {
  ROOM_JOINED: "room:joined",
  ROOM_STATE: "room:state",
  BATTLE_START: "battle:start",
  TURN_PROMPT: "turn:prompt",
  TURN_RESULT: "turn:result",
  BATTLE_END: "battle:end",
  ERROR: "error",
  SP_ROSTER: "sp:roster",
  SP_PREVIEW: "sp:preview",
} as const;

export type ClientEventMap = {
  [ClientEvents.ROOM_CREATE]: z.infer<typeof schemas.RoomCreateSchema>;
  [ClientEvents.ROOM_JOIN]: z.infer<typeof schemas.RoomJoinSchema>;
  [ClientEvents.ROOM_LEAVE]: z.infer<typeof schemas.RoomLeaveSchema>;
  [ClientEvents.ROOM_RECONNECT]: z.infer<typeof schemas.RoomReconnectSchema>;
  [ClientEvents.PLAYER_READY]: z.infer<typeof schemas.PlayerReadySchema>;
  [ClientEvents.BATTLE_ACTION]: z.infer<typeof schemas.BattleActionSchema>;
  [ClientEvents.BATTLE_CANCEL_ACTION]: z.infer<typeof schemas.BattleCancelActionSchema>;
  [ClientEvents.BATTLE_SWITCH]: z.infer<typeof schemas.BattleSwitchSchema>;
  [ClientEvents.BATTLE_FORFEIT]: z.infer<typeof schemas.BattleForfeitSchema>;
  [ClientEvents.SP_ROSTER_GET]: z.infer<typeof schemas.SpRosterGetSchema>;
  [ClientEvents.SP_PREPARE]: z.infer<typeof schemas.SpPrepareSchema>;
  [ClientEvents.SP_REROLL]: z.infer<typeof schemas.SpRerollSchema>;
  [ClientEvents.SP_START]: z.infer<typeof schemas.SpStartSchema>;
};

export type ServerEventMap = {
  [ServerEvents.ROOM_JOINED]: z.infer<typeof schemas.RoomJoinedPayloadSchema>;
  [ServerEvents.ROOM_STATE]: z.infer<typeof schemas.RoomStatePayloadSchema>;
  [ServerEvents.BATTLE_START]: z.infer<typeof schemas.BattleStartPayloadSchema>;
  [ServerEvents.TURN_PROMPT]: z.infer<typeof schemas.TurnPromptPayloadSchema>;
  [ServerEvents.TURN_RESULT]: z.infer<typeof schemas.TurnResultPayloadSchema>;
  [ServerEvents.BATTLE_END]: z.infer<typeof schemas.BattleEndPayloadSchema>;
  [ServerEvents.ERROR]: z.infer<typeof schemas.ProtocolErrorSchema>;
  [ServerEvents.SP_ROSTER]: z.infer<typeof schemas.SpRosterPayloadSchema>;
  [ServerEvents.SP_PREVIEW]: z.infer<typeof schemas.SpPreviewPayloadSchema>;
};
