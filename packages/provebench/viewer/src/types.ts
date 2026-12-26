/** scene.json, format provebench.scene/1 (see spec/scene.schema.json). */

export type Vec3 = [number, number, number];

export interface Box3Json {
  min: Vec3;
  max: Vec3;
}

export interface FaceRange {
  i: number;
  type: string;
  start: number;
  count: number;
}

export interface PartJson {
  id: string;
  name: string;
  group: string;
  material: string;
  color?: string;
  description?: string;
  volume_mm3: number;
  mass_g: number | null;
  valid?: boolean;
  bounds: Box3Json;
  faces: FaceRange[];
  /** An equal part whose mesh and faces this one shares, placed elsewhere. */
  like?: string;
  explode?: { dir: Vec3; distance: number; order?: number };
}

export type LabelStatus = 'verified' | 'mismatch' | 'unconfirmed' | 'error' | 'note' | 'pending';

export interface AnnotationJson {
  id: string;
  label: string;
  note?: string;
  kind: string;
  refs: string[];
  axis?: string | null;
  unit: string;
  claim: number | null;
  tolerance?: number | null;
  kernel: number | null;
  mesh: number | null;
  status: LabelStatus;
  reason?: string;
  anchor: { part: string; point: Vec3; normal?: Vec3 };
  on_model?: boolean;
}

export interface CheckItem {
  id: string;
  title: string;
  ok: boolean;
  method: string;
  detail?: string;
  refs?: string[];
}

export interface FlexOpJson {
  op: 'straight' | 'turn' | 'bend';
  length: number;
  deg: number;
  r: number;
  name?: string;
  s0: number;
  run?: number;
  part?: string;
}

export interface FlexStripJson {
  id: string;
  width: number;
  start: [number, number];
  heading: number;
  parent?: string | null;
  at: number;
  side: 'left' | 'right';
  ops: FlexOpJson[];
  runs: { index: number; part: string }[];
}

export interface FlexJson {
  id: string;
  thickness: number;
  stackup: { name: string; material: string; thickness: number }[];
  use: string;
  min_bend_radius: number;
  strips: FlexStripJson[];
  mounts: { kind: string; name: string; strip: string; run: number; run_part: string; parts: string[] }[];
  flat?: {
    outline: [number, number][];
    area_mm2: number;
    bends?: { name: string; zone: [number, number][] }[];
    mounts?: { kind: string; side: string; outline: [number, number][] }[];
  };
  callouts?: { title: string; subtitle: string; view: string; part: string }[];
}

export interface RuleJson {
  id: string;
  label: string;
  kind: string;
  refs: string[];
  min: number | null;
  max: number | null;
  source: string;
  kernel: number | null;
  mesh: number | null;
  status: LabelStatus;
  reason: string;
}

export interface DrawingJson {
  file: string;
  pdf?: string;
  title: string;
  number: string;
  sheet: string;
  size: [number, number];
  scale: string;
  steps: string[];
  dimensions: { n: number; label: string; annotation: string; check: string; text: string; view: string; kind: string; claim: number | null; step: number }[];
}

/** A slot of a sketch: the profile of a part nobody has built yet. */
export interface SketchSlotJson {
  id: string;
  name: string;
  in: string | null;
  job: string;
  material: string;
  builder: string;
  state: 'sketch' | 'working' | 'real';
  /** Other slots are inside it: only they are built. */
  divided: boolean;
  parts: string[];
  count?: number;
  size?: number[];
  volume_cm3?: number;
  max_mass_g?: number;
  /** What its real part weighs. */
  mass_g?: number;
  /** What the finished part has to prove before it goes in. */
  proofs?: { id: string; what: string; field: string; min?: number; max?: number; target?: number; equals?: string }[];
  /** Or why fitting is all it has to do. */
  fit_only?: string;
  /** The newest part handed in for it, and how it did. */
  progress?: {
    passed: number;
    total: number;
    version: number;
    status: 'fitted' | 'rejected' | 'outdated';
    why: string;
    checks: { id: string; title: string; ok: boolean; detail: string }[];
  };
}

export interface SketchJson {
  slots: SketchSlotJson[];
  interfaces: { id: string; name: string; kind: string; text: string; between: [string, string]; carries: string; note: string; ok: boolean; points: Vec3[] }[];
  mass_g: number;
  size: Vec3;
  /** What each slot is drawn with: points and triangles about its own axis. */
  meshes: Record<string, { p: number[]; t: number[] }>;
  /** Which mesh a part is, and its 4×4 matrix, column by column. */
  place: Record<string, [string, number[]]>;
  /** Parts that lie round others: opened up so that what is inside shows. */
  shells: string[];
}

export interface SceneJson {
  sketch?: SketchJson;
  drawing?: DrawingJson;
  flex?: FlexJson;
  pcb?: PcbJson;
  rules?: RuleJson[];
  format: 'provebench.scene/1';
  title: string;
  description?: string;
  units: 'mm';
  created?: string;
  generator?: string;
  files: { glb?: string; step?: string; checks?: string; extra?: { label: string; file: string }[] };
  bounds?: Box3Json;
  groups: { id: string; name: string; color: string; parent?: string }[];
  parts: PartJson[];
  annotations: AnnotationJson[];
  checks: {
    summary: { passed: number; failed: number; verified?: number; mismatch?: number; unconfirmed?: number; pending?: number; preview?: boolean };
    items: CheckItem[];
  };
}

export interface PcbLayerJson {
  name: string;
  kind: 'signal' | 'plane';
  net: string;
  part: string;
  top: number;
  bottom: number;
  copper: number;
  dielectric: number;
  color: string;
  ink: string;
  art: string;
  kicad: string;
}

export interface PcbJson {
  id: string;
  title: string;
  size: [number, number];
  thickness: number;
  corner: number;
  holes: [number, number][];
  hole_d: number;
  layers: PcbLayerJson[];
  components: { ref: string; value: string; mark?: string; kind: string; package: string; side: 'top' | 'bottom'; at: [number, number]; part: string; pins: number }[];
  rules: { track: number; clearance: number; via: number; drill: number };
  stats: { components: number; nets: number; tracks: number; vias: number; length_mm: number; pins: number };
  /** While a bot places and routes it live: how far it is. Gone once the board is built. */
  live?: { stage: 'placing' | 'routing' | 'routed'; pass?: number; passes?: number; done?: number; total?: number; net?: string; failed?: number };
  /** Copper pads: [layer index, x, y, w, h]. */
  pads?: [number, number, number, number, number][];
  checks: {
    clearance: { rule: number; geos: number | null; own: number | null };
    holes: { rule: number; geos: number | null; own: number | null; count: number };
    open: { geos: string[]; own: string[] };
    shorts: { geos: unknown[]; own: unknown[] };
    unrouted: string[];
    layers: { layer: string; kind: string; net?: string; clearance_geos: number | null; clearance_own: number | null; length_mm?: number }[];
  } | null;
  spread: number;
  tracks: { net: string; layer: string; w: number; pts: [number, number][] }[];
  vias: [string, number, number][];
  via_d: number;
  callouts: { title: string; subtitle: string; view: string; part: string }[];
}
