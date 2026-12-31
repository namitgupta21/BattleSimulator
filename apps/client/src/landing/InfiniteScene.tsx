import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import { LANDING_CONFIG } from "./config.js";
import { POKEMON_CARDS } from "./cards.js";
import { createCardTextureCache, CARD_HEIGHT, CARD_WIDTH, type CardTexture } from "./cardTexture.js";
import { layoutChunk, neededChunks, parseChunkKey, reassignBlocks } from "./chunkLayout.js";
import type { FlightInput } from "./useFlightControls.js";

export interface SceneProps {
  input: FlightInput;
  mobile: boolean;
  reducedMotion: boolean;
  warping: boolean;
  onSelect: (species: number) => void;
  onFail: () => void;
}

interface Slot {
  species: number;
  size: number;
  texture: CardTexture | null;
  appear: number;
  opacity: number;
  zoom: number;
}

const PARTICLE_BOX = 44;
const MIN_CLICK_OPACITY = 0.35;

function ramp(from: number, to: number, value: number): number {
  return THREE.MathUtils.smoothstep(value, from, to);
}

function createGlowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const glow = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    glow.addColorStop(0, "rgba(255,255,255,1)");
    glow.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 32, 32);
  }
  return new THREE.CanvasTexture(canvas);
}

function World({ input, mobile, reducedMotion, warping, onSelect }: Omit<SceneProps, "onFail">) {
  const { space, fog, speed, colors } = LANDING_CONFIG;
  const tier = mobile ? space.mobile : space.desktop;
  const size = tier.chunkSize;
  const far = Math.min(fog.distance, size * tier.ahead);
  const span = tier.radius * 2 + 1;
  const blockCount = span * span * (tier.ahead + (tier.spare ? 2 : 1));
  const cardCount = blockCount * space.cardsPerChunk;

  const scene = useThree((state) => state.scene);
  const canvas = useThree((state) => state.gl.domElement);

  const meshes = useRef<(THREE.Mesh | null)[]>([]);
  const blocks = useRef<(string | null)[]>(new Array(blockCount).fill(null));
  const velocity = useRef(new THREE.Vector3());
  const windowKey = useRef("");
  const direction = useRef<-1 | 1>(-1);
  const hovered = useRef(-1);
  const clock = useRef(0);
  const warpTime = useRef(0);

  const resources = useMemo(() => {
    const geometry = new THREE.PlaneGeometry(CARD_WIDTH / CARD_HEIGHT, 1);
    const materials = Array.from(
      { length: cardCount },
      () => new THREE.MeshBasicMaterial({ transparent: true, alphaTest: 0.01, opacity: 0 })
    );
    const slots: Slot[] = Array.from({ length: cardCount }, () => ({
      species: 0,
      size: 1,
      texture: null,
      appear: 0,
      opacity: 0,
      zoom: 1,
    }));

    const points = new Float32Array(tier.particles * 3);
    for (let i = 0; i < points.length; i++) points[i] = (Math.random() - 0.5) * PARTICLE_BOX;
    const particleGeometry = new THREE.BufferGeometry();
    particleGeometry.setAttribute("position", new THREE.BufferAttribute(points, 3));
    const glow = createGlowTexture();
    const particleMaterial = new THREE.PointsMaterial({
      map: glow,
      size: 0.45,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const themes = colors.themes.map((theme) => ({
      background: new THREE.Color(theme.background),
      particle: new THREE.Color(theme.particle),
    }));

    return {
      geometry,
      materials,
      slots,
      particleGeometry,
      particleMaterial,
      glow,
      themes,
      textures: createCardTextureCache(POKEMON_CARDS),
      background: themes[0].background.clone(),
      fog: new THREE.Fog(themes[0].background.clone(), far * 0.5, far * 1.4),
    };
  }, [cardCount, tier.particles, colors, far]);

  useEffect(() => {
    scene.background = resources.background;
    scene.fog = resources.fog;
    windowKey.current = "";
    blocks.current.fill(null);
    return () => {
      scene.background = null;
      scene.fog = null;
      canvas.style.cursor = "";
      resources.geometry.dispose();
      resources.materials.forEach((material) => material.dispose());
      resources.particleGeometry.dispose();
      resources.particleMaterial.dispose();
      resources.glow.dispose();
      resources.textures.dispose();
    };
  }, [scene, canvas, resources]);

  const assignBlock = (block: number, key: string) => {
    const [cx, cy, cz] = parseChunkKey(key);
    const placements = layoutChunk(cx, cy, cz, POKEMON_CARDS.length, size, space.cardsPerChunk);
    placements.forEach((placement, i) => {
      const index = block * space.cardsPerChunk + i;
      const mesh = meshes.current[index];
      if (!mesh) return;
      const slot = resources.slots[index];
      slot.species = placement.species;
      slot.size = placement.size;
      slot.texture = resources.textures.get(placement.species);
      slot.appear = 0;
      slot.opacity = 0;
      slot.zoom = 1;
      mesh.position.set(...placement.position);
      mesh.rotation.set(...placement.rotation);
      mesh.visible = false;
      const material = resources.materials[index];
      material.map = slot.texture.texture;
      material.needsUpdate = true;
    });
  };

  useFrame((state, frameDelta) => {
    const camera = state.camera as THREE.PerspectiveCamera;
    const delta = Math.min(frameDelta, 0.05);
    clock.current += delta;

    // Input becomes velocity, which eases out for inertia.
    const v = velocity.current;
    const axis = (positive: string[], negative: string[]) =>
      Number(positive.some((k) => input.keys.has(k))) - Number(negative.some((k) => input.keys.has(k)));
    v.x += axis(["d", "arrowright"], ["a", "arrowleft"]) * speed.keys * delta - input.dragX * speed.drag;
    v.z += axis(["s", "arrowdown"], ["w", "arrowup"]) * speed.keys * delta;
    v.y += input.dragY * speed.drag;
    v.z += input.wheel * speed.wheel - input.pinch * speed.pinch;
    input.dragX = input.dragY = input.wheel = input.pinch = 0;
    v.clampLength(0, speed.max);
    v.multiplyScalar(Math.exp(-speed.damping * delta));

    let forward: number = reducedMotion ? speed.reducedMotionDrift : speed.drift;
    let fov = tier.fov;
    if (warping && !reducedMotion) {
      warpTime.current += delta;
      const progress = Math.min(1, warpTime.current / (LANDING_CONFIG.warpMs / 1000));
      forward += progress * progress * 90;
      fov += progress * progress * 50;
    }
    camera.position.addScaledVector(v, delta);
    camera.position.z -= forward * delta;
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }

    const ease = 1 - Math.exp(-4 * delta);
    const tilt = reducedMotion ? 0 : 1;
    camera.rotation.y = THREE.MathUtils.lerp(camera.rotation.y, -input.tiltX * 0.08 * tilt, ease);
    camera.rotation.x = THREE.MathUtils.lerp(camera.rotation.x, -input.tiltY * 0.06 * tilt, ease);

    // Move pool blocks to the chunks around the camera.
    if (v.z - forward > 0.5) direction.current = 1;
    else if (v.z - forward < -0.5) direction.current = -1;
    const cx = Math.floor(camera.position.x / size);
    const cy = Math.floor(camera.position.y / size);
    const cz = Math.floor(camera.position.z / size);
    const key = `${cx},${cy},${cz},${direction.current}`;
    if (key !== windowKey.current && meshes.current[cardCount - 1]) {
      windowKey.current = key;
      const next = reassignBlocks(blocks.current, neededChunks(cx, cy, cz, tier, direction.current));
      next.forEach((chunk, block) => {
        if (chunk !== null && chunk !== blocks.current[block]) assignBlock(block, chunk);
      });
      blocks.current = next;
    }

    // Fade by distance ahead, distance to the sides and closeness to the camera.
    const reach = size * tier.radius;
    for (let i = 0; i < cardCount; i++) {
      const mesh = meshes.current[i];
      const slot = resources.slots[i];
      if (!mesh || !slot.texture) continue;
      if (slot.texture.ready) slot.appear = Math.min(1, slot.appear + delta * 2);

      const depth = camera.position.z - mesh.position.z;
      const side = Math.max(
        Math.abs(mesh.position.x - camera.position.x),
        Math.abs(mesh.position.y - camera.position.y)
      );
      slot.opacity =
        slot.appear *
        (1 - ramp(far * fog.fadeStart, far, depth)) *
        (1 - ramp(reach * 0.65, reach, side)) *
        ramp(fog.nearEnd, fog.nearStart, depth);

      const material = resources.materials[i];
      material.opacity = slot.opacity;
      material.depthWrite = slot.opacity > 0.98;
      mesh.visible = slot.opacity > 0.01;
      slot.zoom = THREE.MathUtils.lerp(slot.zoom, hovered.current === i ? 1.18 : 1, ease * 3);
      mesh.scale.setScalar(slot.size * slot.zoom);
    }

    // Keep the particles in a box that travels with the camera.
    const attribute = resources.particleGeometry.getAttribute("position") as THREE.BufferAttribute;
    const points = attribute.array as Float32Array;
    const centre = [camera.position.x, camera.position.y, camera.position.z];
    for (let i = 0; i < points.length; i++) {
      const offset = points[i] - centre[i % 3];
      points[i] = centre[i % 3] + THREE.MathUtils.euclideanModulo(offset + PARTICLE_BOX / 2, PARTICLE_BOX) - PARTICLE_BOX / 2;
    }
    attribute.needsUpdate = true;

    // Blend through the themes.
    const { themeSeconds, themeBlendSeconds } = LANDING_CONFIG;
    const phase = clock.current / themeSeconds;
    const current = resources.themes[Math.floor(phase) % resources.themes.length];
    const previous =
      resources.themes[(Math.floor(phase) + resources.themes.length - 1) % resources.themes.length];
    const blend = phase < 1 ? 1 : Math.min(1, ((phase % 1) * themeSeconds) / themeBlendSeconds);
    resources.background.copy(previous.background).lerp(current.background, blend);
    resources.fog.color.copy(resources.background);
    resources.particleMaterial.color.copy(previous.particle).lerp(current.particle, blend);
  });

  const pointerHandlers = (index: number) => {
    const clickable = () => resources.slots[index].opacity >= MIN_CLICK_OPACITY;
    return {
      onPointerOver: (e: ThreeEvent<PointerEvent>) => {
        if (!clickable()) return;
        e.stopPropagation();
        hovered.current = index;
        canvas.style.cursor = "pointer";
      },
      onPointerOut: () => {
        if (hovered.current !== index) return;
        hovered.current = -1;
        canvas.style.cursor = "";
      },
      onClick: (e: ThreeEvent<MouseEvent>) => {
        if (!clickable()) return;
        e.stopPropagation();
        if (!input.dragged) onSelect(resources.slots[index].species);
      },
    };
  };

  return (
    <>
      {resources.materials.map((material, i) => (
        <mesh
          key={i}
          ref={(mesh) => {
            meshes.current[i] = mesh;
          }}
          geometry={resources.geometry}
          material={material}
          visible={false}
          dispose={null}
          {...pointerHandlers(i)}
        />
      ))}
      <points
        geometry={resources.particleGeometry}
        material={resources.particleMaterial}
        frustumCulled={false}
        dispose={null}
      />
    </>
  );
}

export default function InfiniteScene({ onFail, ...props }: SceneProps) {
  const { space } = LANDING_CONFIG;
  const [hidden, setHidden] = useState(() => document.hidden);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const tier = props.mobile ? space.mobile : space.desktop;
  const middle = tier.chunkSize / 2;

  return (
    <Canvas
      frameloop={hidden ? "never" : "always"}
      dpr={[1, space.maxPixelRatio]}
      camera={{ fov: tier.fov, near: 0.1, far: 200, position: [middle, middle, middle] }}
      gl={{ antialias: false, powerPreference: "high-performance" }}
      // Keeps the camera facing straight ahead instead of looking at the origin.
      onCreated={({ camera, gl }) => {
        camera.rotation.set(0, 0, 0);
        gl.domElement.addEventListener("webglcontextlost", onFail);
      }}
    >
      <World {...props} />
    </Canvas>
  );
}
