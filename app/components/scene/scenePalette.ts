/**
 * Shared palette for the two WebGL layers:
 *   - <ShaderBackground /> (fixed full-screen WebGL2 scene)
 *   - <FlyingObjectLayer /> (Three.js object that travels the page)
 *
 * Keeping both in one module is what lets the background "evolve alongside"
 * the object: the object's active-project accent is fed back into the
 * background shader, and both layers switch theme from the same tokens.
 *
 * `a/b/c/d`, planets and stars are raw 0..1 floats consumed directly by the
 * background fragment shader (same convention as the original inline palette).
 * The `object*` and `accents` entries are CSS hex strings: Three converts them
 * to linear working space, and `hexToRgb` converts them for the raw shader.
 */

export type Rgb = [number, number, number];

export interface ScenePalette {
  a: Rgb; // nebula base
  b: Rgb; // nebula haze
  c: Rgb; // brand-blue field
  d: Rgb; // muted cyan
  planetA: Rgb;
  planetB: Rgb;
  starColor: Rgb;
  starIntensity: number;
  ambientFloor: number;
  ambientRange: number;

  // Flying object
  objectBase: string;
  objectHighlight: string;
  objectRim: string;
  objectRing: string;
  objectHaloStrength: number;

  // Per-project accents. The object and the background nebula/planet ring
  // shift toward the active project's accent; index 0 is the resting accent.
  accents: readonly string[];
}

export const SCENE_PALETTE: { light: ScenePalette; dark: ScenePalette } = {
  light: {
    a: [0.975, 0.978, 0.99], // paper
    b: [0.9, 0.94, 0.985], // cool haze
    c: [0.72, 0.82, 0.96], // soft brand-blue
    d: [0.42, 0.72, 0.82], // muted teal
    // Light mode keeps the airy feel: near-white watercolor planets and faint
    // dust-star specks, never saturated dark balls punching holes in the page.
    planetA: [0.88, 0.92, 0.99],
    planetB: [0.97, 0.98, 1.0],
    starColor: [0.72, 0.8, 0.92],
    starIntensity: 0.14,
    // Lift the ambient floor so the dark side reads as pale watercolor.
    ambientFloor: 0.86,
    ambientRange: 0.14,

    // Steel-blue faceted body with an icy highlight and brand-blue rim. Dark
    // enough to read against the paper-coloured light theme without relying
    // on glow.
    objectBase: "#4568a8",
    objectHighlight: "#dbeafe",
    objectRim: "#2563eb",
    objectRing: "#1e40af",
    objectHaloStrength: 0.22,

    // Azure → teal → violet; anchored to the site's brand / medium tokens so
    // the accents never drift outside the design system.
    accents: ["#2563eb", "#0e7490", "#6d28d9"],
  },
  dark: {
    a: [0.04, 0.05, 0.08], // near-black blue
    b: [0.06, 0.12, 0.25],
    c: [0.12, 0.32, 0.62], // brand-blue tint
    d: [0.05, 0.55, 0.65], // muted cyan
    // Dark mode is the showcase: deep brand-blue gas giant, luminous bands.
    planetA: [0.1, 0.24, 0.55],
    planetB: [0.38, 0.6, 0.85],
    starColor: [0.92, 0.96, 1.0],
    starIntensity: 0.9,
    // Dark theme: keep the original dramatic shading floor.
    ambientFloor: 0.22,
    ambientRange: 0.85,

    objectBase: "#24386e",
    objectHighlight: "#a5c8ff",
    objectRim: "#67e8f9",
    objectRing: "#b4c6ff",
    objectHaloStrength: 0.48,

    accents: ["#7fb2ff", "#5eead4", "#c4b5fd"],
  },
};

/** Parse `#rrggbb` into normalized 0..1 RGB floats. */
export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace("#", "");
  const value =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  const num = Number.parseInt(value, 16);
  if (!Number.isFinite(num)) return [1, 1, 1];
  return [((num >> 16) & 0xff) / 255, ((num >> 8) & 0xff) / 255, (num & 0xff) / 255];
}
