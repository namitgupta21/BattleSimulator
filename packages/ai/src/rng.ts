export interface SeededRng {
  /** Uniform double in [0, 1). */
  nextDouble(): number;
  /** Uniform integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number;
  /** Forks a deterministic child generator mixed with salt. */
  fork(salt: string | number): SeededRng;
}

/**
 * FNV-1a 32-bit string hash for deterministic seed derivation.
 */
export function hashStringToSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Mixes a base numeric seed and a string/number salt into a 32-bit unsigned seed.
 */
export function deriveSeed(baseSeed: number, salt: string | number): number {
  const sHash = typeof salt === "number" ? salt >>> 0 : hashStringToSeed(salt);
  let x = ((baseSeed >>> 0) ^ (sHash + 0x9e3779b9)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

/**
 * Deterministic Mulberry32 PRNG suitable for repeatable AI turns & arena sampling.
 */
export class Mulberry32Rng implements SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }

  nextDouble(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  nextInt(min: number, max: number): number {
    if (min >= max) return min;
    const span = max - min + 1;
    return min + Math.floor(this.nextDouble() * span);
  }

  fork(salt: string | number): SeededRng {
    return new Mulberry32Rng(deriveSeed(this.state, salt));
  }
}

export function createSeededRng(seed: number, salt?: string | number): SeededRng {
  const finalSeed = salt !== undefined ? deriveSeed(seed, salt) : seed >>> 0;
  return new Mulberry32Rng(finalSeed);
}
