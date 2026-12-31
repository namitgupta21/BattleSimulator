import { LANDING_CONFIG } from "./landing/config.js";
import { safeGetSession } from "./state/GameContext.js";

export function isLandingPath(path: string): boolean {
  return path === "/" || path === "/index.html";
}

/**
 * The path to show. A visitor with a battle session in progress is moved from
 * the landing page straight to the game.
 */
export function resolvePath(): string {
  const { pathname, search } = window.location;
  if (isLandingPath(pathname) && safeGetSession()) {
    window.history.replaceState(null, "", LANDING_CONFIG.gameRoute + search);
    return LANDING_CONFIG.gameRoute;
  }
  return pathname;
}
