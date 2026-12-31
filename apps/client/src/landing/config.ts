/** Everything you might want to tune on the landing page. */
export const LANDING_CONFIG = {
  title: "Pokédex Battle Simulator",
  startLabel: "PRESS START",
  disclaimer:
    "Unofficial, non-commercial fan project. Not affiliated with Nintendo, Game Freak or The Pokémon Company.",
  gameRoute: "/play",

  speed: {
    /** Automatic forward flight, in world units per second. */
    drift: 1.6,
    reducedMotionDrift: 0.4,
    /** Acceleration from keys, drag and scroll. */
    keys: 22,
    drag: 0.06,
    wheel: 0.02,
    pinch: 0.12,
    /** Higher values stop sooner after input ends. */
    damping: 2.6,
    max: 30,
  },

  space: {
    cardsPerChunk: 4,
    /**
     * chunkSize: smaller is denser. radius: chunks either side (x, y). ahead: chunks
     * in view. spare: keep one extra layer in the flight direction. fov: lens angle.
     */
    desktop: { chunkSize: 18, radius: 1, ahead: 2, spare: true, fov: 60, particles: 420 },
    mobile: { chunkSize: 15, radius: 1, ahead: 2, spare: false, fov: 76, particles: 140 },
    /** Phones are anything narrower than this. */
    mobileMaxWidth: 768,
    maxPixelRatio: 1.5,
  },

  fog: {
    /** Distance at which cards have faded out completely. Capped at each device's chunkSize * ahead. */
    distance: 36,
    /** Fraction of that distance where fading starts. */
    fadeStart: 0.6,
    /** Cards fade out between these distances in front of the camera. */
    nearStart: 7,
    nearEnd: 3,
  },

  warpMs: 1500,
  themeSeconds: 20,
  themeBlendSeconds: 4,

  colors: {
    cardFace: "#0f172a",
    cardScreen: "#9bbc0f",
    cardInk: "#0f380f",
    cardText: "#f8fafc",
    themes: [
      { name: "forest", background: "#06190f", particle: "#86efac" },
      { name: "ocean", background: "#04152b", particle: "#67e8f9" },
      { name: "volcano", background: "#220a06", particle: "#fb923c" },
      { name: "power plant", background: "#1b1703", particle: "#fde047" },
      { name: "ice cave", background: "#0a1a24", particle: "#e0f2fe" },
      { name: "night sky", background: "#070718", particle: "#c4b5fd" },
    ],
  },
};
