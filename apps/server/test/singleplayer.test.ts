import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import {
  ClientEvents,
  ErrorCode,
  ServerEvents,
  type Action,
  type BattleEndPayload,
  type TurnPromptPayload,
} from "@pokemon/protocol";
import { NativeEngineAdapter } from "@pokemon/engine-binding";
import type { BattleAIView } from "@pokemon/ai";
import { FakeClock } from "../src/clock/clock.js";
import { InMemoryRoomStore } from "../src/store/room-store.js";
import { InMemoryBattleLogStore } from "../src/store/battle-log-store.js";
import { SocketHandler } from "../src/server/socket-handler.js";
import { createServer } from "../src/server/app.js";

class MockSocket {
  private readonly incoming = new EventEmitter();
  readonly handshake = { headers: {}, address: "127.0.0.1" };
  readonly emitted: Array<{ event: string; payload: any }> = [];
  readonly rooms = new Set<string>();

  constructor(readonly id: string) {}

  on(event: string, listener: (...args: any[]) => void): this {
    this.incoming.on(event, listener);
    return this;
  }

  emit(event: string, payload?: any): boolean {
    this.emitted.push({ event, payload });
    return true;
  }

  emitToClient(event: string, payload: any): void {
    this.emitted.push({ event, payload });
  }

  triggerFromClient(event: string, payload?: unknown): void {
    this.incoming.emit(event, payload);
  }

  join(roomId: string): void {
    this.rooms.add(roomId);
  }

  leave(roomId: string): void {
    this.rooms.delete(roomId);
  }

  lastPayload(event: string): any {
    const matches = this.emitted.filter((e) => e.event === event);
    return matches[matches.length - 1]?.payload;
  }

  clearEmitted(): void {
    this.emitted.length = 0;
  }
}

class MockIoServer {
  private readonly socketsById = new Map<string, MockSocket>();

  register(socket: MockSocket): void {
    this.socketsById.set(socket.id, socket);
  }

  to(targetId: string) {
    return {
      emit: (event: string, payload: any) => {
        const direct = this.socketsById.get(targetId);
        if (direct) {
          direct.emitToClient(event, payload);
          return;
        }
        for (const sock of this.socketsById.values()) {
          if (sock.rooms.has(targetId)) {
            sock.emitToClient(event, payload);
          }
        }
      },
    };
  }
}

describe("Single-Player (PvE) Server Flow, Fog-of-War, Limits & Lifecycle", () => {
  const adapter = new NativeEngineAdapter();
  adapter.loadData();

  it("fails loudly on startup when trainer roster JSON contains invalid species/move", () => {
    const badPath = path.join(os.tmpdir(), `bad-roster-${Date.now()}.json`);
    fs.writeFileSync(
      badPath,
      JSON.stringify({
        version: "1.0.0",
        trainers: [
          {
            id: "broken-brock",
            name: "Brock",
            specialtyType: "Rock",
            tier: 1,
            difficultyLabel: "GYM 1",
            tagline: "Broken entry",
            teamSize: 1,
            team: [{ speciesId: "onix", level: 50, moves: ["invalid-move-xyz"] }],
            aiProfile: {
              baseType: "heuristic",
              temperature: 5,
              mistakeRate: 0,
              switchTendency: 0.5,
              weights: {
                damage: 50,
                koBonus: 50,
                speedEdge: 10,
                typeMatchup: 10,
                statusValue: 20,
                statBoostValue: 10,
                healValue: 20,
                switchPenalty: 20,
              },
            },
          },
        ],
      })
    );
    try {
      assert.throws(
        () => createServer({ singlePlayer: { trainerRosterPath: badPath } }),
        /Unknown moveId/
      );
    } finally {
      fs.rmSync(badPath, { force: true });
    }
  });

  it("enforces sp:prepare -> max 2x sp:reroll -> sp:start, expiration, and typed error on un-prepared start", () => {
    const clock = new FakeClock(10_000);
    const io = new MockIoServer();
    const handler = new SocketHandler(
      io as any,
      new InMemoryRoomStore(),
      new InMemoryBattleLogStore(),
      adapter,
      clock,
      { botDelayMultiplier: 0, spPreviewTtlMs: 60_000 }
    );

    const sock = new MockSocket("sock-prep");
    io.register(sock);
    handler.registerSocket(sock as any);

    // 1. Roster get returns metadata without teams or AI weights
    sock.triggerFromClient(ClientEvents.SP_ROSTER_GET, {});
    const rosterPayload = sock.lastPayload(ServerEvents.SP_ROSTER);
    assert.ok(rosterPayload);
    assert.strictEqual(rosterPayload.trainers.length, 13);
    assert.strictEqual((rosterPayload.trainers[0] as any).team, undefined);
    assert.strictEqual((rosterPayload.trainers[0] as any).aiProfile, undefined);

    // 2. sp:start without prepare returns typed BAD_REQUEST error & creates zero rooms
    sock.triggerFromClient(ClientEvents.SP_START, { opponentId: "brock", timerEnabled: false });
    const startErr = sock.lastPayload(ServerEvents.ERROR);
    assert.strictEqual(startErr.code, ErrorCode.BAD_REQUEST);
    assert.strictEqual(handler.getActivePveBattleCount(), 0);

    // 3. Prepare generates server-owned preview with 2 rerolls remaining
    sock.clearEmitted();
    sock.triggerFromClient(ClientEvents.SP_PREPARE, {
      opponentId: "brock",
      timerEnabled: false,
      playerName: "Red",
    });
    const prev0 = sock.lastPayload(ServerEvents.SP_PREVIEW);
    assert.strictEqual(prev0.rerollsRemaining, 2);
    assert.strictEqual(prev0.team.length, 2);
    assert.ok(prev0.team[0].types.length > 0);
    assert.ok(prev0.team[0].moves[0].type.length > 0);

    // 4. Reroll twice succeeds, 3rd reroll rejected
    sock.triggerFromClient(ClientEvents.SP_REROLL, {});
    assert.strictEqual(sock.lastPayload(ServerEvents.SP_PREVIEW).rerollsRemaining, 1);
    sock.triggerFromClient(ClientEvents.SP_REROLL, {});
    assert.strictEqual(sock.lastPayload(ServerEvents.SP_PREVIEW).rerollsRemaining, 0);
    sock.triggerFromClient(ClientEvents.SP_REROLL, {});
    assert.strictEqual(sock.lastPayload(ServerEvents.ERROR).code, ErrorCode.RATE_LIMITED);

    // 5. Preview expires after TTL
    clock.tick(60_000);
    assert.strictEqual(handler.hasPreparedPreview(sock.id), false);
    sock.clearEmitted();
    sock.triggerFromClient(ClientEvents.SP_START, { opponentId: "brock", timerEnabled: false });
    assert.strictEqual(sock.lastPayload(ServerEvents.ERROR).code, ErrorCode.BAD_REQUEST);
  });

  it("plays a full deterministic PvE battle against BotParticipant, hides opponent secret state, logs replay, and frees concurrency slot", async () => {
    const clock = new FakeClock(50_000);
    const io = new MockIoServer();
    const logStore = new InMemoryBattleLogStore();
    const capturedBotViews: BattleAIView[] = [];

    const handler = new SocketHandler(
      io as any,
      new InMemoryRoomStore(),
      logStore,
      adapter,
      clock,
      {
        botDelayMultiplier: 0,
        onBotViewCaptured: (_roomId, view) => capturedBotViews.push(view),
      }
    );

    const sock = new MockSocket("sock-pve-1");
    io.register(sock);
    handler.registerSocket(sock as any);

    sock.triggerFromClient(ClientEvents.SP_PREPARE, {
      opponentId: "brock",
      timerEnabled: true,
      playerName: "Ash",
    });
    sock.triggerFromClient(ClientEvents.SP_START, {
      opponentId: "brock",
      timerEnabled: true,
    });

    assert.strictEqual(handler.getActivePveBattleCount(), 1);
    const joined = sock.lastPayload(ServerEvents.ROOM_JOINED);
    assert.strictEqual(joined.mode, "pve");
    assert.strictEqual(joined.trainer.id, "brock");

    // Step battle synchronously cleanly with delayMultiplier = 0 until BATTLE_END
    let safety = 0;
    while (!sock.lastPayload(ServerEvents.BATTLE_END) && safety++ < 200) {
      await new Promise((r) => setTimeout(r, 0));
      const prompt: TurnPromptPayload | undefined = sock.lastPayload(ServerEvents.TURN_PROMPT);
      if (!prompt || prompt.legalActions.length === 0) break;

      const act = prompt.legalActions[0];
      if (prompt.phase === "ActionSelection") {
        sock.triggerFromClient(ClientEvents.BATTLE_ACTION, { action: act });
      } else {
        sock.triggerFromClient(ClientEvents.BATTLE_SWITCH, { index: act.index });
      }
    }

    const battleEnd: BattleEndPayload = sock.lastPayload(ServerEvents.BATTLE_END);
    assert.ok(battleEnd, "PvE battle must finish with battle:end");
    assert.strictEqual(handler.getActivePveBattleCount(), 0, "Concurrency slot freed immediately on battle end");

    // Verify replay record exists & deterministically replays
    const record = await logStore.get(battleEnd.replayLogId);
    assert.ok(record);
    assert.ok(record.turns.length > 0);
    const replaySession = adapter.createBattle(record.seed, record.p1Team, record.p2Team);
    for (const turn of record.turns) {
      if (replaySession.isGameOver()) break;
      const st = replaySession.getState();
      if (st.phase === "ActionSelection" && turn.actions.p1 && turn.actions.p2) {
        replaySession.step(turn.actions.p1 as Action, turn.actions.p2 as Action);
      } else {
        replaySession.resolveForcedSwitches(
          (turn.actions.p1 as Action | undefined) ?? null,
          (turn.actions.p2 as Action | undefined) ?? null
        );
      }
    }
    assert.strictEqual(replaySession.isGameOver(), true);

    // Verify BotParticipant received ONLY public sanitized view shape
    assert.ok(capturedBotViews.length > 0);
    const botView = capturedBotViews[0];
    assert.strictEqual((botView.opponentPublic as any).team, undefined);
    assert.strictEqual((botView.opponentPublic.active as any)?.currentHp, undefined);
    assert.strictEqual((botView.opponentPublic.active as any)?.moves, undefined);
    assert.ok(Array.isArray(botView.opponentPublic.active?.types));
    assert.ok(Array.isArray(botView.opponentPublic.active?.revealedMoves));
  });

  it("supports mid-battle disconnect/reconnect, abandon grace forfeit, concurrency cap, and 30m inactivity timeout", () => {
    const clock = new FakeClock(100_000);
    const io = new MockIoServer();
    const roomStore = new InMemoryRoomStore();
    const handler = new SocketHandler(
      io as any,
      roomStore,
      new InMemoryBattleLogStore(),
      adapter,
      clock,
      {
        maxConcurrentPveBattles: 1,
        botDelayMultiplier: 0,
        pveInactivityTimeoutMs: 30 * 60 * 1000,
      }
    );

    const sock1 = new MockSocket("sock-1");
    io.register(sock1);
    handler.registerSocket(sock1 as any);

    sock1.triggerFromClient(ClientEvents.SP_PREPARE, { opponentId: "brock", timerEnabled: false });
    sock1.triggerFromClient(ClientEvents.SP_START, { opponentId: "brock", timerEnabled: false });
    assert.strictEqual(handler.getActivePveBattleCount(), 1);
    const joined = sock1.lastPayload(ServerEvents.ROOM_JOINED);

    // Second socket blocked by concurrency cap
    const sock2 = new MockSocket("sock-2");
    io.register(sock2);
    handler.registerSocket(sock2 as any);
    sock2.triggerFromClient(ClientEvents.SP_PREPARE, { opponentId: "brock", timerEnabled: false });
    assert.strictEqual(sock2.lastPayload(ServerEvents.ERROR).code, ErrorCode.RATE_LIMITED);

    // Mid-battle disconnect & reconnect within grace period on sock1b
    sock1.triggerFromClient("disconnect");
    clock.tick(10_000);
    assert.strictEqual(handler.getActivePveBattleCount(), 1);

    const sock1b = new MockSocket("sock-1b");
    io.register(sock1b);
    handler.registerSocket(sock1b as any);
    sock1b.triggerFromClient(ClientEvents.ROOM_RECONNECT, {
      roomCode: joined.roomCode,
      sessionToken: joined.sessionToken,
    });
    assert.strictEqual(sock1b.lastPayload(ServerEvents.ROOM_JOINED).mode, "pve");
    assert.ok(sock1b.lastPayload(ServerEvents.BATTLE_START));

    // Inactivity timeout: 29 minutes idle does not forfeit; reaching 30 minutes idle forfeits & cleans up
    clock.tick(29 * 60 * 1000);
    assert.strictEqual(handler.getActivePveBattleCount(), 1);

    clock.tick(60 * 1000);
    assert.strictEqual(handler.getActivePveBattleCount(), 0);
    assert.strictEqual(sock1b.lastPayload(ServerEvents.BATTLE_END).reason, "timeout");
    assert.strictEqual(roomStore.get(joined.roomCode), null);

    // After cleanup, sock2 can prepare & disconnect grace-forfeits if abandoned
    sock2.clearEmitted();
    sock2.triggerFromClient(ClientEvents.SP_PREPARE, { opponentId: "brock", timerEnabled: false });
    sock2.triggerFromClient(ClientEvents.SP_START, { opponentId: "brock", timerEnabled: false });
    assert.strictEqual(handler.getActivePveBattleCount(), 1);
    sock2.triggerFromClient("disconnect");
    clock.tick(30_000);
    assert.strictEqual(handler.getActivePveBattleCount(), 0);
  });

  it("plays Socket.IO PvE integration battle over loopback when permitted", async (t) => {
    const { httpServer, io, socketHandler } = createServer({
      singlePlayer: { botDelayMultiplier: 0 },
    });

    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
    const port = (httpServer.address() as any).port;
    const client: ClientSocket = ioClient(`http://127.0.0.1:${port}`, { reconnection: false });

    try {
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Connection timeout")), 3000);
          client.once("connect", () => {
            clearTimeout(timer);
            resolve();
          });
          client.once("connect_error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
        });
      } catch (err: any) {
        if (
          process.env.CI_REQUIRE_LOOPBACK !== "1" &&
          (err === "xhr poll error" ||
            err?.message === "xhr poll error" ||
            err?.code === "EACCES" ||
            String(err?.description).includes("EACCES"))
        ) {
          t.skip("Loopback socket connection restricted in sandboxed environment");
          return;
        }
        throw err;
      }

      const previewP = new Promise<any>((res) => client.once(ServerEvents.SP_PREVIEW, res));
      client.emit(ClientEvents.SP_PREPARE, { opponentId: "brock", timerEnabled: false, playerName: "Red" });
      const prev = await previewP;
      assert.strictEqual(prev.team.length, 2);

      const endP = new Promise<BattleEndPayload>((res) => client.once(ServerEvents.BATTLE_END, res));
      client.on(ServerEvents.TURN_PROMPT, (p: TurnPromptPayload) => {
        if (p.legalActions.length === 0) return;
        const act = p.legalActions[0];
        if (p.phase === "ActionSelection") {
          client.emit(ClientEvents.BATTLE_ACTION, { action: act });
        } else {
          client.emit(ClientEvents.BATTLE_SWITCH, { index: act.index });
        }
      });

      client.emit(ClientEvents.SP_START, { opponentId: "brock", timerEnabled: false });
      const ended = await endP;
      assert.ok(ended.replayLogId);
      assert.strictEqual(socketHandler.getActivePveBattleCount(), 0);
    } finally {
      client.close();
      io.close();
      httpServer.close();
    }
  });
});
