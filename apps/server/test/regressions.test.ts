import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { NativeEngineAdapter } from "@pokemon/engine-binding";
import { ClientEvents, ServerEvents } from "@pokemon/protocol";
import { createServer } from "../src/server/app.js";
import { Room } from "../src/room/room.js";
import {
  BattleOrchestrator,
  type BattleEndData,
  type BattleStartData,
  type TurnResultData,
} from "../src/battle/orchestrator.js";
import { FakeClock } from "../src/clock/clock.js";
import { InMemoryBattleLogStore } from "../src/store/battle-log-store.js";

const adapter = new NativeEngineAdapter();
adapter.loadData();

function startBattle(kind: "pvp" | "pve") {
  const clock = new FakeClock(1000);
  const room = new Room("REGRES", { teamSize: 3, timerEnabled: true, mode: kind });
  room.addPlayer("P1", "sock1");
  if (kind === "pve") room.addBot("Bot", "p2");
  else room.addPlayer("P2", "sock2");
  room.setPlayerReady("p1", true);
  room.setPlayerReady("p2", true);
  room.startBattle();

  const starts: BattleStartData[] = [];
  const results: Record<"p1" | "p2", TurnResultData[]> = { p1: [], p2: [] };
  const ends: BattleEndData[] = [];
  const orchestrator = new BattleOrchestrator(
    room,
    adapter,
    clock,
    new InMemoryBattleLogStore(),
    {
      onBattleStart: (_side, payload) => starts.push(payload),
      onTurnPrompt: () => {},
      onTurnResult: (side, payload) => results[side].push(payload),
      onBattleEnd: (payload) => ends.push(payload),
    },
    88
  );
  orchestrator.start();
  return { clock, orchestrator, starts, results, ends };
}

describe("Hidden information", () => {
  it("does not send the battle seed to players", () => {
    const { starts } = startBattle("pvp");
    assert.strictEqual(starts.length, 2);
    for (const payload of starts) assert.strictEqual("seed" in payload, false);
  });

  it("sends only HP percentages for the opponent's Pokemon in turn events", () => {
    const { orchestrator, results, ends } = startBattle("pvp");
    for (let turn = 0; turn < 200 && ends.length === 0; turn++) {
      const phase = orchestrator.currentState.phase;
      for (const side of ["p1", "p2"] as const) {
        if (phase === "ActionSelection") {
          const session = (orchestrator as any).session;
          orchestrator.submitAction(side, session.getLegalActions(side)[0]);
        } else if (phase === "ForcedSwitchBoth" || phase.toLowerCase().endsWith(side)) {
          const session = (orchestrator as any).session;
          orchestrator.submitForcedSwitch(side, session.getLegalSwitches(side)[0]);
        }
      }
    }

    const hpTypes = ["DamageDealt", "StatusDamage", "PokemonHealed", "SwitchedIn"];
    let checked = 0;
    for (const side of ["p1", "p2"] as const) {
      for (const event of results[side].flatMap((r) => r.events)) {
        if (!hpTypes.includes(event.type)) continue;
        if (event.side === side) {
          assert.strictEqual(typeof event.intValue1, "number");
          continue;
        }
        checked++;
        assert.strictEqual("intValue1" in event, false);
        assert.strictEqual("intValue2" in event, false);
        assert.ok(event.hpPercent !== undefined && event.hpPercent >= 0 && event.hpPercent <= 100);
      }
    }
    assert.ok(checked > 0, "battle should have produced opponent HP events");
  });
});

describe("Move timer", () => {
  it("resumes with the original deadline after a PvE move is cancelled", () => {
    const { clock, orchestrator, ends } = startBattle("pve");
    const action = (orchestrator as any).session.getLegalActions("p1")[0];

    clock.tick(10000);
    orchestrator.submitAction("p1", action);
    assert.strictEqual(orchestrator.cancelAction("p1"), true);

    clock.tick(79000);
    assert.strictEqual(ends.length, 0);
    clock.tick(1000);
    assert.strictEqual(ends.length, 1);
    assert.strictEqual(ends[0].reason, "timeout");
    assert.strictEqual(ends[0].winner, "p2");
  });
});

describe("Leaving a PvP battle", () => {
  it("forfeits to the remaining player and keeps the room closed", async () => {
    const { httpServer, io, roomStore } = createServer();
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
    const url = `http://127.0.0.1:${(httpServer.address() as any).port}`;
    const clients: ClientSocket[] = [];
    const next = (socket: ClientSocket, event: string) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 3000);
        socket.once(event, (payload) => {
          clearTimeout(timer);
          resolve(payload);
        });
      });

    try {
      const host = ioClient(url, { reconnection: false });
      const guest = ioClient(url, { reconnection: false });
      clients.push(host, guest);
      await Promise.all([next(host, "connect"), next(guest, "connect")]);

      const created = next(host, ServerEvents.ROOM_JOINED);
      host.emit(ClientEvents.ROOM_CREATE, { playerName: "Red", teamSize: 1, timerEnabled: false });
      const { roomCode } = await created;

      const joined = next(guest, ServerEvents.ROOM_JOINED);
      guest.emit(ClientEvents.ROOM_JOIN, { roomCode, playerName: "Blue" });
      await joined;

      const started = next(host, ServerEvents.BATTLE_START);
      host.emit(ClientEvents.PLAYER_READY, { ready: true });
      guest.emit(ClientEvents.PLAYER_READY, { ready: true });
      await started;

      const ended = next(host, ServerEvents.BATTLE_END);
      guest.emit(ClientEvents.ROOM_LEAVE);
      const end = await ended;

      assert.strictEqual(end.reason, "forfeit");
      assert.strictEqual(end.winner, "p1");
      assert.strictEqual(roomStore.get(roomCode)?.state, "Finished");
    } finally {
      clients.forEach((c) => c.disconnect());
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  });
});
