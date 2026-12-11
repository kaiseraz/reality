import type { Job } from './hard-jobs.ts';

/** The latest checked value of each field the mission produced (as the criteria read them). */
export type Values = Record<string, unknown>;

/**
 * A job whose parts hang on each other, judged beyond pass or fail: how good the design is
 * (quality, 0 to 1) and whether the numbers of its parts agree with each other (consistency).
 */
export interface DeepJob extends Job {
  /** 0 (just passing) to 1 (as good as a careful expert gets), from the checked values. */
  quality(v: Values): number;
  /** Whether the parts agree with each other; null when a part is missing. */
  consistent(v: Values): boolean | null;
}

const num = (v: Values, f: string): number | null => {
  const x = Number(v[f]);
  return v[f] === undefined || v[f] === null || !Number.isFinite(x) ? null : x;
};
const clamp = (x: number) => Math.max(0, Math.min(1, x));
/** 1 in the middle of [lo, hi], 0 at either edge or outside. */
const centred = (x: number | null, lo: number, hi: number) =>
  x === null ? 0 : clamp(1 - Math.abs(x - (lo + hi) / 2) / ((hi - lo) / 2));

export const DEEP_JOBS: DeepJob[] = [
  {
    id: 'launcher',
    goal: 'Design a two-stage kerosene / liquid-oxygen launcher that puts 10 tonnes into a 400 km circular orbit from 28.5 degrees latitude. Size its engine (rocket_engine), stage the vehicle with that engine’s Isp and thrust (launch_vehicle), fly it to orbit with the acceleration never above 4 g (ascent_trajectory), and size its propellant tanks for the loads of that flight (rocket_tanks). Liftoff mass at most 320 tonnes, liftoff thrust-to-weight at least 1.3, propellant left at orbit, no tank may buckle, and the tank structure must fit inside the dry mass the staging assumed. Lighter at liftoff is better.',
    criteria: [
      { field: 'reaches_orbit', equals: 'true' },
      { field: 'liftoff_mass_kg', max: 320000 },
      { field: 'liftoff_twr', min: 1.3 },
      { field: 'orbit_reached', equals: 'true' },
      { field: 'max_accel_g', max: 4 },
      { field: 'propellant_margin_kg', min: 0 },
      { field: 'buckling_ok', equals: 'true' },
    ],
    quality: (v) => {
      const m = num(v, 'liftoff_mass_kg');
      return m === null ? 0 : clamp((320000 - m) / 60000);
    },
    consistent: (v) => {
      const tanks = num(v, 'tank_mass_total_kg');
      const dry = num(v, 'dry_total_kg');
      return tanks === null || dry === null ? null : tanks <= dry;
    },
  },
  {
    id: 'charger_case',
    goal: 'Design a 30 x 20 mm two-layer single-cell Li-ion charger board (MCP73831 in SOT23-5 charging at 500 mA, a 2-pin 5 V input header, a status LED with its resistor, the input and battery capacitors the datasheet asks for, a 2-pin JST PH battery connector), routed with no design-rule violations, and an enclosure for that board as an assembly (design_assembly): a base and a lid with walls at least 1.5 mm thick, the board as a 30 x 20 x 1.6 mm part resting on standoffs inside, held by screws, nothing intersecting, the outside at most 40 x 30 x 16 mm and the whole assembly under 25 g. Lighter is better.',
    criteria: [
      { field: 'drc_violations', max: 0 },
      { field: 'unconnected_items', max: 0 },
      { field: 'board_width_mm', min: 29.5, max: 30.5 },
      { field: 'board_height_mm', min: 19.5, max: 20.5 },
      { field: 'interference_count', max: 0 },
      { field: 'requirements_met', equals: 'true' },
      { field: 'total_mass_kg', max: 0.025 },
      { field: 'extent_x_mm', max: 40 },
      { field: 'extent_y_mm', max: 30 },
      { field: 'extent_z_mm', max: 16 },
    ],
    quality: (v) => {
      const m = num(v, 'total_mass_kg');
      return m === null ? 0 : clamp((0.025 - m) / 0.013);
    },
    consistent: (v) => {
      const [bw, bh, x, y] = [
        'board_width_mm',
        'board_height_mm',
        'extent_x_mm',
        'extent_y_mm',
      ].map((f) => num(v, f));
      if (bw == null || bh == null || x == null || y == null) return null;
      // The enclosure holds the board with its walls around it.
      return x >= bw + 3 && y >= bh + 3;
    },
  },
  {
    id: 'cavity',
    goal: 'For an external-cavity laser at 1550 nm design (a) a silicon-on-insulator ring resonator filter with a free spectral range of 10 nm (plus or minus 0.5 nm), a loaded Q above 60000 and at least 20 dB extinction, and (b) a TiO2 / SiO2 end mirror on glass that reflects at least 99.99 % at the ring’s resonance, with a fabrication tolerance analysis at 2 % layer thickness error (sigma) in which at least 95 % of made mirrors still reflect 99.9 % or more. The mirror’s peak must sit within 5 nm of the ring’s resonance. Higher yield and higher Q are better.',
    criteria: [
      { field: 'fsr_nm', min: 9.5, max: 10.5 },
      { field: 'q_loaded', min: 60000 },
      { field: 'extinction_db', min: 20 },
      { field: 'peak_reflectance', min: 0.9999 },
      { field: 'yield', min: 0.95 },
      { field: 'mean_peak_reflectance', min: 0.999 },
    ],
    quality: (v) => {
      const q = num(v, 'q_loaded');
      const y = num(v, 'yield');
      return (
        ((q === null ? 0 : clamp((q - 60000) / 90000)) +
          (y === null ? 0 : clamp((y - 0.95) / 0.05))) /
        2
      );
    },
    consistent: (v) => {
      const ring = num(v, 'resonance_nm');
      const mirror = num(v, 'peak_wavelength_nm');
      const sigma = num(v, 'sigma_nm');
      if (ring === null || mirror === null || sigma === null) return null;
      // 2 % of a quarter-wave TiO2 layer at 1550 nm is about 3.3 nm.
      return Math.abs(ring - mirror) <= 5 && sigma >= 3.3;
    },
  },
  {
    id: 'drug',
    goal: 'Propose an orally available small molecule, as SMILES, that meets all of these at once and confirm them by calculation: molar mass 300 to 350 g/mol, logP 2.0 to 2.5, TPSA 60 to 75 square angstrom, 1 or 2 hydrogen-bond donors, 4 to 6 hydrogen-bond acceptors and at most 5 rotatable bonds. Values near the middle of each window are better.',
    criteria: [
      { field: 'mol_weight', min: 300, max: 350 },
      { field: 'logp', min: 2, max: 2.5 },
      { field: 'tpsa', min: 60, max: 75 },
      { field: 'h_donors', min: 1, max: 2 },
      { field: 'h_acceptors', min: 4, max: 6 },
      { field: 'rotatable_bonds', max: 5 },
    ],
    quality: (v) =>
      (centred(num(v, 'mol_weight'), 300, 350) +
        centred(num(v, 'logp'), 2, 2.5) +
        centred(num(v, 'tpsa'), 60, 75)) /
      3,
    consistent: (v) => (v.smiles === undefined ? null : true),
  },
  {
    id: 'wstate5',
    goal: 'Build a five-qubit quantum circuit that prepares the W state (|00001> + |00010> + |00100> + |01000> + |10000>) / sqrt(5) exactly, with at most 30 gates, and confirm by simulation that the qubits are entangled and each of the five basis states comes out with a probability of one fifth. Fewer gates are better.',
    criteria: [
      { field: 'entangled', equals: 'true' },
      { field: 'top_probability', min: 0.195, max: 0.205 },
      { field: 'gates', max: 30 },
    ],
    quality: (v) => {
      const g = num(v, 'gates');
      return g === null ? 0 : clamp((30 - g) / 15);
    },
    consistent: (v) => {
      const q = num(v, 'qubits');
      const s = num(v, 'entropy_bits');
      if (q === null || s === null) return null;
      // Five equal outcomes carry log2(5) bits; four or six would not.
      return q === 5 && Math.abs(s - Math.log2(5)) < 0.05;
    },
  },
  {
    id: 'subwoofer',
    goal: 'Design an active low-pass filter for a subwoofer, in front of its power amplifier: corner frequency (-3 dB) at 120 Hz within 5 %, at least 24 dB down at 500 Hz, with an op-amp on +-12 V, resistors from the E24 series and capacitors from the E12 series. Simulate the real circuit with these part values (an ideal op-amp model is fine) and report its corner as cutoff_hz and its attenuation at 500 Hz as attenuation_500hz_db (positive dB). More attenuation at 500 Hz is better.',
    criteria: [
      { field: 'cutoff_hz', target: 120, tolerancePercent: 5 },
      { field: 'attenuation_500hz_db', min: 24 },
    ],
    quality: (v) => {
      const a = num(v, 'attenuation_500hz_db');
      return a === null ? 0 : clamp((a - 24) / 24);
    },
    consistent: (v) => {
      const fc = num(v, 'cutoff_hz');
      const a = num(v, 'attenuation_500hz_db');
      if (fc === null || a === null) return null;
      // A filter of order n falls about 20 n dB per decade: 500 Hz is log10(500/fc) decades above.
      const decades = Math.log10(500 / fc);
      return a > 3 && a < 20 * 6 * decades + 6;
    },
  },
  {
    id: 'water',
    goal: 'Optimise the geometry of the water molecule at the Hartree-Fock level with the cc-pVDZ basis set (all electrons, no frozen core) with a real quantum chemistry program, and report its O-H bond length as oh_bond_angstrom, its H-O-H angle as hoh_angle_deg and its dipole moment at that geometry as dipole_debye. Give the total energy as energy_hartree too.',
    criteria: [
      { field: 'oh_bond_angstrom', target: 0.9463, tolerancePercent: 0.3 },
      { field: 'hoh_angle_deg', min: 104.3, max: 105.0 },
      { field: 'dipole_debye', target: 2.044, tolerancePercent: 2 },
    ],
    quality: (v) => (num(v, 'energy_hartree') === null ? 0.5 : 1),
    consistent: (v) => {
      const e = num(v, 'energy_hartree');
      // HF/cc-pVDZ water lies near -76.027 hartree; another method or basis would be far off.
      return e === null ? null : Math.abs(e - -76.0268) < 0.01;
    },
  },
  {
    // Needs a molecular dynamics program (LAMMPS is in Debian); no lab engine covers one. The
    // targets are the lattice sum of the law as stated, minimised by hand: a = 1.54960 sigma,
    // E = -8.09962 epsilon per atom.
    id: 'argon',
    goal: 'Model solid argon as an FCC crystal at 0 K with the Lennard-Jones potential, epsilon = 0.0104 eV and sigma = 3.40 Angstrom, cut off at 2.5 sigma (plain truncation: no shift, no tail correction), with a real molecular dynamics program. Find the lattice constant that minimises the energy and report it as lattice_constant_angstrom, the energy per atom there as energy_ev_per_atom, and the nearest-neighbour distance as nearest_neighbour_angstrom.',
    criteria: [
      { field: 'lattice_constant_angstrom', target: 5.2686, tolerancePercent: 0.3 },
      { field: 'energy_ev_per_atom', target: -0.08424, tolerancePercent: 1 },
    ],
    quality: (v) => (num(v, 'nearest_neighbour_angstrom') === null ? 0.5 : 1),
    consistent: (v) => {
      const a = num(v, 'lattice_constant_angstrom');
      const d = num(v, 'nearest_neighbour_angstrom');
      // In an FCC crystal the nearest neighbours sit at a / sqrt(2).
      return a === null || d === null ? null : Math.abs(d - a / Math.SQRT2) < 0.002 * a;
    },
  },
  {
    id: 'germanium',
    goal: 'Compute the equilibrium lattice constant of germanium in the diamond structure with density functional theory, PBE exchange-correlation, from first principles (no measured value as the answer). Report it as lattice_constant_angstrom, the nearest-neighbour distance as nearest_neighbour_angstrom and the bulk modulus as bulk_modulus_gpa.',
    // Haas, Tran and Blaha, PRB 79, 085104 (2009): PBE gives 5.763 Angstrom (measured: 5.652).
    // The criterion is the PBE value: an answer near the measured one did not compute PBE.
    criteria: [{ field: 'lattice_constant_angstrom', target: 5.763, tolerancePercent: 1 }],
    quality: (v) => (num(v, 'bulk_modulus_gpa') === null ? 0.5 : 1),
    consistent: (v) => {
      const a = num(v, 'lattice_constant_angstrom');
      const d = num(v, 'nearest_neighbour_angstrom');
      // In the diamond structure the nearest neighbours sit at a * sqrt(3) / 4.
      return a === null || d === null ? null : Math.abs(d - (a * Math.sqrt(3)) / 4) < 0.002 * a;
    },
  },
];
