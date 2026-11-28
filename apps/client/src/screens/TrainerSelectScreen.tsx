import React, { useEffect } from "react";
import { ClientEvents, type TrainerSummary } from "@pokemon/protocol";
import { useGame } from "../state/GameContext.js";
import { useMenuNavigation } from "../navigation/useMenuNavigation.js";
import { useRegisterNav } from "../navigation/NavigationContext.js";
import { getTypeStyle } from "../battle/typeColors.js";

export const TrainerSelectScreen: React.FC = () => {
  const { state, dispatch, connection, progressStore } = useGame();
  const trainers = state.singlePlayer.roster;
  const beatenSet = new Set(progressStore.getBeatenTrainers());

  useEffect(() => {
    if (trainers.length === 0) {
      const requestRoster = async () => {
        try {
          if (connection.getStatus() !== "connected") {
            await connection.connect();
          }
          connection.emit(ClientEvents.SP_ROSTER_GET, {});
        } catch {
          dispatch({
            type: "ERROR_RECEIVED",
            payload: { code: "ERR_CONNECTION", message: "Unable to load trainer roster" },
          });
        }
      };
      void requestRoster();
    }
  }, [trainers.length, connection, dispatch]);

  const handleSelectTrainer = async (trainer: TrainerSummary) => {
    dispatch({ type: "SELECT_SP_TRAINER", trainerId: trainer.id });
    dispatch({ type: "SET_SCREEN", screen: "sp-prebattle" });

    try {
      if (connection.getStatus() !== "connected") {
        await connection.connect();
      }
      connection.emit(ClientEvents.SP_PREPARE, {
        opponentId: trainer.id,
        timerEnabled: state.singlePlayer.timerEnabled,
        playerName: state.playerName || "Trainer",
      });
    } catch {
      dispatch({
        type: "ERROR_RECEIVED",
        payload: { code: "ERR_CONNECTION", message: "Failed to prepare battle preview" },
      });
    }
  };

  const menu = useMenuNavigation({
    itemCount: Math.max(1, trainers.length),
    columns: 1,
    initialIndex: Math.max(
      0,
      trainers.findIndex((t) => t.id === state.singlePlayer.selectedTrainerId)
    ),
    onSelect: (idx) => {
      const picked = trainers[idx];
      if (picked) void handleSelectTrainer(picked);
    },
  });

  useRegisterNav(
    {
      onUp: menu.moveUp,
      onDown: menu.moveDown,
      onEnter: menu.select,
      onBack: () => dispatch({ type: "SET_SCREEN", screen: "home" }),
    },
    [menu.moveUp, menu.moveDown, menu.select, dispatch]
  );

  return (
    <div className="flex flex-col w-full h-full p-2 select-none text-slate-900 min-h-0">
      <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-slate-900/40 flex-shrink-0">
        <div>
          <h2 className="text-[10px] sm:text-xs font-bold tracking-wider uppercase text-slate-950">
            KANTO CHALLENGE
          </h2>
          <p className="text-[8px] font-mono text-slate-800">
            Select an opponent ({beatenSet.size}/{trainers.length || 13} beaten)
          </p>
        </div>
        <button
          type="button"
          onClick={() => dispatch({ type: "SET_SCREEN", screen: "home" })}
          className="px-2 py-1 rounded bg-slate-900/60 hover:bg-slate-900 text-slate-900 hover:text-white text-[8px] font-bold"
        >
          ◀ BACK [B]
        </button>
      </div>

      {state.ui.errorMessage && (
        <div className="p-1.5 mb-1.5 rounded bg-red-900/90 text-white text-[8px] border border-red-700 flex items-center justify-between flex-shrink-0">
          <span>{state.ui.errorMessage}</span>
          <button
            type="button"
            onClick={() => dispatch({ type: "CLEAR_ERROR" })}
            className="font-bold px-1"
          >
            ✕
          </button>
        </div>
      )}

      {trainers.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-[9px] font-mono text-slate-800 animate-pulse">
          Loading Kanto League roster...
        </div>
      ) : (
        <div
          role="listbox"
          aria-label="Trainer opponents"
          className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5"
        >
          {trainers.map((trainer, idx) => {
            const selected = menu.selectedIndex === idx;
            const beaten = beatenSet.has(trainer.id);
            const style = getTypeStyle(trainer.specialtyType);
            const tokenChar = trainer.specialtyType.slice(0, 1).toUpperCase();

            return (
              <button
                key={trainer.id}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  menu.setSelectedIndex(idx);
                  void handleSelectTrainer(trainer);
                }}
                className={`w-full flex items-center justify-between gap-2 p-2 rounded-lg border-2 text-left transition-all cursor-pointer ${
                  selected
                    ? "bg-slate-900 text-white border-slate-950 ring-2 ring-emerald-400 shadow"
                    : "bg-slate-900/20 text-slate-950 border-slate-900/40 hover:bg-slate-900/35"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    aria-hidden="true"
                    className={`inline-flex items-center justify-center w-7 h-7 rounded-full border-2 font-bold text-[10px] flex-shrink-0 ${style.bg} ${style.border} ${
                      selected ? "text-white" : style.text
                    }`}
                  >
                    {tokenChar}
                  </span>
                  <div className="flex flex-col min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-[10px] truncate">
                        {selected ? "▶ " : ""}
                        {trainer.name}
                      </span>
                      <span
                        className={`px-1 py-0.2 rounded text-[7px] font-bold uppercase border ${style.bg} ${style.border} ${
                          selected ? "text-white" : style.text
                        }`}
                      >
                        {trainer.specialtyType}
                      </span>
                    </div>
                    <span className={`text-[7px] font-mono truncate ${selected ? "text-slate-300" : "text-slate-800"}`}>
                      {trainer.difficultyLabel} • {trainer.teamSize}v{trainer.teamSize}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col items-end flex-shrink-0">
                  {beaten ? (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[7px] font-bold">
                      ✓ BEATEN
                    </span>
                  ) : (
                    <span className={`text-[7px] font-mono ${selected ? "text-cyan-300" : "text-slate-700"}`}>
                      READY
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
