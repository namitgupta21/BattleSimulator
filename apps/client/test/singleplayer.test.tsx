import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ClientEvents, ServerEvents, type PlayerPokemon, type TrainerSummary } from "@pokemon/protocol";
import type { GameConnection, ConnectionStatus } from "../src/connection/GameConnection.js";
import { GameProvider } from "../src/state/GameContext.js";
import { ScreenRouter } from "../src/screens/ScreenRouter.js";
import { LocalStorageProgressStore, SP_PROGRESS_STORAGE_KEY } from "../src/state/progressStore.js";

class MockGameConnection implements GameConnection {
  private listeners = new Map<string, Set<(data: any) => void>>();
  private statusListeners = new Set<(status: ConnectionStatus) => void>();
  public emitted: Array<{ event: string; data: any }> = [];
  public status: ConnectionStatus = "connected";

  async connect() {
    this.status = "connected";
    this.statusListeners.forEach((cb) => cb("connected"));
  }
  disconnect() {
    this.status = "disconnected";
    this.statusListeners.forEach((cb) => cb("disconnected"));
  }
  getStatus() {
    return this.status;
  }
  getSocketId() {
    return "mock-sp-sock";
  }
  on(event: any, handler: any) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(handler);
    return () => {
      this.listeners.get(event)?.delete(handler);
    };
  }
  emit(event: any, data: any) {
    this.emitted.push({ event, data });
  }
  onConnectionChange(callback: (status: ConnectionStatus) => void) {
    this.statusListeners.add(callback);
    return () => {
      this.statusListeners.delete(callback);
    };
  }
  trigger(event: string, data: any) {
    this.listeners.get(event)?.forEach((fn) => fn(data));
  }
}

const sampleRoster: TrainerSummary[] = [
  {
    id: "brock",
    name: "Brock",
    specialtyType: "Rock",
    tier: 1,
    difficultyLabel: "GYM 1 • ROOKIE",
    teamSize: 2,
    tagline: "Rock defense",
  },
  {
    id: "misty",
    name: "Misty",
    specialtyType: "Water",
    tier: 2,
    difficultyLabel: "GYM 2 • NOVICE",
    teamSize: 2,
    tagline: "Water speed",
  },
];

const sampleTeam: PlayerPokemon[] = [
  {
    speciesId: "blastoise",
    name: "Blastoise",
    level: 50,
    types: ["Water"],
    currentHp: 160,
    maxHp: 160,
    status: "NONE",
    statStages: { attack: 0, defense: 0, special: 0, speed: 0, accuracy: 0, evasion: 0 },
    moves: [
      { id: "surf", name: "Surf", type: "Water", currentPp: 15, maxPp: 15, basePower: 95, accuracy: 100 },
    ],
  },
  {
    speciesId: "pikachu",
    name: "Pikachu",
    level: 50,
    types: ["Electric"],
    currentHp: 110,
    maxHp: 110,
    status: "NONE",
    statStages: { attack: 0, defense: 0, special: 0, speed: 0, accuracy: 0, evasion: 0 },
    moves: [
      { id: "thunderbolt", name: "Thunderbolt", type: "Electric", currentPp: 15, maxPp: 15, basePower: 95, accuracy: 100 },
    ],
  },
];

describe("ProgressStore & Single-Player Pokédex Screens", () => {
  beforeEach(() => {
    window.sessionStorage?.clear();
    window.localStorage?.clear();
  });

  it("LocalStorageProgressStore persists beaten trainers without duplicates", () => {
    const store = new LocalStorageProgressStore();
    expect(store.getBeatenTrainers()).toEqual([]);
    expect(store.isBeaten("brock")).toBe(false);

    store.markBeaten("brock");
    store.markBeaten("brock");
    store.markBeaten("misty");

    expect(store.getBeatenTrainers()).toEqual(["brock", "misty"]);
    expect(store.isBeaten("brock")).toBe(true);

    const store2 = new LocalStorageProgressStore(SP_PROGRESS_STORAGE_KEY);
    expect(store2.isBeaten("misty")).toBe(true);

    store2.resetProgress();
    expect(store2.getBeatenTrainers()).toEqual([]);
  });

  it("navigates Home -> TrainerSelect -> PreBattle (reroll/timer/start) -> Result (ProgressStore, Retry, Next Challenge)", async () => {
    const conn = new MockGameConnection();
    const store = new LocalStorageProgressStore();

    render(
      <GameProvider connection={conn} progressStore={store}>
        <ScreenRouter />
      </GameProvider>
    );

    // Home screen: arrow down to SINGLE PLAYER and press Enter
    expect(screen.getByText(/SINGLE PLAYER/i)).toBeInTheDocument();
    act(() => {
      fireEvent.keyDown(window, { key: "ArrowDown" });
    });
    await act(async () => {
      fireEvent.keyDown(window, { key: "Enter" });
    });

    // TrainerSelectScreen requests roster on mount
    expect(screen.getByText("KANTO CHALLENGE")).toBeInTheDocument();
    expect(conn.emitted.some((e) => e.event === ClientEvents.SP_ROSTER_GET)).toBe(true);

    act(() => {
      conn.trigger(ServerEvents.SP_ROSTER, { trainers: sampleRoster });
    });
    expect(screen.getByText(/Brock/)).toBeInTheDocument();
    expect(screen.getByText(/Misty/)).toBeInTheDocument();

    // Select Brock via Enter -> Pre-Battle screen emits sp:prepare
    conn.emitted = [];
    await act(async () => {
      fireEvent.keyDown(window, { key: "Enter" });
    });

    expect(conn.emitted).toContainEqual({
      event: ClientEvents.SP_PREPARE,
      data: { opponentId: "brock", timerEnabled: true, playerName: "Trainer" },
    });

    // Server sends initial preview (2 rerolls left)
    act(() => {
      conn.trigger(ServerEvents.SP_PREVIEW, {
        opponentId: "brock",
        trainer: sampleRoster[0],
        timerEnabled: true,
        team: sampleTeam,
        rerollsRemaining: 2,
      });
    });

    expect(screen.getByText("YOUR GENERATED TEAM (2)")).toBeInTheDocument();
    expect(screen.getByText("REROLLS LEFT: 2/2")).toBeInTheDocument();

    // Pressing Enter right after preview arrives must focus & trigger START BATTLE (not timer toggle)
    conn.emitted = [];
    await act(async () => {
      fireEvent.keyDown(window, { key: "Enter" });
    });
    expect(conn.emitted).toContainEqual({
      event: ClientEvents.SP_START,
      data: { opponentId: "brock", timerEnabled: true },
    });

    // Reroll twice, then button disables at 0/2
    conn.emitted = [];
    fireEvent.click(screen.getByRole("button", { name: /REROLL TEAM/i }));
    expect(conn.emitted).toContainEqual({ event: ClientEvents.SP_REROLL, data: {} });
    act(() => {
      conn.trigger(ServerEvents.SP_PREVIEW, {
        opponentId: "brock",
        trainer: sampleRoster[0],
        timerEnabled: true,
        team: sampleTeam,
        rerollsRemaining: 1,
      });
    });

    fireEvent.click(screen.getByRole("button", { name: /REROLL TEAM/i }));
    act(() => {
      conn.trigger(ServerEvents.SP_PREVIEW, {
        opponentId: "brock",
        trainer: sampleRoster[0],
        timerEnabled: true,
        team: sampleTeam,
        rerollsRemaining: 0,
      });
    });
    expect(screen.getByRole("button", { name: /REROLL TEAM \(0 LEFT\)/i })).toBeDisabled();

    // Toggle 90s timer OFF and click START BATTLE
    fireEvent.click(screen.getByRole("button", { name: /90s TIMER: ON/i }));
    expect(screen.getByRole("button", { name: /90s TIMER: OFF/i })).toBeInTheDocument();

    conn.emitted = [];
    fireEvent.click(screen.getByRole("button", { name: /START BATTLE/i }));
    expect(conn.emitted).toContainEqual({
      event: ClientEvents.SP_START,
      data: { opponentId: "brock", timerEnabled: false },
    });

    // Battle joins and finishes in victory -> Result screen marks Brock beaten and offers Retry & Next Challenge
    act(() => {
      conn.trigger(ServerEvents.ROOM_JOINED, {
        roomCode: "PVE01",
        playerSide: "p1",
        sessionToken: "tok-pve",
        config: { teamSize: 2, timerEnabled: false, turnDurationSeconds: 90, mode: "pve", opponentTrainerId: "brock" },
        mode: "pve",
        trainer: sampleRoster[0],
      });
      conn.trigger(ServerEvents.BATTLE_START, {
        seed: 77,
        playerSide: "p1",
        activeIndex: 0,
        team: sampleTeam,
        opponentPublic: {
          active: {
            speciesId: "onix",
            name: "Onix",
            level: 50,
            types: ["Rock", "Ground"],
            hpPercent: 100,
            status: "NONE",
            statStages: { attack: 0, defense: 0, special: 0, speed: 0, accuracy: 0, evasion: 0 },
            revealedMoves: [],
          },
          totalTeamSize: 2,
          aliveCount: 2,
          faintedCount: 0,
        },
      });
      conn.trigger(ServerEvents.BATTLE_END, {
        winner: "p1",
        reason: "knockout",
        replayLogId: "replay-123",
      });
    });

    expect(screen.getByText("VICTORY!")).toBeInTheDocument();
    expect(store.isBeaten("brock")).toBe(true);

    const retryBtn = screen.getByRole("button", { name: /RETRY CHALLENGE/i });
    const nextBtn = screen.getByRole("button", { name: /NEXT: MISTY/i });
    expect(retryBtn).toBeInTheDocument();
    expect(nextBtn).toBeInTheDocument();

    // Clicking Next Challenge emits ROOM_LEAVE + SP_PREPARE for Misty
    conn.emitted = [];
    fireEvent.click(nextBtn);
    expect(conn.emitted).toContainEqual({ event: ClientEvents.ROOM_LEAVE, data: {} });
    expect(conn.emitted).toContainEqual({
      event: ClientEvents.SP_PREPARE,
      data: { opponentId: "misty", timerEnabled: false, playerName: "Trainer" },
    });
  });
});
