import React, { useEffect, useState } from "react";
import { ClientEvents } from "@pokemon/protocol";
import { useGame, safeRemoveSession } from "../state/GameContext.js";
import { useMenuNavigation } from "../navigation/useMenuNavigation.js";
import { useRegisterNav } from "../navigation/NavigationContext.js";

export const ResultScreen: React.FC = () => {
  const { state, dispatch, connection, progressStore } = useGame();
  const [copied, setCopied] = useState(false);

  const mySide = state.room.playerSide;
  const isWinner = state.battle.winner === mySide;
  const isDraw = state.battle.winner === "draw";
  const isPve = state.room.config?.mode === "pve";
  const trainerId = state.room.config?.opponentTrainerId ?? state.singlePlayer.activeTrainer?.id;
  const roster = state.singlePlayer.roster;

  const currentTrainerIdx = trainerId ? roster.findIndex((t) => t.id === trainerId) : -1;
  const nextTrainer =
    currentTrainerIdx !== -1 && currentTrainerIdx + 1 < roster.length
      ? roster[currentTrainerIdx + 1]
      : null;

  useEffect(() => {
    if (isPve && isWinner && trainerId) {
      progressStore.markBeaten(trainerId);
    }
  }, [isPve, isWinner, trainerId, progressStore]);

  const leaveCurrentRoom = () => {
    try {
      connection.emit(ClientEvents.ROOM_LEAVE, {});
    } catch {}
    safeRemoveSession();
  };

  const handleReturnHome = () => {
    leaveCurrentRoom();
    dispatch({ type: "RESET_BATTLE" });
  };

  const handleChallengeTrainer = (targetTrainerId: string) => {
    leaveCurrentRoom();
    dispatch({ type: "RESET_BATTLE" });
    dispatch({ type: "SELECT_SP_TRAINER", trainerId: targetTrainerId });
    dispatch({ type: "SET_SCREEN", screen: "sp-prebattle" });
    connection.emit(ClientEvents.SP_PREPARE, {
      opponentId: targetTrainerId,
      timerEnabled: state.singlePlayer.timerEnabled,
      playerName: state.playerName || "Trainer",
    });
  };

  const pveItemCount = isPve && trainerId ? (nextTrainer ? 3 : 2) : 1;
  const menu = useMenuNavigation({
    itemCount: pveItemCount,
    columns: 1,
    onSelect: (idx) => {
      if (!isPve || !trainerId) {
        handleReturnHome();
        return;
      }
      if (idx === 0) handleChallengeTrainer(trainerId);
      else if (idx === 1 && nextTrainer) handleChallengeTrainer(nextTrainer.id);
      else handleReturnHome();
    },
  });

  useRegisterNav({
    onUp: menu.moveUp,
    onDown: menu.moveDown,
    onEnter: menu.select,
    onBack: handleReturnHome,
  }, [menu.moveUp, menu.moveDown, menu.select, trainerId, nextTrainer?.id, isPve]);

  const handleCopyReplay = async () => {
    if (state.battle.replayLogId) {
      try {
        await navigator.clipboard.writeText(state.battle.replayLogId);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        // Fallback
      }
    }
  };

  return (
    <div className="flex flex-col justify-between items-center w-full h-full p-2 text-center select-none text-slate-900">
      {/* Outcome Title Banner */}
      <div className="flex flex-col items-center py-2">
        <div className="text-2xl sm:text-3xl mb-1">
          {isWinner ? "🏆" : isDraw ? "🤝" : "💀"}
        </div>
        <h1
          className={`text-sm sm:text-base font-bold tracking-widest uppercase drop-shadow-sm ${
            isWinner
              ? "text-emerald-800"
              : isDraw
              ? "text-amber-800"
              : "text-red-800"
          }`}
        >
          {isWinner ? "VICTORY!" : isDraw ? "DRAW MATCH!" : "DEFEAT!"}
        </h1>
        <p className="text-[9px] text-slate-800 font-mono mt-1">
          Reason: {state.battle.endReason?.toUpperCase() || "MATCH ENDED"}
        </p>
      </div>

      {/* Replay ID Info Box */}
      {state.battle.replayLogId && (
        <div className="flex flex-col items-center gap-1.5 p-2 rounded bg-slate-900/60 border border-slate-900 text-slate-100 w-full max-w-xs shadow">
          <span className="text-[8px] text-slate-400 font-mono tracking-wider">
            REPLAY LOG ID
          </span>
          <span className="text-[8px] font-mono text-cyan-300 break-all select-all">
            {state.battle.replayLogId}
          </span>
          <button
            type="button"
            onClick={handleCopyReplay}
            className="px-2 py-0.5 text-[8px] rounded bg-cyan-700 hover:bg-cyan-600 font-bold active:scale-95"
          >
            {copied ? "COPIED ID!" : "COPY REPLAY ID"}
          </button>
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-col gap-1.5 w-full max-w-xs pt-2">
        {isPve && trainerId && (
          <button
            type="button"
            onClick={() => handleChallengeTrainer(trainerId)}
            className={`w-full py-2 rounded-lg border-2 border-slate-950 font-bold text-[10px] shadow active:scale-95 transition-all ${
              menu.selectedIndex === 0
                ? "bg-amber-600 text-white ring-2 ring-amber-300"
                : "bg-amber-700 hover:bg-amber-600 text-white"
            }`}
          >
            {menu.selectedIndex === 0 ? "▶ RETRY CHALLENGE" : "RETRY CHALLENGE"}
          </button>
        )}

        {isPve && nextTrainer && (
          <button
            type="button"
            onClick={() => handleChallengeTrainer(nextTrainer.id)}
            className={`w-full py-2 rounded-lg border-2 border-slate-950 font-bold text-[10px] shadow active:scale-95 transition-all ${
              menu.selectedIndex === 1
                ? "bg-cyan-600 text-white ring-2 ring-cyan-300"
                : "bg-cyan-700 hover:bg-cyan-600 text-white"
            }`}
          >
            {menu.selectedIndex === 1 ? `▶ NEXT: ${nextTrainer.name.toUpperCase()}` : `NEXT: ${nextTrainer.name.toUpperCase()}`}
          </button>
        )}

        <button
          type="button"
          onClick={handleReturnHome}
          className={`w-full py-2 rounded-lg border-2 border-slate-950 font-bold text-[10px] shadow active:scale-95 transition-all ${
            (!isPve && menu.selectedIndex === 0) ||
            (isPve && menu.selectedIndex === pveItemCount - 1)
              ? "bg-emerald-600 text-white ring-2 ring-emerald-400"
              : "bg-emerald-700 hover:bg-emerald-600 text-white"
          }`}
        >
          RETURN TO HOME
        </button>
      </div>
    </div>
  );
};
