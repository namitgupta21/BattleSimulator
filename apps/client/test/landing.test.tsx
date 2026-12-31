import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { layoutChunk, neededChunks, reassignBlocks } from "../src/landing/chunkLayout.js";
import { POKEMON_CARDS, typeColor } from "../src/landing/cards.js";
import { LandingPage } from "../src/landing/LandingPage.js";

const desktopWindow = { radius: 1, ahead: 2, spare: true };
const phoneWindow = { radius: 1, ahead: 2, spare: false };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("chunk layout", () => {
  it("gives the same layout for the same coordinates", () => {
    expect(layoutChunk(3, -2, -40, 150, 18, 4)).toEqual(layoutChunk(3, -2, -40, 150, 18, 4));
    expect(layoutChunk(3, -2, -40, 150, 18, 4)).not.toEqual(layoutChunk(3, -2, -41, 150, 18, 4));
  });

  it("never repeats a species within a chunk and stays inside it", () => {
    for (let x = -5; x <= 5; x++) {
      for (let z = -20; z <= 20; z++) {
        const cards = layoutChunk(x, 1, z, 150, 18, 4);
        expect(new Set(cards.map((c) => c.species)).size).toBe(4);
        for (const { position } of cards) {
          expect(position.map((p) => Math.floor(p / 18))).toEqual([x, 1, z]);
        }
      }
    }
    // With only as many species as cards, all must be used.
    expect(new Set(layoutChunk(0, 0, 0, 4, 18, 4).map((c) => c.species)).size).toBe(4);
  });
});

describe("card pool", () => {
  it.each([
    ["desktop", desktopWindow, 36],
    ["phone", phoneWindow, 27],
  ])("on %s keeps a constant size and covers the view in every direction", (_, view, size) => {
    let blocks: (string | null)[] = new Array(size).fill(null);
    let camera = [0, 0, 0];
    const path: [number, number, number, -1 | 1][] = [
      ...Array.from({ length: 6 }, () => [0, 0, -1, -1] as [number, number, number, -1]),
      ...Array.from({ length: 6 }, () => [0, 0, 1, 1] as [number, number, number, 1]),
      ...Array.from({ length: 6 }, () => [1, 0, 0, -1] as [number, number, number, -1]),
      [-4, 3, -7, -1],
    ];
    for (const [dx, dy, dz, direction] of path) {
      camera = [camera[0] + dx, camera[1] + dy, camera[2] + dz];
      const needed = neededChunks(camera[0], camera[1], camera[2], view, direction);
      const before = blocks;
      blocks = reassignBlocks(blocks, needed);

      expect(blocks).toHaveLength(size);
      expect([...blocks].sort()).toEqual([...needed].sort());
      // Blocks already showing a needed chunk are not reshuffled.
      before.forEach((key, i) => {
        if (key && needed.includes(key)) expect(blocks[i]).toBe(key);
      });
      // The camera chunk and every chunk ahead within view distance exist.
      for (let ahead = 0; ahead <= view.ahead; ahead++) {
        expect(blocks).toContain(`${camera[0]},${camera[1]},${camera[2] - ahead}`);
      }
    }
  });
});

describe("card data", () => {
  it("has each of the 150 species once, with a coloured type", () => {
    expect(POKEMON_CARDS).toHaveLength(150);
    expect(new Set(POKEMON_CARDS.map((c) => c.dex)).size).toBe(150);
    for (const card of POKEMON_CARDS) {
      for (const type of card.types) expect(typeColor(type)).not.toBe("#94a3b8");
    }
  });

  it("matches data/pokemon.json (run scripts/generate-landing-cards.mjs if this fails)", () => {
    // A glob rather than a static import, because the web image build has no data/ folder.
    const files = import.meta.glob("../../../data/pokemon.json", { eager: true }) as Record<
      string,
      { default: { pokemon: { id: string; name: string; types: string[]; baseStats: unknown }[] } }
    >;
    const source = Object.values(files)[0].default.pokemon;
    const byId = new Map(POKEMON_CARDS.map((c) => [c.id, c]));
    expect(byId.size).toBe(source.length);
    for (const { id, name, types, baseStats } of source) {
      expect(byId.get(id)).toMatchObject({ name, types, baseStats });
    }
  });
});

describe("landing page without WebGL", () => {
  it("shows a static background and starts once, however often it is pressed", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.useFakeTimers();
    const onStart = vi.fn();
    render(<LandingPage onStart={onStart} />);

    expect(screen.getByTestId("landing-static")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "PRESS START" });
    expect(button).toHaveFocus();
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: "Enter" });
    act(() => void vi.advanceTimersByTime(5000));
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});
