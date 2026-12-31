import React, { useEffect, useRef, useState } from "react";
import { SpriteUrlResolver } from "../battle/SpriteUrlResolver.js";
import { dexLabel, typeColor, type PokemonCard } from "./cards.js";

const STATS = [
  ["hp", "HP"],
  ["attack", "ATTACK"],
  ["defense", "DEFENSE"],
  ["special", "SPECIAL"],
  ["speed", "SPEED"],
] as const;

interface Props {
  card: PokemonCard;
  reducedMotion: boolean;
  onClose: () => void;
}

export const DetailPanel: React.FC<Props> = ({ card, reducedMotion, onClose }) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [attempt, setAttempt] = useState(0);
  const candidates = SpriteUrlResolver.getBattleSpriteCandidates(card.dex, "front", reducedMotion);
  const primary = typeColor(card.types[0]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="landing-backdrop" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="landing-detail-name"
        className="landing-panel"
        style={{ borderColor: primary }}
        onClick={(e) => e.stopPropagation()}
      >
        <button ref={closeRef} type="button" className="landing-close" aria-label="Close" onClick={onClose}>
          X
        </button>
        <p className="landing-dex">{dexLabel(card.dex)}</p>
        <div className="landing-lcd">
          {attempt < candidates.length ? (
            <img
              className="pixelated"
              src={candidates[attempt]}
              alt={card.name}
              onError={() => setAttempt((n) => n + 1)}
            />
          ) : (
            <span className="landing-missing" style={{ background: primary }}>
              ?
            </span>
          )}
        </div>
        <h2 id="landing-detail-name">{card.name}</h2>
        <div className="landing-types">
          {card.types.map((type) => (
            <span key={type} style={{ background: typeColor(type) }}>
              {type}
            </span>
          ))}
        </div>
        <dl className="landing-stats">
          {STATS.map(([key, label]) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>
                <span className="landing-bar">
                  <span style={{ width: `${Math.min(100, (card.baseStats[key] / 255) * 100)}%`, background: primary }} />
                </span>
                {card.baseStats[key]}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
};
