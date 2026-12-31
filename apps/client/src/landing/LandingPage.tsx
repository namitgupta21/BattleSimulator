import React, { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { LANDING_CONFIG } from "./config.js";
import { POKEMON_CARDS } from "./cards.js";
import { DetailPanel } from "./DetailPanel.js";
import { useFlightControls } from "./useFlightControls.js";
import "./landing.css";

// Loaded on demand so Three.js stays out of the game bundle.
const InfiniteScene = React.lazy(() => import("./InfiniteScene.js"));

/** Keeps a failed scene download or WebGL error from taking down the page. */
class SceneBoundary extends React.Component<
  { onFail: () => void; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function hasWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function matches(query: string): boolean {
  return window.matchMedia?.(query).matches ?? false;
}

function isPhone(): boolean {
  const narrow = window.innerWidth < LANDING_CONFIG.space.mobileMaxWidth;
  const shortTouch =
    matches("(pointer: coarse)") && window.innerHeight < LANDING_CONFIG.space.mobileMaxWidth;
  return narrow || shortTouch;
}

export const LandingPage: React.FC<{ onStart: () => void }> = ({ onStart }) => {
  const [showScene, setShowScene] = useState(hasWebGL);
  const [mobile] = useState(isPhone);
  const [reducedMotion] = useState(() => matches("(prefers-reduced-motion: reduce)"));
  const [selected, setSelected] = useState<number | null>(null);
  const [warping, setWarping] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const panelOpen = selected !== null;
  const input = useFlightControls(stageRef, !panelOpen && !warping);

  const start = useCallback(() => {
    if (!panelOpen) setWarping(true); // repeat presses change nothing
  }, [panelOpen]);

  useEffect(() => {
    if (!warping) return;
    const timer = window.setTimeout(onStart, reducedMotion ? 200 : LANDING_CONFIG.warpMs);
    return () => window.clearTimeout(timer);
  }, [warping, reducedMotion, onStart]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      const target = e.target as HTMLElement | null;
      // Enter on another button (such as Close) keeps its normal meaning.
      if (target?.tagName === "BUTTON" && target !== startRef.current) return;
      e.preventDefault();
      if (!e.repeat) start();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [start]);

  useEffect(() => {
    startRef.current?.focus();
  }, []);

  const closePanel = useCallback(() => {
    setSelected(null);
    startRef.current?.focus();
  }, []);
  const failScene = useCallback(() => setShowScene(false), []);

  return (
    <main className="landing">
      <div ref={stageRef} className="landing-stage" data-testid={showScene ? "landing-scene" : "landing-static"}>
        {showScene && (
          <SceneBoundary onFail={failScene}>
            <Suspense fallback={null}>
              <InfiniteScene
                input={input}
                mobile={mobile}
                reducedMotion={reducedMotion}
                warping={warping}
                onSelect={setSelected}
                onFail={failScene}
              />
            </Suspense>
          </SceneBoundary>
        )}
      </div>

      <div className="landing-cover">
        <div className="landing-shade">
          <h1>{LANDING_CONFIG.title}</h1>
          <button ref={startRef} type="button" className="landing-start" onClick={start}>
            {LANDING_CONFIG.startLabel}
          </button>
        </div>
      </div>

      <footer className="landing-footer">{LANDING_CONFIG.disclaimer}</footer>

      {selected !== null && (
        <DetailPanel
          key={selected}
          card={POKEMON_CARDS[selected]}
          reducedMotion={reducedMotion}
          onClose={closePanel}
        />
      )}

      {warping && !reducedMotion && (
        <div className="landing-flash" style={{ animationDuration: `${LANDING_CONFIG.warpMs}ms` }} />
      )}
    </main>
  );
};
