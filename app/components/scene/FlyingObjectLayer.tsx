"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type * as ThreeTypes from "three";
import { clamp, computeFlight, type FlightPhase } from "./flyPath";
import { SCENE_PALETTE, hexToRgb, type Rgb, type ScenePalette } from "./scenePalette";
import { getActiveProjectIndex, resetSceneVisual, sceneVisual } from "./sceneState";
import "./FlyingObjectLayer.scss";

/**
 * Desktop-only flying "orbital" object rendered with Three.js.
 *
 * Progressive enhancement:
 *   - Mounts only on fine-pointer, ≥1024px viewports with no reduced-motion
 *     preference (mirrors the CSS gate for the Projects sticky stage).
 *   - `three` is imported dynamically after idle so it never competes with
 *     the hero LCP image or hydration.
 *   - Purely decorative: fixed, aria-hidden, pointer-events:none, sits above
 *     the page content (z-index 30) and below menu/nav/progress overlays.
 *   - A tiny shared store (sceneState) feeds its screen position + active
 *     project accent back into <ShaderBackground /> so both layers react
 *     together.
 *
 * Positions come from two zero-size DOM anchors:
 *   [data-fly-anchor="hero"]     — hero parking spot
 *   [data-fly-anchor="projects"] — sticky stage dock
 * and pure math in flyPath.ts (unit tested).
 */

const SCENE_GATE_QUERY =
  "(min-width: 1024px) and (pointer: fine) and (prefers-reduced-motion: no-preference)";

function subscribeGate(callback: () => void) {
  const mql = window.matchMedia(SCENE_GATE_QUERY);
  mql.addEventListener("change", callback);
  return () => mql.removeEventListener("change", callback);
}

function getGateSnapshot() {
  return window.matchMedia(SCENE_GATE_QUERY).matches;
}

function getGateServerSnapshot() {
  // SSR + hydration render nothing; the store updates to the real snapshot
  // right after hydration, so no server/client markup mismatch.
  return false;
}

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

function scheduleIdle(callback: () => void): () => void {
  const w = window as IdleWindow;
  if (typeof w.requestIdleCallback === "function" && typeof w.cancelIdleCallback === "function") {
    // Short timeout: the shader's RAF loop keeps the main thread "busy"
    // enough that a longer idle timeout would delay the object past the first
    // scroll. The hero LCP has already painted well before this.
    const id = w.requestIdleCallback(callback, { timeout: 600 });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(callback, 120);
  return () => window.clearTimeout(id);
}

const BODY_VERTEX = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  varying vec3 vObjPosition;

  void main() {
    vObjPosition = position;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewPosition = -mvPosition.xyz;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

// Faceted, low-poly orbital body. Flat face normals come from the
// non-indexed geometry; color follows the shared light/dark scene palette and
// picks up the active project's accent in bands + fresnel rim.
const BODY_FRAGMENT = /* glsl */ `
  uniform vec3 uBase;
  uniform vec3 uHighlight;
  uniform vec3 uRim;
  uniform vec3 uAccent;
  uniform float uTime;
  uniform float uAccentMix;

  varying vec3 vNormal;
  varying vec3 vViewPosition;
  varying vec3 vObjPosition;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(vViewPosition);
    vec3 key = normalize(vec3(-0.45, 0.72, 0.62));
    vec3 fill = normalize(vec3(0.68, -0.22, 0.52));

    float diff = max(dot(N, key), 0.0);
    float bounce = max(dot(N, fill), 0.0);
    float fres = pow(1.0 - max(dot(N, V), 0.0), 2.4);

    // Slow-moving bands across the body so the accent reads as a material
    // shift, not a hard color swap.
    float band = 0.5 + 0.5 * sin(vObjPosition.y * 5.0 + vObjPosition.x * 2.4 + uTime * 0.22);
    vec3 base = mix(uBase, uHighlight, clamp(diff * 0.82 + bounce * 0.18, 0.0, 1.0));
    base = mix(base, uAccent, mix(0.07, 0.27, band) * uAccentMix);

    vec3 col = base + uRim * fres * 0.5 + uAccent * fres * 0.42;
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

const RING_VERTEX = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vViewPosition;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vViewPosition = -mvPosition.xyz;
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const RING_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uGlow;
  uniform float uTime;

  varying vec3 vNormal;
  varying vec3 vViewPosition;
  varying vec2 vUv;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(vViewPosition);
    float fres = pow(1.0 - abs(dot(N, V)), 1.5);
    // A glint travels around the ring (uv.x is the tubular coordinate).
    float glint = pow(0.5 + 0.5 * sin(vUv.x * 6.28318 + uTime * 0.55), 7.0);
    vec3 col = mix(uColor, uGlow, clamp(fres * 0.55 + glint * 0.72, 0.0, 1.0));
    gl_FragColor = vec4(col, 0.92);
    #include <colorspace_fragment>
  }
`;

const HALO_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const HALO_FRAGMENT = /* glsl */ `
  uniform vec3 uGlow;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float d = clamp(length(p), 0.0, 1.0);
    float a = pow(1.0 - d, 2.4);
    gl_FragColor = vec4(uGlow, a * uOpacity);
    #include <colorspace_fragment>
  }
`;

export default function FlyingObjectLayer() {
  const enabled = useSyncExternalStore(subscribeGate, getGateSnapshot, getGateServerSnapshot);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const layer = layerRef.current;
    const canvas = canvasRef.current;
    if (!layer || !canvas) return;

    let disposed = false;
    let cleanup: (() => void) | undefined;

    const boot = async () => {
      const THREE = await import("three");
      if (disposed) return;

      const heroAnchor = document.querySelector<HTMLElement>('[data-fly-anchor="hero"]');
      const stageDock = document.querySelector<HTMLElement>('[data-fly-anchor="projects"]');
      const projectsSection = document.getElementById("projects");
      if (!heroAnchor || !stageDock || !projectsSection) return;

      let gl: WebGL2RenderingContext | null = null;
      try {
        gl = canvas.getContext("webgl2", {
          alpha: true,
          antialias: true,
          powerPreference: "default",
        });
      } catch {
        gl = null;
      }
      // Three r163+ is WebGL2-only. Probe/create the context ourselves so an
      // unsupported browser bails silently instead of letting WebGLRenderer
      // log a console error before throwing.
      if (!gl) return;

      let renderer: ThreeTypes.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({ canvas, context: gl });
      } catch {
        // WebGL unavailable — the page is complete without this decorative layer.
        return;
      }

      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.autoClear = false;

      const scene = new THREE.Scene();
      const haloScene = new THREE.Scene();
      const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1000, 1000);
      camera.position.z = 10;

      const paletteFor = (isDark: boolean): ScenePalette =>
        isDark ? SCENE_PALETTE.dark : SCENE_PALETTE.light;
      let palette = paletteFor(document.documentElement.classList.contains("dark"));
      const accentRgb: Rgb = hexToRgb(palette.accents[0]);

      const currentAccent = new THREE.Color(palette.accents[0]);
      const targetAccent = new THREE.Color(palette.accents[0]);

      // --- Geometries + materials (one shared body material for core + moon)
      const geometries: ThreeTypes.BufferGeometry[] = [];
      const materials: ThreeTypes.Material[] = [];

      const ico = new THREE.IcosahedronGeometry(1, 2);
      const bodyGeo = ico.index ? ico.toNonIndexed() : ico;
      const bodyPos = bodyGeo.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < bodyPos.count; i++) {
        v.fromBufferAttribute(bodyPos, i);
        // Deterministic radial bump as a function of position, so duplicate
        // vertices at shared corners stay welded.
        const bump =
          Math.sin(v.x * 3.1 + 0.7) * 0.5 +
          Math.sin(v.y * 4.3 + 1.9) * 0.3 +
          Math.sin(v.z * 3.7 + 2.6) * 0.2;
        const s = 1 + bump * 0.055;
        bodyPos.setXYZ(i, v.x * s, v.y * s, v.z * s);
      }
      bodyPos.needsUpdate = true;
      bodyGeo.computeVertexNormals();
      geometries.push(bodyGeo);

      const moonGeo = new THREE.IcosahedronGeometry(0.115, 1);
      const bodyMat = new THREE.ShaderMaterial({
        uniforms: {
          uBase: { value: new THREE.Color(palette.objectBase) },
          uHighlight: { value: new THREE.Color(palette.objectHighlight) },
          uRim: { value: new THREE.Color(palette.objectRim) },
          uAccent: { value: currentAccent.clone() },
          uTime: { value: 0 },
          uAccentMix: { value: 1 },
        },
        vertexShader: BODY_VERTEX,
        fragmentShader: BODY_FRAGMENT,
      });
      geometries.push(moonGeo);
      materials.push(bodyMat);

      const body = new THREE.Mesh(bodyGeo, bodyMat);
      const moon = new THREE.Mesh(moonGeo, bodyMat);

      const ringGeo = new THREE.TorusGeometry(1.62, 0.03, 10, 128);
      const ringMat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(palette.objectRing) },
          uGlow: { value: currentAccent.clone() },
          uTime: { value: 0 },
        },
        vertexShader: RING_VERTEX,
        fragmentShader: RING_FRAGMENT,
        transparent: true,
        depthWrite: false,
      });
      geometries.push(ringGeo);
      materials.push(ringMat);
      const ring = new THREE.Mesh(ringGeo, ringMat);

      // The ring + moon share a tilted orbital plane around the body.
      const orbit = new THREE.Group();
      orbit.rotation.set(1.12, 0, -0.32);
      orbit.add(ring, moon);

      const root = new THREE.Group();
      root.add(body, orbit);
      scene.add(root);

      // Halo in its own scene so it always renders *behind* the object while
      // still blending normally on both light and dark backgrounds.
      const haloGeo = new THREE.PlaneGeometry(2, 2);
      const haloMat = new THREE.ShaderMaterial({
        uniforms: {
          uGlow: { value: currentAccent.clone() },
          uOpacity: { value: palette.objectHaloStrength },
        },
        vertexShader: HALO_VERTEX,
        fragmentShader: HALO_FRAGMENT,
        transparent: true,
        depthWrite: false,
        depthTest: false,
      });
      geometries.push(haloGeo);
      materials.push(haloMat);
      const halo = new THREE.Mesh(haloGeo, haloMat);
      haloScene.add(halo);

      // --- Viewport / size
      let vw = 1;
      let vh = 1;
      let basePx = 52;
      // Idle motion sleeps after a few seconds without input. Scrolling
      // itself keeps waking the scene; once the reader settles, the object
      // settles too (no endless auto-animation, no wasted GPU frames).
      const IDLE_HOLD_MS = 3500;
      let lastInteraction = performance.now();
      let needsRender = true;
      let wasIdleActive = true;
      const markInteraction = () => {
        lastInteraction = performance.now();
      };

      const resize = () => {
        vw = Math.max(1, window.innerWidth);
        vh = Math.max(1, window.innerHeight);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        renderer.setPixelRatio(dpr);
        renderer.setSize(vw, vh, false);
        camera.left = -vw / 2;
        camera.right = vw / 2;
        camera.top = vh / 2;
        camera.bottom = -vh / 2;
        camera.updateProjectionMatrix();
        basePx = clamp(vw * 0.042, 40, 60);
      };
      resize();
      const onResize = () => {
        markInteraction();
        needsRender = true;
        resize();
      };

      // --- Pointer (subtle tilt/parallax; passive, desktop fine pointer only)
      let pointerX = 0;
      let pointerY = 0;
      let pointerTargetX = 0;
      let pointerTargetY = 0;
      const onPointerMove = (event: PointerEvent) => {
        markInteraction();
        pointerTargetX = (event.clientX / Math.max(1, vw)) * 2 - 1;
        pointerTargetY = -((event.clientY / Math.max(1, vh)) * 2 - 1);
      };
      const onScrollActivity = () => markInteraction();
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("scroll", onScrollActivity, { passive: true });

      // --- Animation state
      let lastPhase: FlightPhase | null = null;
      let lastTime = performance.now();
      let elapsed = 0;
      let appear = 0;
      let currentPose = 0;
      let wasVisible = false;
      let raf = 0;

      const applyPalette = (next: ScenePalette) => {
        palette = next;
        (bodyMat.uniforms.uBase.value as ThreeTypes.Color).set(next.objectBase);
        (bodyMat.uniforms.uHighlight.value as ThreeTypes.Color).set(next.objectHighlight);
        (bodyMat.uniforms.uRim.value as ThreeTypes.Color).set(next.objectRim);
        (ringMat.uniforms.uColor.value as ThreeTypes.Color).set(next.objectRing);
        (haloMat.uniforms.uOpacity.value as number) = next.objectHaloStrength;
        needsRender = true;
      };

      const tick = (now: number) => {
        raf = requestAnimationFrame(tick);
        if (disposed) return;

        const dt = clamp((now - lastTime) / 1000, 0, 0.05);
        lastTime = now;

        const idleActive = now - lastInteraction < IDLE_HOLD_MS;
        if (idleActive) elapsed += dt;
        if (!idleActive && wasIdleActive) needsRender = true;
        wasIdleActive = idleActive;

        const isDark = document.documentElement.classList.contains("dark");
        const nextPalette = paletteFor(isDark);
        if (nextPalette !== palette) applyPalette(nextPalette);

        // Fully settled and no input: skip DOM reads + GPU work entirely until
        // the next scroll/pointer/resize wakes the loop (theme toggles set
        // needsRender above).
        if (!idleActive && !needsRender) return;

        const activeIndex = getActiveProjectIndex();
        const scrollY = window.scrollY;
        const heroRect = heroAnchor.getBoundingClientRect();
        const dockRect = stageDock.getBoundingClientRect();
        const projectsRect = projectsSection.getBoundingClientRect();

        const flight = computeFlight({
          scrollY,
          viewportW: vw,
          viewportH: vh,
          heroAnchorDoc: {
            x: heroRect.left + heroRect.width / 2,
            y: heroRect.top + scrollY + heroRect.height / 2,
          },
          stageDock: {
            x: dockRect.left + dockRect.width / 2,
            y: dockRect.top + dockRect.height / 2,
          },
          projectsTopDoc: projectsRect.top + scrollY,
          projectsBottomDoc: projectsRect.bottom + scrollY,
        });

        if (flight.phase !== lastPhase) {
          lastPhase = flight.phase;
          layer.dataset.phase = flight.phase;
        }

        // Project accents/poses only apply while the object is docked at the
        // Projects stage (and as it exits). Hero/travel always use accent 0,
        // so scrolling back up from a later project never leaves a stray
        // accent parked in the hero.
        const accentIndex = flight.phase === "hero" || flight.phase === "travel" ? 0 : activeIndex;
        const accentClamped = clamp(accentIndex, 0, palette.accents.length - 1);
        const accentHex = palette.accents[accentClamped % palette.accents.length];
        targetAccent.set(accentHex);
        const targetRgb = hexToRgb(accentHex);

        // Smoothing: appear fade, pointer parallax, accent + per-project pose.
        const smooth = 1 - Math.exp(-dt * 3.5);
        const colorSmooth = 1 - Math.exp(-dt * 5);
        appear += (1 - appear) * smooth;
        if (appear > 0.995) appear = 1;
        pointerX += (pointerTargetX - pointerX) * (1 - Math.exp(-dt * 4));
        pointerY += (pointerTargetY - pointerY) * (1 - Math.exp(-dt * 4));
        currentAccent.lerp(targetAccent, colorSmooth);
        for (let c = 0; c < 3; c++) {
          accentRgb[c] += (targetRgb[c] - accentRgb[c]) * colorSmooth;
        }
        const poseTarget = clamp(accentClamped, 0, 2) - 1;
        currentPose += (poseTarget - currentPose) * (1 - Math.exp(-dt * 4));

        const strength = flight.strength * appear;

        const ringRadius = 1.62 * basePx;
        const margin = 8;
        const cx = clamp(
          flight.x,
          ringRadius + margin,
          Math.max(ringRadius + margin, vw - ringRadius - margin)
        );
        const cy = clamp(
          flight.y,
          ringRadius + margin,
          Math.max(ringRadius + margin, vh - ringRadius - margin)
        );

        // Feed the shared bridge + write our own canvas opacity.
        sceneVisual.x = cx / vw;
        sceneVisual.y = 1 - cy / vh;
        sceneVisual.strength = strength;
        sceneVisual.accent[0] = accentRgb[0];
        sceneVisual.accent[1] = accentRgb[1];
        sceneVisual.accent[2] = accentRgb[2];
        const canvasOpacity = Math.round(strength * 1000) / 1000;
        if (canvas.style.opacity !== String(canvasOpacity))
          canvas.style.opacity = String(canvasOpacity);

        if (strength <= 0.002) {
          if (wasVisible) {
            renderer.clear();
            wasVisible = false;
          }
          needsRender = false;
          return;
        }
        wasVisible = true;

        // Once the reader has been still for a few seconds the scene has
        // settled (appear/accent/pose easing all finish inside the hold
        // window), so skip further GPU draws until the next interaction.
        if (!idleActive && !needsRender) return;

        // --- Object pose
        if (idleActive) body.rotation.y += dt * 0.16;
        body.rotation.x = Math.sin(elapsed * 0.24) * 0.12 + currentPose * 0.08;
        const moonAngle = elapsed * 0.55;
        moon.position.set(Math.cos(moonAngle) * 1.62, Math.sin(moonAngle) * 1.62, 0);
        orbit.rotation.set(1.12 + currentPose * 0.05, 0, -0.32 + currentPose * 0.17);
        root.rotation.set(
          pointerY * 0.16 + Math.sin(elapsed * 0.33) * 0.045,
          pointerX * 0.22 + Math.sin(elapsed * 0.27) * 0.06,
          Math.sin(elapsed * 0.22) * 0.04 + currentPose * 0.07
        );

        const scale = basePx * flight.scale * (0.96 + 0.04 * appear);
        const worldX = cx - vw / 2;
        const worldY = vh / 2 - cy;
        root.position.set(worldX, worldY, 0);
        root.scale.setScalar(scale);
        halo.position.set(worldX, worldY, -40);
        halo.scale.setScalar(basePx * flight.scale * 3.0 * (0.85 + 0.15 * appear));

        // --- Uniforms
        (bodyMat.uniforms.uTime.value as number) = elapsed;
        (bodyMat.uniforms.uAccent.value as ThreeTypes.Color).copy(currentAccent);
        (ringMat.uniforms.uTime.value as number) = elapsed;
        (ringMat.uniforms.uGlow.value as ThreeTypes.Color).copy(currentAccent);
        (haloMat.uniforms.uGlow.value as ThreeTypes.Color).copy(currentAccent);
        (haloMat.uniforms.uOpacity.value as number) =
          palette.objectHaloStrength * Math.min(1, strength * 1.4);

        renderer.clear();
        renderer.render(haloScene, camera);
        renderer.render(scene, camera);
        needsRender = false;
      };

      // --- Cleanup
      const dispose = () => {
        cancelAnimationFrame(raf);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("scroll", onScrollActivity);
        for (const geo of geometries) geo.dispose();
        for (const mat of materials) mat.dispose();
        renderer.dispose();
        // Release the WebGL context promptly (important for Strict Mode double
        // mount and for leaving no stale context behind on unmount).
        try {
          renderer.forceContextLoss();
        } catch {
          // Older/atypical implementations may not support forceContextLoss.
        }
      };
      cleanup = dispose;

      window.addEventListener("resize", onResize, { passive: true });
      if (disposed) {
        dispose();
        return;
      }
      raf = requestAnimationFrame(tick);
    };

    const cancelIdle = scheduleIdle(() => {
      boot().catch(() => {
        // The scene is decorative: any load/WebGL failure simply leaves the
        // page without it. Never surface an error to the console.
      });
    });

    return () => {
      disposed = true;
      cancelIdle();
      cleanup?.();
      resetSceneVisual();
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <div ref={layerRef} className="fly-object-layer" aria-hidden="true">
      <canvas ref={canvasRef} className="fly-object-layer__canvas" />
    </div>
  );
}
