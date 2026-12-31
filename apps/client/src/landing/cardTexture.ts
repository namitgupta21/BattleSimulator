import * as THREE from "three";
import { SpriteUrlResolver } from "../battle/SpriteUrlResolver.js";
import { LANDING_CONFIG } from "./config.js";
import { dexLabel, typeColor, type PokemonCard } from "./cards.js";

export const CARD_WIDTH = 192;
export const CARD_HEIGHT = 256;
const FONT = '"Press Start 2P", monospace';

export interface CardTexture {
  texture: THREE.CanvasTexture;
  /** True once the sprite (or its placeholder) has been drawn. */
  ready: boolean;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(url));
    image.src = url;
  });
}

/** Static Gen 1 front sprite, trying the resolver's candidates in order. */
async function loadSprite(dex: number): Promise<HTMLImageElement | null> {
  for (const url of SpriteUrlResolver.getBattleSpriteCandidates(dex, "front", true)) {
    try {
      return await loadImage(url);
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawCard(ctx: CanvasRenderingContext2D, card: PokemonCard, sprite: HTMLImageElement | null) {
  const { colors } = LANDING_CONFIG;
  const primary = typeColor(card.types[0]);

  ctx.clearRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.imageSmoothingEnabled = false;

  roundedRect(ctx, 5, 5, CARD_WIDTH - 10, CARD_HEIGHT - 10, 18);
  ctx.fillStyle = colors.cardFace;
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = primary;
  ctx.stroke();

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = colors.cardText;
  ctx.font = `12px ${FONT}`;
  ctx.fillText(dexLabel(card.dex), 18, 26);

  // LCD window with scanlines
  ctx.fillStyle = colors.cardScreen;
  ctx.fillRect(14, 42, 164, 146);
  ctx.fillStyle = "rgba(15, 56, 15, 0.12)";
  for (let y = 42; y < 188; y += 4) ctx.fillRect(14, y, 164, 2);

  if (sprite) {
    const scale = Math.max(1, Math.floor(144 / Math.max(sprite.width, sprite.height)));
    const w = sprite.width * scale;
    const h = sprite.height * scale;
    ctx.drawImage(sprite, (CARD_WIDTH - w) / 2, 115 - h / 2, w, h);
  } else {
    ctx.fillStyle = primary;
    ctx.beginPath();
    ctx.moveTo(96, 65);
    ctx.lineTo(146, 115);
    ctx.lineTo(96, 165);
    ctx.lineTo(46, 115);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = colors.cardInk;
    ctx.textAlign = "center";
    ctx.font = `28px ${FONT}`;
    ctx.fillText("?", 96, 117);
  }

  ctx.textAlign = "center";
  ctx.fillStyle = colors.cardText;
  ctx.font = `13px ${FONT}`;
  ctx.fillText(card.name.toUpperCase(), 96, 207, 164);

  const chip = 78;
  const start = 96 - (card.types.length * chip + (card.types.length - 1) * 6) / 2;
  card.types.forEach((type, i) => {
    const x = start + i * (chip + 6);
    roundedRect(ctx, x, 223, chip, 18, 6);
    ctx.fillStyle = typeColor(type);
    ctx.fill();
    ctx.fillStyle = colors.cardFace;
    ctx.font = `8px ${FONT}`;
    ctx.fillText(type.toUpperCase(), x + chip / 2, 233, chip - 4);
  });
}

/** One texture per species, created on first use and kept until dispose(). */
export function createCardTextureCache(cards: PokemonCard[]) {
  const cache = new Map<number, CardTexture>();

  return {
    get(species: number): CardTexture {
      const cached = cache.get(species);
      if (cached) return cached;

      const card = cards[species];
      const canvas = document.createElement("canvas");
      canvas.width = CARD_WIDTH;
      canvas.height = CARD_HEIGHT;
      const texture = new THREE.CanvasTexture(canvas);
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.colorSpace = THREE.SRGBColorSpace;

      const entry: CardTexture = { texture, ready: false };
      cache.set(species, entry);

      const fontReady = document.fonts?.load(`13px ${FONT}`).catch(() => []) ?? Promise.resolve([]);
      void Promise.all([loadSprite(card.dex), fontReady]).then(([sprite]) => {
        const ctx = canvas.getContext("2d");
        if (ctx) drawCard(ctx, card, sprite);
        texture.needsUpdate = true;
        entry.ready = true;
      });
      return entry;
    },
    dispose() {
      cache.forEach((entry) => entry.texture.dispose());
      cache.clear();
    },
  };
}
