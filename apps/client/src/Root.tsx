import React, { useCallback, useEffect, useState } from "react";
import App from "./App.js";
import { LANDING_CONFIG } from "./landing/config.js";
import { LandingPage } from "./landing/LandingPage.js";
import { isLandingPath, resolvePath } from "./routing.js";

/**
 * Two routes: the landing page at "/" and the game everywhere else.
 * An account header or sign-in gate can wrap these later.
 */
export const Root: React.FC = () => {
  const [path, setPath] = useState(resolvePath);

  useEffect(() => {
    const onPopState = () => {
      const next = resolvePath();
      // Leaving the game reloads, so its server connection is closed cleanly.
      if (isLandingPath(next) && !isLandingPath(path)) window.location.reload();
      else setPath(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [path]);

  const startGame = useCallback(() => {
    window.history.pushState(null, "", LANDING_CONFIG.gameRoute + window.location.search);
    setPath(LANDING_CONFIG.gameRoute);
  }, []);

  return isLandingPath(path) ? <LandingPage onStart={startGame} /> : <App />;
};
