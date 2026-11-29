import React, { useEffect, useRef } from "react";
import { ClientEvents } from "@pokemon/protocol";
import { useGame } from "../state/GameContext.js";
import { useMenuNavigation } from "../navigation/useMenuNavigation.js";
import { useRegisterNav } from "../navigation/NavigationContext.js";
import { getTypeStyle } from "../battle/typeColors.js";
import { PartyIcon } from "../battle/PartyIcon.js";

export const SinglePlayerPreBattleScreen: React.FC = () => {
  const { state, dispatch, connection, progressStore } = useGame();
  const { roster, selectedTrainerId, preview, timerEnabled, rerollPending } = state.singlePlayer;

  const trainer =
    preview?.trainer ??
    roster.find((t) => t.id === selectedTrainerId) ??
    roster[0];

  const rerollsRemaining = preview?.rerollsRemaining ?? 2;
  const canStart = Boolean(trainer && preview && preview.opponentId === trainer.id);
  const canReroll = Boolean(canStart && rerollsRemaining > 0 && !rerollPending);

  const handleStartBattle = () => {
    if (!trainer || !canStart) return;
    connection.emit(ClientEvents.SP_START, {
      opponentId: trainer.id,
      timerEnabled,
    });
  };

  const handleReroll = () => {
    if (!canReroll) return;
    dispatch({ type: "SP_REROLL_PENDING", pending: true });
    connection.emit(ClientEvents.SP_REROLL, {});
  };

  const handleToggleTimer = () => {
    dispatch({ type: "SET_SP_TIMER", timerEnabled: !timerEnabled });
  };

  const handleBack = () => {
    dispatch({ type: "SP_CLEAR_PREVIEW" });
    dispatch({ type: "SET_SCREEN", screen: "sp-select" });
  };

  const menu = useMenuNavigation({
    itemCount: 3, // 0: Start Battle, 1: Reroll Team, 2: Toggle Timer
    columns: 1,
    disabledIndices: [
      ...(canStart ? [] : [0]),
      ...(canReroll ? [] : [1]),
    ],
    onSelect: (idx) => {
      if (idx === 0) handleStartBattle();
      else if (idx === 1) handleReroll();
      else if (idx === 2) handleToggleTimer();
    },
  });

  // Ensure initial focus lands on START BATTLE (0) as soon as sp:preview finishes loading
  const prevCanStartRef = useRef(false);
  useEffect(() => {
    if (!prevCanStartRef.current && canStart) {
      menu.setSelectedIndex(0);
    }
    prevCanStartRef.current = canStart;
  }, [canStart, menu.setSelectedIndex]);

  useRegisterNav(
    {
      onUp: menu.moveUp,
      onDown: menu.moveDown,
      onEnter: menu.select,
      onBack: handleBack,
    },
    [menu.moveUp, menu.moveDown, menu.select, trainer?.id, canStart, canReroll, timerEnabled]
  );

  if (!trainer) {
    return (
      <div className="flex flex-col items-center justify-center w-full h-full p-2 text-[9px] font-mono">
        <p>No trainer selected.</p>
        <button type="button" onClick={handleBack} className="mt-2 px-3 py-1 bg-slate-900 text-white rounded">
          BACK
        </button>
      </div>
    );
  }

  const style = getTypeStyle(trainer.specialtyType);
  const beaten = progressStore.isBeaten(trainer.id);

  return (
    <div className="flex flex-col justify-between w-full h-full p-2 select-none text-slate-900 min-h-0">
      {/* Header */}
      <div className="flex items-center justify-between p-2 rounded-lg bg-slate-950 text-white border-2 border-slate-900 shadow flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span
            aria-hidden="true"
            className={`inline-flex items-center justify-center w-8 h-8 rounded-full border-2 font-bold text-xs flex-shrink-0 ${style.bg} ${style.border} text-white`}
          >
            {trainer.specialtyType.slice(0, 1).toUpperCase()}
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-xs truncate">{trainer.name}</span>
              <span className={`px-1 rounded text-[7px] font-bold uppercase border ${style.bg} ${style.border} text-white`}>
                {trainer.specialtyType}
              </span>
              {beaten && (
                <span className="px-1 rounded bg-emerald-600 text-[7px] font-bold">✓</span>
              )}
            </div>
            <p className="text-[8px] font-mono text-slate-300 truncate">
              {trainer.difficultyLabel} • {trainer.teamSize}v{trainer.teamSize} (Lv.50)
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleBack}
          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[8px] font-bold flex-shrink-0"
        >
          ◀ BACK
        </button>
      </div>

      {state.ui.errorMessage && (
        <div className="p-1.5 my-1 rounded bg-red-900/90 text-white text-[8px] border border-red-700 flex items-center justify-between flex-shrink-0">
          <span>{state.ui.errorMessage}</span>
          <button type="button" onClick={() => dispatch({ type: "CLEAR_ERROR" })} className="px-1 font-bold">
            ✕
          </button>
        </div>
      )}

      {/* Random Seeded Team Preview */}
      <div className="flex flex-col gap-1.5 my-1.5 p-2 rounded-lg bg-slate-900/20 border border-slate-900/40 flex-1 min-h-0 overflow-y-auto">
        <div className="flex items-center justify-between text-[8px] font-mono text-slate-900 font-bold">
          <span>YOUR GENERATED TEAM ({trainer.teamSize})</span>
          <span>REROLLS LEFT: {rerollsRemaining}/2</span>
        </div>

        {!preview ? (
          <div className="flex-1 flex items-center justify-center text-[9px] font-mono animate-pulse">
            Generating battle team...
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {preview.team.map((mon, i) => (
              <div
                key={`${mon.speciesId}-${i}`}
                className="flex items-center gap-1.5 p-1.5 rounded bg-slate-950/85 text-white border border-slate-800"
              >
                <PartyIcon
                  speciesId={mon.speciesId}
                  name={mon.name}
                  level={mon.level}
                  currentHp={mon.currentHp}
                  maxHp={mon.maxHp}
                  status={mon.status}
                  types={mon.types}
                  isActive={false}
                  size="sm"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between text-[8px] font-bold">
                    <span className="truncate uppercase">{mon.name}</span>
                    <span className="text-slate-400">Lv.{mon.level}</span>
                  </div>
                  <div className="text-[7px] text-cyan-300 font-mono truncate">
                    {mon.types.join("/") || "Gen 1"} • {mon.maxHp} HP
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Action Buttons */}
      <div className="flex flex-col gap-1.5 flex-shrink-0">
        <button
          type="button"
          disabled={!canStart}
          onClick={handleStartBattle}
          className={`w-full py-2 rounded-lg border-2 border-slate-950 font-bold text-[10px] transition-all cursor-pointer disabled:opacity-40 ${
            menu.selectedIndex === 0
              ? "bg-emerald-600 text-white ring-2 ring-emerald-400 shadow"
              : "bg-emerald-700 text-white hover:bg-emerald-600"
          }`}
        >
          {menu.selectedIndex === 0 ? "▶ START BATTLE" : "START BATTLE"}
        </button>

        <div className="flex gap-1.5">
          <button
            type="button"
            disabled={!canReroll}
            onClick={handleReroll}
            className={`flex-1 py-1.5 rounded border-2 border-slate-950 font-bold text-[8px] transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              menu.selectedIndex === 1
                ? "bg-cyan-600 text-white ring-2 ring-cyan-400"
                : "bg-slate-900/80 text-slate-100 hover:bg-slate-800"
            }`}
          >
            {rerollPending ? "REROLLING..." : `REROLL TEAM (${rerollsRemaining} LEFT)`}
          </button>

          <button
            type="button"
            onClick={handleToggleTimer}
            className={`flex-1 py-1.5 rounded border-2 border-slate-950 font-bold text-[8px] transition-all cursor-pointer ${
              menu.selectedIndex === 2
                ? "bg-amber-600 text-white ring-2 ring-amber-300"
                : timerEnabled
                ? "bg-cyan-700 text-white"
                : "bg-slate-900/80 text-slate-200"
            }`}
          >
            90s TIMER: {timerEnabled ? "ON" : "OFF"}
          </button>
        </div>
      </div>
    </div>
  );
};
