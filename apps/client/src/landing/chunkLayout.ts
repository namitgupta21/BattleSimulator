/** Pure maths for the endless space: seeded chunk layouts and the fixed card pool. */

export interface CardPlacement {
  species: number;
  position: [number, number, number];
  rotation: [number, number, number];
  size: number;
}

export interface ChunkWindow {
  /** Chunks either side of the camera on x and y. */
  radius: number;
  /** Chunks ahead of the camera (towards -z). */
  ahead: number;
  /** Keep one extra layer on the side the camera is flying towards. */
  spare: boolean;
}

export function chunkKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

export function parseChunkKey(key: string): [number, number, number] {
  const [cx, cy, cz] = key.split(",").map(Number);
  return [cx, cy, cz];
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  }
  return hash >>> 0;
}

/** Small seeded random number generator (mulberry32). */
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The cards of one chunk. The same coordinates always give the same result,
 * and no species appears twice. Cards start in different quarters of the chunk
 * so they rarely overlap.
 */
export function layoutChunk(
  cx: number,
  cy: number,
  cz: number,
  speciesCount: number,
  chunkSize: number,
  count: number
): CardPlacement[] {
  const random = createRandom(hashString(chunkKey(cx, cy, cz)));
  const used = new Set<number>();
  const cards: CardPlacement[] = [];

  for (let i = 0; i < Math.min(count, speciesCount); i++) {
    let species = Math.floor(random() * speciesCount);
    while (used.has(species)) species = (species + 1) % speciesCount;
    used.add(species);

    const qx = i % 2;
    const qy = Math.floor(i / 2) % 2;
    cards.push({
      species,
      position: [
        (cx + (qx + 0.15 + random() * 0.7) / 2) * chunkSize,
        (cy + (qy + 0.15 + random() * 0.7) / 2) * chunkSize,
        (cz + random()) * chunkSize,
      ],
      rotation: [(random() - 0.5) * 0.3, (random() - 0.5) * 0.5, (random() - 0.5) * 0.3],
      size: 2.6 + random() * 1.8,
    });
  }
  return cards;
}

/**
 * The chunks that should exist around the camera chunk: everything in view,
 * plus an optional spare layer that moves to whichever side the camera is
 * flying towards, so the total never changes. direction is -1 when flying
 * forward and 1 when flying backward.
 */
export function neededChunks(
  cx: number,
  cy: number,
  cz: number,
  { radius, ahead, spare }: ChunkWindow,
  direction: -1 | 1
): string[] {
  const first = spare && direction === -1 ? -(ahead + 1) : -ahead;
  const last = first + ahead + (spare ? 1 : 0);
  const keys: string[] = [];
  for (let dz = first; dz <= last; dz++) {
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        keys.push(chunkKey(cx + dx, cy + dy, cz + dz));
      }
    }
  }
  return keys;
}

/**
 * Moves the fixed set of pool blocks onto the needed chunks. Blocks already
 * showing a needed chunk stay put; the rest are reused for the new chunks.
 */
export function reassignBlocks(blocks: (string | null)[], needed: string[]): (string | null)[] {
  const missing = new Set(needed);
  const next = blocks.map((key) => (key !== null && missing.delete(key) ? key : null));
  const incoming = missing.values();
  return next.map((key) => key ?? incoming.next().value ?? null);
}
