import * as THREE from 'three';

/**
 * How a model is lit and what its surfaces are: a photo studio (soft boxes and dark flags that
 * draw highlights along edges), a surface for every material, and a picture that finishes itself.
 * While something moves, one quick frame is drawn. Once it rests, the lights are sampled over
 * their whole area frame by frame and averaged, which gives true soft shadows and the darkening
 * in corners; then drawing stops until something changes.
 */

// ── surfaces ─────────────────────────────────────────────────────────────────

type Grain = 'none' | 'brushed' | 'cast' | 'wood' | 'paper' | 'weave' | 'cloth';

interface Finish {
  metalness?: number;
  roughness: number;
  /** A clear layer on top: lacquer, solder mask, polished plastic. */
  coat?: number;
  grain?: Grain;
  opacity?: number;
}

const FINISH: Record<string, Finish> = {
  steel: { metalness: 1, roughness: 0.34, grain: 'brushed' },
  stainless: { metalness: 1, roughness: 0.24, grain: 'brushed' },
  aluminium: { metalness: 1, roughness: 0.36, grain: 'brushed' },
  titanium: { metalness: 1, roughness: 0.4, grain: 'brushed' },
  inconel: { metalness: 1, roughness: 0.42, grain: 'brushed' },
  brass: { metalness: 1, roughness: 0.26, grain: 'brushed' },
  copper: { metalness: 1, roughness: 0.28, grain: 'brushed' },
  gold: { metalness: 1, roughness: 0.24 },
  tin: { metalness: 1, roughness: 0.36 },
  abs: { roughness: 0.45, coat: 0.35 },
  pla: { roughness: 0.5, coat: 0.25 },
  nylon: { roughness: 0.55, coat: 0.15 },
  rubber: { roughness: 0.82, grain: 'cast' },
  fr4: { roughness: 0.42, coat: 0.7 },
  polyimide: { roughness: 0.42, coat: 0.35 },
  glass: { roughness: 0.06, coat: 1, opacity: 0.38 },
  adhesive: { roughness: 0.5, coat: 0.2 },
  lcp: { roughness: 0.5, coat: 0.15 },
  epoxy: { roughness: 0.6, grain: 'cast' },
  ceramic: { roughness: 0.45, coat: 0.2 },
  cfrp: { roughness: 0.5, coat: 0.9, grain: 'weave' },
  gfrp: { roughness: 0.45, coat: 0.6 },
  phenolic: { roughness: 0.7, grain: 'cast' },
  graphite: { metalness: 0.35, roughness: 0.52, grain: 'cast' },
  ptfe: { roughness: 0.5, coat: 0.15 },
  nylon_fabric: { roughness: 0.88, grain: 'cloth' },
  plywood: { roughness: 0.66, grain: 'wood' },
  kraft: { roughness: 0.78, grain: 'paper' },
  propellant: { roughness: 0.86, grain: 'cast' },
  lipo: { roughness: 0.4, coat: 0.5 },
};
const PLAIN: Finish = { roughness: 0.5, coat: 0.2 };
/** What is usually painted, with its bare colour: in another colour it wears a coat of paint. */
const BARE: Record<string, string> = {
  kraft: '#b98d5e',
  plywood: '#d8b98a',
  gfrp: '#d9d3b4',
  cfrp: '#2b2f36',
  abs: '#e8e6e1',
  pla: '#f0efe9',
};
const PAINT: Finish = { roughness: 0.38, coat: 1 };

/** What a bought part looks like, by the words it is described with, where no material is known. */
const BY_WORDS: [RegExp, string, string][] = [
  [/\b(lipo|li-?ion|akku|batter(y|ie))/, 'lipo', '#2f3540'],
  [/(platine|\bpcb\b|circuit board|flugsteuerung|flight controller|leiterplatte)/, 'fr4', '#1f5a45'],
  [/(polycarbonat|\bpropell(er|or)s?\b)/, 'abs', '#24272c'],
  [/(motor\b|motors\b|brushless|servo)/, 'aluminium', '#aab1ba'],
  [/(carbon|\bcfk\b|cfrp|kohlefaser)/, 'cfrp', '#2b2f36'],
  [/(edelstahl|stainless)/, 'stainless', '#b8bec7'],
  [/(messing|\bbrass)/, 'brass', '#c8a24a'],
  [/(kupfer|\bcopper)/, 'copper', '#c87a4a'],
  [/(alumini|\balu\b)/, 'aluminium', '#c9ced6'],
  [/(\bstahl|\bsteel|schraube|\bscrews?\b|\bbolts?\b)/, 'steel', '#9aa1ab'],
  [/(gummi|\brubber|silikon|silicone|\btpu\b)/, 'rubber', '#2b2d31'],
  [/(sperrholz|plywood|\bholz|\bwood)/, 'plywood', '#d8b98a'],
  [/(\bpappe|karton|cardboard)/, 'kraft', '#b98d5e'],
];

/** The looks of a part whose material the bench does not know: read from what it is said to be. */
export function looksOf(material: string, name: string): { material: string; color: string } | null {
  for (const text of [material, name].map((t) => t.toLowerCase())) {
    const hit = BY_WORDS.find(([words]) => words.test(text));
    if (hit) return { material: hit[1], color: hit[2] };
  }
  return null;
}

export function finishOf(material: string, color: string | null | undefined): Finish {
  const bare = BARE[material];
  if (bare && color && color.toLowerCase() !== bare) return PAINT;
  return FINISH[material] ?? PLAIN;
}

const GRAIN_CODE: Record<Exclude<Grain, 'none'>, string> = {
  brushed: `
    float g = noise(vec3(p.xy * 6.0, p.z * 260.0));
    roughnessFactor *= 1.0 + (g - 0.5) * 0.6 * seen(260.0);
    diffuseColor.rgb *= 1.0 + (g - 0.5) * 0.12 * seen(260.0);`,
  cast: `
    float g = noise(p * 170.0);
    diffuseColor.rgb *= 1.0 + (g - 0.5) * 0.22 * seen(170.0);`,
  wood: `
    float wave = noise(p * 5.0);
    float g = noise(vec3((p.x + p.y) * 130.0 + wave * 9.0, (p.x - p.y) * 7.0, p.z * 7.0));
    diffuseColor.rgb *= 1.0 + (g - 0.55) * 0.34 * seen(130.0) + (wave - 0.5) * 0.12;`,
  paper: `
    vec3 q = vGrainAt - uGrainMid;
    float turn = atan(q.y, q.x) / 6.2831853;
    float seam = abs(fract(p.z * 7.0 + turn) - 0.5) * 2.0;
    float w = fwidth(p.z * 7.0) * 2.0 + 0.012;
    diffuseColor.rgb *= 1.0 - 0.22 * (1.0 - smoothstep(0.0, w, 1.0 - seam));
    diffuseColor.rgb *= 1.0 + (noise(p * 150.0) - 0.5) * 0.14 * seen(150.0);`,
  weave: `
    vec3 q = vGrainAt - uGrainMid;
    vec2 uv = abs(vGrainN.z) > 0.7 ? q.xy : vec2(atan(q.y, q.x) * length(q.xy), q.z);
    uv *= 60.0 / uGrainSize;
    vec2 cell = floor(uv);
    float over = step(1.5, mod(cell.x + cell.y, 4.0));
    float round_ = over > 0.5 ? abs(fract(uv.x) - 0.5) : abs(fract(uv.y) - 0.5);
    float s = 1.0 - smoothstep(0.25, 1.0, length(fwidth(uv)));
    diffuseColor.rgb *= 1.0 + s * (over * 0.9 - 0.25 - round_ * 0.5);
    roughnessFactor *= 1.0 + s * (over - 0.5) * 0.3;`,
  cloth: `
    vec3 k = sin(p * 420.0);
    diffuseColor.rgb *= 1.0 + 0.10 * k.x * k.y * k.z * seen(130.0);
    diffuseColor.rgb *= 0.9 + 0.22 * noise(p * 9.0);`,
};

const GRAIN_HEAD = `
varying vec3 vGrainAt;
varying vec3 vGrainN;
uniform vec3 uGrainMid;
uniform float uGrainSize;
uniform float uGrain;
float hash3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// Fades a pattern out before it gets finer than the pixels.
float seen(float freq) { return 1.0 - smoothstep(0.3, 1.0, length(fwidth(vGrainAt)) / uGrainSize * freq); }
`;

/** How a surface meets the light beyond what three.js does: see dress(). */
type Rim = 'part' | 'sketch';
const RIMS: Record<Rim, Record<'light' | 'dark', [string, number]>> = {
  part: { light: ['#8d95a1', 0.16], dark: ['#eef4fb', 0.3] },
  sketch: { light: ['#8b93a0', 0.4], dark: ['#f4f8fc', 0.6] },
};

/** How much of the room's even light is left. */
const EVEN = { light: 0.82, dark: 0.5 };

/**
 * Gives a surface depth. The room's even light is turned down, since it falls into every corner
 * alike; the sampled sky, which does cast shadows, takes its place. And where a surface turns away
 * from the eye it catches a line of light (in the dark) or falls off (on white), so that the shape
 * stands out from what is behind it.
 */
export function dress<T extends THREE.MeshStandardMaterial>(m: T, rim: Rim): T {
  const at = { value: new THREE.Vector4() };
  const even = { value: EVEN.dark };
  m.userData.rim = { kind: rim, at, even };
  const own = m.onBeforeCompile;
  const key = Object.hasOwn(m, 'customProgramCacheKey') ? m.customProgramCacheKey() : '';
  m.onBeforeCompile = (s, r) => {
    own.call(m, s, r);
    s.uniforms.uRim = at;
    s.uniforms.uEven = even;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec4 uRim;\nuniform float uEven;')
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\niblIrradiance *= uEven;')
      .replace(
        '#include <opaque_fragment>',
        `float turned = 1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
        outgoingLight = mix(outgoingLight, uRim.rgb, uRim.a * turned * turned * turned);
        #include <opaque_fragment>`,
      );
  };
  m.customProgramCacheKey = () => `dress-${key}`;
  return m;
}

/** The surface of a part. `lite`: for a computer that draws without a graphics card. */
export function surface(
  part: { material: string; color?: string | null },
  color: THREE.Color,
  geometry: THREE.BufferGeometry,
  clip: THREE.Plane,
  lite: boolean,
): THREE.MeshStandardMaterial {
  const f = finishOf(part.material, part.color);
  const base = {
    color,
    metalness: f.metalness ?? 0,
    roughness: f.roughness,
    clippingPlanes: [clip],
    clipShadows: true,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  };
  const m =
    lite || !f.coat
      ? new THREE.MeshStandardMaterial(base)
      : new THREE.MeshPhysicalMaterial({ ...base, clearcoat: f.coat, clearcoatRoughness: 0.12 });
  if (f.opacity !== undefined) {
    m.transparent = true;
    m.opacity = f.opacity;
  }
  // What the finish asks for, to come back to after colouring by part or fading in.
  m.userData.finish = { metalness: m.metalness, roughness: m.roughness, opacity: f.opacity ?? 1 };
  const grain = f.grain ?? 'none';
  if (grain === 'none' || lite) return dress(m, 'part');
  geometry.computeBoundingBox();
  const mid = geometry.boundingBox!.getCenter(new THREE.Vector3());
  const size = Math.max(geometry.boundingBox!.getSize(new THREE.Vector3()).length(), 1e-3);
  // How much of the grain shows: none once the part wears a flat colour.
  const amount = (m.userData.grain = { value: 1 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uGrain = amount;
    s.uniforms.uGrainMid = { value: mid };
    s.uniforms.uGrainSize = { value: size };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGrainAt;\nvarying vec3 vGrainN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGrainAt = position;\nvGrainN = normal;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${GRAIN_HEAD}`)
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>\nif (uGrain > 0.0) {
          vec3 plain = diffuseColor.rgb; float even = roughnessFactor;
          vec3 p = (vGrainAt - uGrainMid) / uGrainSize; ${GRAIN_CODE[grain]}
          diffuseColor.rgb = mix(plain, diffuseColor.rgb, uGrain); roughnessFactor = mix(even, roughnessFactor, uGrain); }`,
      );
  };
  m.customProgramCacheKey = () => `grain-${grain}`;
  return dress(m, 'part');
}

/**
 * Normals for a mesh whose faces do not share points: smooth inside a face, and across a seam
 * where two faces run on into each other (a cylinder's own seam, a fillet), sharp at real edges.
 */
export function smoothNormals(g: THREE.BufferGeometry): void {
  g.computeVertexNormals();
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal') as THREE.BufferAttribute;
  g.computeBoundingBox();
  const min = g.boundingBox!.min;
  const step = Math.max(g.boundingBox!.getSize(new THREE.Vector3()).length() * 1e-6, 1e-7);
  const at = new Map<string, number[]>();
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round((pos.getX(i) - min.x) / step)},${Math.round((pos.getY(i) - min.y) / step)},${Math.round((pos.getZ(i) - min.z) / step)}`;
    const list = at.get(key);
    if (list) list.push(i);
    else at.set(key, [i]);
  }
  const src = (nor.array as Float32Array).slice();
  const cos = Math.cos(THREE.MathUtils.degToRad(24));
  for (const list of at.values()) {
    if (list.length < 2) continue;
    for (const i of list) {
      let x = 0;
      let y = 0;
      let z = 0;
      for (const j of list) {
        if (src[i * 3] * src[j * 3] + src[i * 3 + 1] * src[j * 3 + 1] + src[i * 3 + 2] * src[j * 3 + 2] < cos) continue;
        x += src[j * 3];
        y += src[j * 3 + 1];
        z += src[j * 3 + 2];
      }
      const l = Math.hypot(x, y, z) || 1;
      nor.setXYZ(i, x / l, y / l, z / l);
    }
  }
}

/** The thin light along an edge that every real part has, since no edge is perfectly sharp. */
export function edgeLight(geometry: THREE.BufferGeometry, color: THREE.Color, clip: THREE.Plane): THREE.LineSegments {
  const lines = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry, 30),
    new THREE.LineBasicMaterial({ color: color.clone().lerp(new THREE.Color(0xffffff), 0.72), transparent: true, opacity: 0.42, clippingPlanes: [clip] }),
  );
  lines.raycast = () => {};
  return lines;
}

/** One colour per kind of part, for looking at how a thing is put together. */
const PART_COLORS = ['#f28d7b', '#5277dd', '#7fcfb1', '#ecd293', '#cfd4f2', '#c9743f', '#4ea3cf', '#a8a13a', '#e8b9a4', '#2f7d68'];
export function partPalette(ids: string[]): Map<string, THREE.Color> {
  const kinds = new Map<string, THREE.Color>();
  const out = new Map<string, THREE.Color>();
  for (const id of ids) {
    const kind = id.replace(/[_-]?\d+$/, '');
    if (!kinds.has(kind)) kinds.set(kind, new THREE.Color(PART_COLORS[kinds.size % PART_COLORS.length]));
    out.set(id, kinds.get(kind)!);
  }
  return out;
}

// ── the studio ───────────────────────────────────────────────────────────────

/** What the surfaces mirror: soft boxes above and beside the part, dark flags between them. */
function studioRoom(light: boolean): THREE.Scene {
  const s = new THREE.Scene();
  const card = (w: number, h: number, at: [number, number, number], power: number, tint = 0xffffff) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power), side: THREE.DoubleSide }),
    );
    m.position.set(...at);
    m.up.set(0, 0, 1);
    m.lookAt(0, 0, 0);
    s.add(m);
  };
  // Brighter above than at the horizon, so that even a flat face is never one flat grey.
  const shell = new THREE.SphereGeometry(20, 48, 32).rotateX(Math.PI / 2);
  const at = shell.getAttribute('position');
  const tint = new THREE.Color(light ? 0xffffff : 0x9aa6b4);
  const shades = new Float32Array(at.count * 3);
  for (let i = 0; i < at.count; i++) {
    const h = at.getZ(i) / 20;
    const round = 0.5 + 0.5 * Math.cos(Math.atan2(at.getY(i), at.getX(i)) - 3.9);
    tint.clone().multiplyScalar((light ? 0.95 : 0.2) * (0.55 + 0.65 * Math.max(0, h) + 0.45 * round)).toArray(shades, i * 3);
  }
  shell.setAttribute('color', new THREE.BufferAttribute(shades, 3));
  const room = new THREE.Mesh(shell, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
  s.add(room);
  const cool = light ? 0xf4f8ff : 0xe2edfa;
  card(9, 9, [0, 0, 10], light ? 4.2 : 4.4); // overhead
  card(3, 14, [-10, -3, 4], light ? 6.5 : 10, cool); // a long strip on the left
  card(2.4, 14, [8, -8, 3], light ? 5.5 : 6); // a narrow one beside the camera
  card(5, 8, [6, 10, 5], light ? 3 : 9, cool); // from behind, for the rim
  card(3.2, 9, [11, 2, 1], light ? 0.12 : 0.01); // flags: what makes metal look like metal
  card(2.6, 9, [-1, -12, 1], light ? 0.2 : 0.01);
  card(4, 9, [-7, 9, 1], light ? 0.12 : 0.01);
  // The floor it stands on.
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(19, 32),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(light ? 0xffffff : 0x2a2f36).multiplyScalar(light ? 0.8 : 0.25), side: THREE.DoubleSide }),
  );
  floor.position.z = -3;
  s.add(floor);
  return s;
}

const SAMPLES = 128;
/** On a slow graphics card: fewer, still smooth, or the picture would take too long to settle. */
const SAMPLES_SLOW = 48;
/** Without a graphics card, and only once the picture has rested for a moment. */
const SAMPLES_LITE = 20;
const REST_MS = 900;
const KEY_DIR = new THREE.Vector3(-0.42, -0.5, 1).normalize();

export class Look {
  /** Drawing without a graphics card (a bot's desktop): one plain frame each time, finished at rest. */
  readonly lite: boolean;
  /** Whether frames can be added up at all. */
  private readonly adds: boolean;
  private restFrom = 0;
  private env: Partial<Record<'light' | 'dark', THREE.Texture>> = {};
  private key = new THREE.DirectionalLight(0xffffff, 1);
  private sky = new THREE.DirectionalLight(0xffffff, 1);
  /** From behind, in the dark: draws the outline of the thing in light. */
  private back = new THREE.DirectionalLight(0xe6f0ff, 0);
  /** The pool of light it stands in, in the dark. */
  private pool: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial>;
  private fill = new THREE.HemisphereLight(0xffffff, 0xffffff, 0.2);
  private ground: THREE.Mesh<THREE.PlaneGeometry, THREE.ShadowMaterial>;
  private center = new THREE.Vector3();
  private radius = 1;
  /** 1 for a compact thing, less for a slender one, whose shadow would run far. */
  private spread = 1;
  private shot: THREE.WebGLRenderTarget;
  private quick: THREE.WebGLRenderTarget;
  private sum: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private n = 0;
  private sign = -1;
  /** The same without the camera: shadows are only drawn again when this changes. */
  private stage = -1;
  private shadowStage = -1;
  /** How long a frame takes, smoothed, and how sharp a moving frame may be so it keeps up. */
  private pace = 16;
  private last = 0;
  private sharp = 1;
  private flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private sheet = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private add: THREE.ShaderMaterial;
  private show: THREE.ShaderMaterial;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private world: THREE.Scene,
  ) {
    const gl = renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
    this.adds = !!gl.getExtension('EXT_color_buffer_float');
    this.lite = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name) || !this.adds;

    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.NeutralToneMapping;
    for (const l of [this.key, this.sky]) {
      l.castShadow = true;
      l.shadow.mapSize.setScalar(this.lite && l === this.sky ? 512 : 1024);
      world.add(l, l.target);
    }
    this.fill.position.set(0, 0, 1);
    world.add(this.fill, this.back, this.back.target);
    this.pool = new THREE.Mesh(
      new THREE.CircleGeometry(1, 64),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        vertexShader: 'varying vec2 vAt; void main() { vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'varying vec2 vAt; void main() { float k = max(0.0, 1.0 - length(vAt)); gl_FragColor = vec4(vec3(0.62, 0.67, 0.73), 0.3 * k * k); }',
      }),
    );
    this.pool.raycast = () => {};
    this.pool.renderOrder = -2;
    world.add(this.pool);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ color: 0x12161f }));
    this.ground.receiveShadow = true;
    this.ground.raycast = () => {};
    this.ground.renderOrder = -1;
    world.add(this.ground);

    const target = (type: THREE.TextureDataType, samples = 0) =>
      new THREE.WebGLRenderTarget(1, 1, { type, samples, depthBuffer: samples > 0, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    // Each sample sits a part of a pixel to the side, so their mean is smooth without any more help.
    this.shot = target(THREE.HalfFloatType);
    this.shot.depthBuffer = true;
    this.quick = target(THREE.HalfFloatType, 4);
    this.quick.texture.minFilter = this.quick.texture.magFilter = THREE.LinearFilter;
    this.sum = [target(THREE.FloatType), target(THREE.FloatType)];
    const vertexShader = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
    const blank = { depthTest: false, depthWrite: false, blending: THREE.NoBlending, vertexShader };
    this.add = new THREE.ShaderMaterial({
      ...blank,
      uniforms: { a: { value: null }, b: { value: null }, keep: { value: 0 } },
      fragmentShader: `varying vec2 vUv; uniform sampler2D a; uniform sampler2D b; uniform float keep;
        void main() { gl_FragColor = texture2D(a, vUv) * keep + min(texture2D(b, vUv), vec4(24.0)); }`,
      toneMapped: false,
    });
    this.show = new THREE.ShaderMaterial({
      ...blank,
      uniforms: { quick: { value: null }, sum: { value: null }, n: { value: 1 }, k: { value: 0 } },
      // Colours come multiplied by how much of the pixel they cover: taken apart, toned, put back.
      fragmentShader: `varying vec2 vUv; uniform sampler2D quick; uniform sampler2D sum; uniform float n; uniform float k;
        void main() {
          vec4 c = mix(texture2D(quick, vUv), texture2D(sum, vUv) / n, k);
          gl_FragColor = vec4(c.rgb / max(c.a, 1e-4), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          gl_FragColor = vec4(gl_FragColor.rgb * c.a, c.a);
        }`,
    });
    this.sheet.frustumCulled = false;
  }

  /** The white studio, or the dark one. */
  setMode(light: boolean): void {
    const mode = light ? 'light' : 'dark';
    this.world.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      const rim = m && !Array.isArray(m) ? (m.userData.rim as { kind: Rim; at: { value: THREE.Vector4 }; even: { value: number } } | undefined) : undefined;
      if (!(rim?.at.value instanceof THREE.Vector4)) return; // a copy of a material carries plain numbers
      const [color, k] = RIMS[rim.kind][mode];
      const c = new THREE.Color(color);
      rim.at.value.set(c.r, c.g, c.b, k);
      rim.even.value = EVEN[mode];
    });
    if (!this.env[mode]) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.env[mode] = pmrem.fromScene(studioRoom(mode === 'light'), 0.015).texture;
      pmrem.dispose();
    }
    this.world.environment = this.env[mode]!;
    this.world.environmentIntensity = light ? 0.86 : 1.05;
    this.key.color.set(light ? 0xfffdf9 : 0xfbfcff);
    this.key.intensity = light ? 2 : 2.05;
    this.sky.color.set(light ? 0xf3f7ff : 0xd3e0f0);
    this.sky.intensity = light ? 1 : 0.75;
    this.fill.groundColor.set(light ? 0xe4e5e8 : 0x15181c);
    this.fill.color.set(light ? 0xffffff : 0x8f9cab);
    this.fill.intensity = light ? 0.18 : 0.22;
    this.back.intensity = light ? 0 : 2.4;
    this.pool.userData.on = !light;
    this.pool.visible = !light && this.ground.visible;
    this.ground.material.color.set(light ? 0x12161f : 0x050607);
    this.ground.material.opacity = light ? 0.42 : 0.7;
    this.renderer.toneMappingExposure = light ? 0.92 : 1;
    this.refresh();
  }

  /** The lights and the floor follow the model; `floor` off for what floats (a molecule, an orbit). */
  place(box: THREE.Box3, floor: boolean): void {
    this.ground.visible = floor && !box.isEmpty();
    this.pool.visible = this.ground.visible && !!this.pool.userData.on;
    if (box.isEmpty()) return;
    box.getCenter(this.center);
    const size = box.getSize(new THREE.Vector3());
    const r = (this.radius = Math.max(size.length() / 2, 1e-3));
    this.spread = THREE.MathUtils.clamp((Math.max(size.x, size.y) / Math.max(size.z, 1e-6)) * 1.4, 0.35, 1);
    this.ground.position.set(this.center.x, this.center.y, box.min.z - r * 0.004);
    this.ground.scale.setScalar(r * 14);
    this.pool.position.copy(this.ground.position);
    this.pool.scale.setScalar(Math.max(size.x, size.y, r * 0.5) * 2.2);
    this.back.target.position.copy(this.center);
    this.back.position.copy(this.center).add(new THREE.Vector3(0.75, 0.9, 0.35).multiplyScalar(r * 3));
    for (const l of [this.key, this.sky]) {
      l.target.position.copy(this.center);
      const cam = l.shadow.camera;
      cam.left = cam.bottom = -r * 1.06;
      cam.right = cam.top = r * 1.06;
      cam.near = r * 0.5;
      cam.far = r * 14;
      cam.updateProjectionMatrix();
      l.shadow.normalBias = (r * 2.12) / l.shadow.mapSize.x * 1.4;
      l.shadow.bias = -0.00025;
    }
    this.refresh();
  }

  /** Start the picture again. */
  refresh(): void {
    this.sign = -1;
    this.shadowStage = -1;
  }

  resize(): void {
    const s = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (this.adds) {
      for (const t of [this.shot, ...this.sum]) t.setSize(s.x, s.y);
      this.quick.setSize(Math.ceil(s.x * this.sharp), Math.ceil(s.y * this.sharp));
    }
    this.refresh();
  }

  private aim(l: THREE.DirectionalLight, dir: THREE.Vector3): void {
    l.position.copy(this.center).addScaledVector(dir, this.radius * 3);
  }

  /** Lights for one quick frame: blurred a little, as near to the finished picture as it gets. */
  private lightsStill(): void {
    this.aim(this.key, KEY_DIR);
    this.aim(this.sky, new THREE.Vector3(0.05, 0.05, 1).normalize());
    this.key.shadow.radius = 4;
    this.sky.shadow.radius = 10;
    this.key.shadow.intensity = 0.85;
    this.sky.shadow.intensity = 0.35;
  }

  /** Lights for sample i: a point on the key's soft box, and one direction of the sky. */
  private lightsAt(i: number): void {
    const u = (0.5 + i * 0.7548776662) % 1;
    const v = (0.5 + i * 0.5698402909) % 1;
    const a = u * Math.PI * 2;
    const side = new THREE.Vector3(1, 0, 0).cross(KEY_DIR).normalize();
    const up = KEY_DIR.clone().cross(side);
    const wide = 0.13 * Math.sqrt(v);
    this.aim(this.key, KEY_DIR.clone().addScaledVector(side, Math.cos(a) * wide).addScaledVector(up, Math.sin(a) * wide).normalize());
    const s = (0.25 + i * 0.8191725134) % 1;
    const t = (0.25 + i * 0.6710436067) % 1;
    // Not from near the horizon: those shadows run long and thin, and would show as rays.
    const out = Math.sqrt(s * 0.72 * this.spread);
    const b = t * Math.PI * 2;
    this.aim(this.sky, new THREE.Vector3(Math.cos(b) * out, Math.sin(b) * out, Math.sqrt(1 - out * out)));
    this.key.shadow.radius = 1.4;
    this.sky.shadow.radius = 8;
    this.key.shadow.intensity = this.sky.shadow.intensity = 1;
  }

  /** A number that changes when anything on the stage does. */
  private signature(camera: THREE.PerspectiveCamera): number {
    let h = 7;
    const mix = (v: number) => {
      h = (h * 48271 + Math.round(v * 8192)) % 2147483647;
    };
    // The controls glide to a stop: less than a hair's breadth counts as resting.
    this.world.traverse((o) => {
      if (o === this.key || o === this.sky || o === this.key.target || o === this.sky.target) return;
      mix(o.visible ? 1 : 2);
      const e = o.matrix.elements;
      mix(e[0] + e[5] * 3 + e[10] * 7 + e[1] * 11 + e[2] * 13 + e[6] * 17);
      mix(e[12]);
      mix(e[13]);
      mix(e[14]);
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m || Array.isArray(m)) return;
      // Not the material's own version: three.js raises it by itself while drawing two-sided glass.
      mix(m.opacity + (m.map?.version ?? 0) * 5);
      if (m.color) mix(m.color.r + m.color.g * 3 + m.color.b * 7);
      if (m.emissive) mix(m.emissive.r + m.emissive.g * 3 + m.emissive.b * 7);
      const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
      if (g) mix(g.id + ((g.getAttribute('position') as THREE.BufferAttribute | undefined)?.version ?? 0) * 3);
      const crowd = o as THREE.InstancedMesh;
      if (crowd.isInstancedMesh) {
        mix(crowd.instanceMatrix.version + (crowd.instanceColor?.version ?? 0) * 3);
        mix((g?.getAttribute('aGlow') as THREE.BufferAttribute | undefined)?.version ?? 0);
      }
      const c = m.clippingPlanes?.[0];
      if (c) mix(c.normal.x + c.normal.y * 3 + c.normal.z * 7 + Math.min(c.constant, 1e6) / this.radius);
    });
    this.stage = h;
    for (const e of camera.matrixWorld.elements) mix(Math.abs(e) > 1 ? (e / this.radius) * 0.5 : e * 0.5);
    for (const e of camera.projectionMatrix.elements) mix(Math.min(Math.abs(e), 1e4));
    return h;
  }

  /** Follow the machine: a frame that comes late makes the moving picture coarser, not slower. */
  private keepPace(): void {
    const now = performance.now();
    const dt = now - this.last;
    this.last = now;
    if (dt > 1500) return;
    this.pace += (dt - this.pace) * 0.25;
    const to = this.pace > 45 ? Math.max(0.4, this.sharp * 0.75) : this.pace < 20 ? Math.min(1, this.sharp * 1.1) : this.sharp;
    if (Math.abs(to - this.sharp) < 0.04) return;
    this.sharp = to;
    this.quick.setSize(Math.ceil(this.shot.width * to), Math.ceil(this.shot.height * to));
  }

  private pass(material: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null): void {
    this.sheet.material = material;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.sheet, this.flat);
    this.renderer.setRenderTarget(null);
  }

  private sample(camera: THREE.PerspectiveCamera): void {
    const i = this.n;
    this.lightsAt(i);
    // A part of a pixel to the side each time: smooth edges.
    const size = this.shot;
    const e = camera.projectionMatrix.elements;
    const [x, y] = [e[8], e[9]];
    e[8] += ((((0.5 + i * 0.7548776662) % 1) - 0.5) * 2) / size.width;
    e[9] += ((((0.5 + i * 0.5698402909) % 1) - 0.5) * 2) / size.height;
    this.renderer.setRenderTarget(this.shot);
    this.renderer.shadowMap.needsUpdate = true;
    this.shadowStage = -1;
    this.renderer.render(this.world, camera);
    e[8] = x;
    e[9] = y;
    this.add.uniforms.a.value = this.sum[0].texture;
    this.add.uniforms.b.value = this.shot.texture;
    this.add.uniforms.keep.value = i ? 1 : 0;
    this.pass(this.add, this.sum[1]);
    this.sum.reverse();
    this.n++;
  }

  private present(k: number): void {
    const u = this.show.uniforms;
    u.quick.value = this.quick.texture;
    u.sum.value = this.sum[0].texture;
    u.n.value = Math.max(1, this.n);
    u.k.value = k;
    this.pass(this.show, null);
  }

  /** Draw the stage. `plain`: nothing solid on it: a single pass, without the fine picture. */
  render(camera: THREE.PerspectiveCamera, plain: boolean): void {
    if (this.lite || plain) {
      // Without a graphics card every frame costs whole processor cores: draw only what changed.
      // That holds for an empty stage above all: one left open kept a core and a half busy for hours.
      camera.updateMatrixWorld();
      const sign = this.signature(camera) + (plain ? 0.5 : 0);
      if (sign === this.sign) return plain ? undefined : this.rest(camera);
      this.sign = sign;
      this.n = 0;
      this.restFrom = performance.now();
      this.lightsStill();
      if (plain || this.stage !== this.shadowStage) this.renderer.shadowMap.needsUpdate = true;
      this.shadowStage = plain ? -1 : this.stage;
      this.renderer.render(this.world, camera);
      return;
    }
    camera.updateMatrixWorld();
    const sign = this.signature(camera);
    if (sign !== this.sign) {
      this.sign = sign;
      this.n = 0;
      this.keepPace();
      this.lightsStill();
      if (this.stage !== this.shadowStage) this.renderer.shadowMap.needsUpdate = true;
      this.shadowStage = this.stage;
      this.renderer.setRenderTarget(this.quick);
      this.renderer.render(this.world, camera);
      this.present(0);
      return;
    }
    if (this.n >= (this.sharp < 0.7 ? SAMPLES_SLOW : SAMPLES)) return;
    this.sample(camera);
    // The first few samples are rough: they come in under the quick frame.
    this.present(THREE.MathUtils.smoothstep(this.n, 6, 26));
  }

  /** Without a graphics card: once nothing has moved for a moment, the fine picture is worked out behind the plain one. */
  private rest(camera: THREE.PerspectiveCamera): void {
    if (!this.adds || this.n >= SAMPLES_LITE || performance.now() - this.restFrom < REST_MS) return;
    this.sample(camera);
    if (this.n === SAMPLES_LITE) this.present(1);
  }

  /** The finished picture at once (a thumbnail, a frame of a video). */
  finish(camera: THREE.PerspectiveCamera, samples = SAMPLES): void {
    if (this.lite) {
      this.refresh();
      this.render(camera, false);
      this.refresh();
      return;
    }
    camera.updateMatrixWorld();
    this.n = 0;
    while (this.n < samples) this.sample(camera);
    this.present(1);
    this.refresh();
  }

  dispose(): void {
    for (const t of [this.shot, this.quick, ...this.sum]) t.dispose();
    for (const t of Object.values(this.env)) t.dispose();
    this.add.dispose();
    this.show.dispose();
    this.sheet.geometry.dispose();
    this.pool.geometry.dispose();
    this.pool.material.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
  }
}
