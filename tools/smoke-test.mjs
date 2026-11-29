#!/usr/bin/env node
/**
 * Smoke Test for Production Server Container
 * Verifies that:
 * 1. /healthz returns 200 OK with expected version and uptime
 * 2. Two Socket.IO clients can create/join a PvP room, battle 1 turn, forfeit,
 *    and fetch the finished replay via /replay/:battleId
 * 3. A Single-Player (PvE) client can fetch roster, sp:prepare, sp:start against Brock,
 *    resolve a turn with BotParticipant, conclude, and fetch the PvE replay via /replay/:battleId
 */

import { io } from "socket.io-client";

const SERVER_URL = process.env.SERVER_URL || "http://127.0.0.1:3000";
const EXPECTED_SHA = process.env.EXPECTED_SHA || "";

async function verifyReplay(battleId) {
  const replayRes = await fetch(`${SERVER_URL}/replay/${battleId}`);
  if (!replayRes.ok) {
    throw new Error(`/replay/${battleId} failed with status ${replayRes.status}`);
  }
  const replayData = await replayRes.json();
  if (replayData.id !== battleId || !replayData.endedAt) {
    throw new Error("Invalid or incomplete replay data");
  }
}

async function runPvpSmokeTest() {
  console.log("[Smoke Test] Connecting PvP Socket.IO test clients...");

  const p1 = io(SERVER_URL, { transports: ["websocket", "polling"], timeout: 5000 });
  const p2 = io(SERVER_URL, { transports: ["websocket", "polling"], timeout: 5000 });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timeout waiting for PvP battle")), 15000);

    let roomCode = "";
    let battleEnding = false;

    p1.on("connect", () => {
      console.log("[Smoke Test] PvP P1 connected, creating room...");
      p1.emit("room:create", { playerName: "SmokeP1", teamSize: 3, timerEnabled: false });
    });

    p1.on("room:joined", (data) => {
      console.log(`[Smoke Test] PvP room created: ${data.roomCode}. Readying P1 and joining P2...`);
      roomCode = data.roomCode;
      p1.emit("player:ready", { ready: true });
      p2.emit("room:join", { roomCode, playerName: "SmokeP2" });
    });

    p2.on("room:joined", () => {
      console.log("[Smoke Test] PvP P2 joined room. Readying P2...");
      p2.emit("player:ready", { ready: true });
    });

    p1.on("battle:start", () => {
      console.log("[Smoke Test] PvP battle started!");
    });

    p1.on("turn:prompt", (prompt) => {
      if (!battleEnding && prompt.legalActions && prompt.legalActions.length > 0) {
        const act = prompt.legalActions[0];
        if (prompt.phase === "ActionSelection") {
          p1.emit("battle:action", { action: act });
        } else {
          p1.emit("battle:switch", { index: act.index });
        }
      }
    });

    p2.on("turn:prompt", (prompt) => {
      if (!battleEnding && prompt.legalActions && prompt.legalActions.length > 0) {
        const act = prompt.legalActions[0];
        if (prompt.phase === "ActionSelection") {
          p2.emit("battle:action", { action: act });
        } else {
          p2.emit("battle:switch", { index: act.index });
        }
      }
    });

    p1.on("turn:result", () => {
      if (!battleEnding) {
        battleEnding = true;
        console.log("[Smoke Test] PvP turn resolved! Forfeiting match to conclude and record...");
        p1.emit("battle:forfeit", {});
      }
    });

    p1.on("battle:end", async (endData) => {
      const battleId = endData.replayLogId;
      console.log(`[Smoke Test] PvP battle concluded. Replay log ID: ${battleId}`);

      try {
        await verifyReplay(battleId);
        console.log("[Smoke Test] PvP replay verified!");
        clearTimeout(timer);
        p1.disconnect();
        p2.disconnect();
        resolve(true);
      } catch (err) {
        clearTimeout(timer);
        p1.disconnect();
        p2.disconnect();
        reject(err);
      }
    });

    p1.on("connect_error", (err) => {
      clearTimeout(timer);
      p1.disconnect();
      p2.disconnect();
      reject(new Error(`PvP P1 connect_error: ${err.message}`));
    });

    p2.on("connect_error", (err) => {
      clearTimeout(timer);
      p1.disconnect();
      p2.disconnect();
      reject(new Error(`PvP P2 connect_error: ${err.message}`));
    });

    p1.on("error", (err) => {
      if (battleEnding) return;
      clearTimeout(timer);
      p1.disconnect();
      p2.disconnect();
      reject(new Error(`PvP P1 protocol error: ${JSON.stringify(err)}`));
    });
  });
}

async function runSinglePlayerSmokeTest() {
  console.log("[Smoke Test] Connecting Single-Player (PvE) Socket.IO client...");
  const sp = io(SERVER_URL, { transports: ["websocket", "polling"], timeout: 5000 });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timeout waiting for PvE battle")), 20000);
    let battleEnding = false;

    sp.on("connect", () => {
      console.log("[Smoke Test] PvE client connected, fetching trainer roster...");
      sp.emit("sp:roster_get", {});
    });

    sp.on("sp:roster", (rosterPayload) => {
      if (!rosterPayload || !Array.isArray(rosterPayload.trainers) || rosterPayload.trainers.length !== 13) {
        clearTimeout(timer);
        sp.disconnect();
        reject(new Error(`Expected 13 trainers in sp:roster, got ${JSON.stringify(rosterPayload)}`));
        return;
      }
      console.log(`[Smoke Test] Received ${rosterPayload.trainers.length} trainers; preparing match vs Brock...`);
      sp.emit("sp:prepare", { opponentId: "brock", timerEnabled: false, playerName: "SmokeSp" });
    });

    sp.on("sp:preview", (preview) => {
      if (!preview || !Array.isArray(preview.team) || preview.team.length !== 2) {
        clearTimeout(timer);
        sp.disconnect();
        reject(new Error(`Invalid sp:preview team: ${JSON.stringify(preview)}`));
        return;
      }
      console.log("[Smoke Test] Prepared SP preview team; starting battle vs Brock...");
      sp.emit("sp:start", { opponentId: "brock", timerEnabled: false });
    });

    sp.on("room:joined", (joined) => {
      if (joined.mode !== "pve" || joined.trainer?.id !== "brock") {
        clearTimeout(timer);
        sp.disconnect();
        reject(new Error(`Expected PvE Brock room, got ${JSON.stringify(joined)}`));
      }
    });

    sp.on("turn:prompt", (prompt) => {
      if (!battleEnding && prompt.legalActions && prompt.legalActions.length > 0) {
        const act = prompt.legalActions[0];
        if (prompt.phase === "ActionSelection") {
          sp.emit("battle:action", { action: act });
        } else {
          sp.emit("battle:switch", { index: act.index });
        }
      }
    });

    sp.on("turn:result", () => {
      if (!battleEnding) {
        battleEnding = true;
        console.log("[Smoke Test] PvE turn 1 resolved (BotParticipant responded)! Forfeiting to verify replay...");
        sp.emit("battle:forfeit", {});
      }
    });

    sp.on("battle:end", async (endData) => {
      const battleId = endData.replayLogId;
      console.log(`[Smoke Test] PvE battle concluded. Replay log ID: ${battleId}`);

      try {
        await verifyReplay(battleId);
        console.log("[Smoke Test] PvE replay verified!");
        clearTimeout(timer);
        sp.disconnect();
        resolve(true);
      } catch (err) {
        clearTimeout(timer);
        sp.disconnect();
        reject(err);
      }
    });

    sp.on("connect_error", (err) => {
      clearTimeout(timer);
      sp.disconnect();
      reject(new Error(`PvE connect_error: ${err.message}`));
    });

    sp.on("error", (err) => {
      if (battleEnding) return;
      clearTimeout(timer);
      sp.disconnect();
      reject(new Error(`PvE protocol error: ${JSON.stringify(err)}`));
    });
  });
}

async function runSmokeTest() {
  console.log(`[Smoke Test] Checking ${SERVER_URL}...`);

  const healthRes = await fetch(`${SERVER_URL}/healthz`);
  if (!healthRes.ok) {
    throw new Error(`/healthz returned HTTP ${healthRes.status}`);
  }
  const healthData = await healthRes.json();
  console.log("[Smoke Test] /healthz response:", healthData);
  if (healthData.status !== "ok") {
    throw new Error(`/healthz status is not 'ok': ${JSON.stringify(healthData)}`);
  }
  if (EXPECTED_SHA && healthData.version !== EXPECTED_SHA) {
    throw new Error(`Expected version ${EXPECTED_SHA}, received ${healthData.version}`);
  }

  await runPvpSmokeTest();
  await runSinglePlayerSmokeTest();

  console.log("\n============================================================");
  console.log("  SMOKE TEST SUCCEEDED: PvP + PvE READY FOR REGISTRY        ");
  console.log("============================================================\n");
}

runSmokeTest().catch((err) => {
  console.error("\n[Smoke Test FAILED]:", err.message);
  process.exit(1);
});
