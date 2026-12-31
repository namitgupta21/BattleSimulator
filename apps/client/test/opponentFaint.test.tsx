import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, cleanup, waitFor } from "@testing-library/react";
import { ServerEvents } from "@pokemon/protocol";
import { GameProvider } from "../src/state/GameContext.js";
import { ScreenRouter } from "../src/screens/ScreenRouter.js";
import { MockGameConnection } from "../src/connection/MockGameConnection.js";
import { setAnimationSpeedMultiplier } from "../src/battle/animationConfig.js";

const stats = { attack: 0, defense: 0, special: 0, speed: 0, accuracy: 0, evasion: 0 };
const mine = {
  speciesId: "geodude", name: "Geodude", level: 50, types: ["rock", "ground"],
  currentHp: 100, maxHp: 100, status: "NONE", statStages: stats,
  moves: [{ id: "earthquake", name: "Earthquake", type: "ground", pp: 10, maxPp: 10 }],
};
const foe = (name: string, hpPercent: number) => ({
  speciesId: name.toLowerCase(), name, level: 50, types: ["electric"],
  hpPercent, status: "NONE", statStages: stats, revealedMoves: [],
});

describe("when the opponent's Pokémon faints", () => {
  let conn: any;

  beforeEach(async () => {
    window.sessionStorage.clear();
    setAnimationSpeedMultiplier(0);
    conn = new MockGameConnection();
    render(
      <GameProvider connection={conn}>
        <ScreenRouter />
      </GameProvider>
    );
    // Join only once connected, or a late "connected" looks like a reconnect.
    await act(() => waitFor(() => expect(conn.getStatus()).toBe("connected")));
  });

  afterEach(() => {
    cleanup();
    setAnimationSpeedMultiplier(1);
  });

  const send = (event: string, payload: unknown) => act(async () => void conn.simulateServerEvent(event, payload));
  const next = () => act(async () => void fireEvent.keyDown(window, { key: "Enter" }));
  /** Reads messages until the given one is showing. */
  const readUntil = async (text: RegExp) => {
    for (let i = 0; i < 12; i++) {
      if (screen.queryByText(text, { selector: "div[role='region'] span" })) return;
      await next();
    }
    throw new Error(`never showed ${text}`);
  };

  const moveButton = () => screen.queryByRole("button", { name: /Move 1: Earthquake/i });
  /** Presses Enter only until the given thing appears, so no extra press picks a move. */
  const pressUntil = async (shown: () => unknown) => {
    for (let i = 0; i < 4 && !shown(); i++) await next();
    expect(shown()).toBeTruthy();
  };

  const startAsPlayerTwo = async () => {
    await send(ServerEvents.ROOM_JOINED, {
      roomCode: "ABC123", playerSide: "p2", sessionToken: "t",
      config: { teamSize: 2, timerEnabled: false, turnDurationSeconds: 90 },
    });
    await send(ServerEvents.BATTLE_START, {
      playerSide: "p2", activeIndex: 0, team: [mine],
      opponentPublic: { active: foe("Pikachu", 100), totalTeamSize: 2, aliveCount: 2, faintedCount: 0 },
    });
    await send(ServerEvents.TURN_PROMPT, {
      turnNumber: 1, phase: "ActionSelection", legalActions: [{ type: "move", index: 0 }], serverTime: 0,
    });
    await screen.findByText(/Battle has begun/, { selector: "div[role='region'] span" });
    await pressUntil(moveButton);
  };

  const faintTurn = async () => {
    await send(ServerEvents.TURN_RESULT, {
      turnNumber: 2, playerSide: "p2", activeIndex: 0, yourTeam: [mine],
      opponentPublic: { active: foe("Pikachu", 0), totalTeamSize: 2, aliveCount: 1, faintedCount: 1 },
      events: [
        { type: "MoveUsed", side: "p2", pokemon: "Geodude", move: "Earthquake" },
        { type: "DamageDealt", side: "p1", hpPercent: 0 },
        { type: "Fainted", side: "p1", pokemon: "Pikachu" },
      ],
    });
    await send(ServerEvents.TURN_PROMPT, {
      turnNumber: 2, phase: "ForcedSwitchP1", legalActions: [], serverTime: 0,
    });
  };

  it("shows every message of the turn before waiting", async () => {
    await startAsPlayerTwo();
    await faintTurn();

    await readUntil(/used Earthquake/);
    await readUntil(/Foe took damage/);
    await readUntil(/Foe's Pikachu fainted/);
    await pressUntil(() => screen.queryByRole("button", { name: /Cancel move selection/i }));
  });

  it("finishes those messages even if the replacement arrives first", async () => {
    await startAsPlayerTwo();
    await faintTurn();
    await send(ServerEvents.TURN_RESULT, {
      turnNumber: 2, playerSide: "p2", activeIndex: 0, yourTeam: [mine],
      opponentPublic: { active: foe("Voltorb", 100), totalTeamSize: 2, aliveCount: 1, faintedCount: 1 },
      events: [{ type: "SwitchedIn", side: "p1", pokemon: "Voltorb" }],
    });
    await send(ServerEvents.TURN_PROMPT, {
      turnNumber: 3, phase: "ActionSelection", legalActions: [{ type: "move", index: 0 }], serverTime: 0,
    });

    await readUntil(/used Earthquake/);
    await readUntil(/Foe's Pikachu fainted/);
    await readUntil(/Foe sent out Voltorb/);
    await pressUntil(moveButton);
  });
});
