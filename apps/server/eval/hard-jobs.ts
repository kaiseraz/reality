/** A job judged by code against its results: the goal in words and the criteria on the result. */
export interface Job {
  id: string;
  goal: string;
  criteria: Record<string, unknown>[];
}

/**
 * The same fields with tight goals (npm run eval:lessons -- out.json 20 hard, npm run eval:forge): each is reachable,
 * but only with care, so a first try often misses and a lesson has something to teach.
 */
export const HARD_JOBS: Job[] = [
  {
    id: 'rocket',
    goal: 'Design a two-stage rocket on kerosene and liquid oxygen that puts 8 tonnes into a 400 km orbit from 28.5 degrees latitude with a liftoff mass under 250 tonnes and a liftoff thrust-to-weight ratio of at least 1.3. Size the engine first, use its Isp for the staging, then fly it with the acceleration never above 4 g.',
    criteria: [
      { field: 'reaches_orbit', equals: 'true' },
      { field: 'liftoff_mass_kg', max: 250000 },
      { field: 'liftoff_twr', min: 1.3 },
      { field: 'orbit_reached', equals: 'true' },
      { field: 'max_accel_g', max: 4 },
    ],
  },
  {
    id: 'assembly',
    goal: 'Design a pillow-block bearing assembly: a steel base plate (120 x 60 x 12 mm) with four 9 mm mounting holes, an aluminium housing on it with a 28 mm bore along x, a 20 mm steel shaft 140 mm long, two bearings (20 mm bore, 28 mm outside, 12 mm wide) pressed into the bore, and four M8 bolts in the plate holes. Nothing may intersect, every constraint must hold and the total mass must stay under 1.5 kg.',
    criteria: [
      { field: 'interference_count', max: 0 },
      { field: 'design_ok', equals: 'true' },
      { field: 'total_mass_kg', max: 1.5 },
    ],
  },
  {
    id: 'mirror',
    goal: 'Design a dielectric mirror for a 1064 nm Nd:YAG laser from TiO2 and SiO2 layers on glass with at least 99.95 % reflectance at 1064 nm and a high-reflection band at least 150 nm wide, then show by a tolerance analysis with 2 % layer thickness errors that at least 90 % of made mirrors still reflect 99.9 % or more.',
    criteria: [
      { field: 'peak_reflectance', min: 0.9995 },
      { field: 'peak_wavelength_nm', min: 1059, max: 1069 },
      { field: 'bandwidth_nm', min: 150 },
      { field: 'yield', min: 0.9 },
      { field: 'worst_peak_reflectance', min: 0.999 },
    ],
  },
  {
    id: 'ring',
    goal: 'Design a silicon-on-insulator ring resonator filter for 1550 nm with a free spectral range of 10 nm (plus or minus 0.5 nm), a loaded Q above 50000 and an extinction of at least 20 dB at resonance.',
    criteria: [
      { field: 'fsr_nm', min: 9.5, max: 10.5 },
      { field: 'q_loaded', min: 50000 },
      { field: 'extinction_db', min: 20 },
    ],
  },
  {
    id: 'wstate',
    goal: 'Build a four-qubit quantum circuit that prepares the W state (|0001> + |0010> + |0100> + |1000>)/2 and confirm by simulation that the qubits are entangled and each of the four basis states comes out with a probability of one quarter.',
    criteria: [
      { field: 'entangled', equals: 'true' },
      { field: 'top_probability', min: 0.24, max: 0.26 },
    ],
  },
  {
    id: 'molecule',
    goal: 'Propose an orally available small molecule, as SMILES, with a molar mass between 300 and 350 g/mol, logP between 2.0 and 2.5 and a TPSA between 60 and 75 square angstrom, and confirm those properties by calculation.',
    criteria: [
      { field: 'mol_weight', min: 300, max: 350 },
      { field: 'logp', min: 2, max: 2.5 },
      { field: 'tpsa', min: 60, max: 75 },
    ],
  },
  {
    id: 'crystal',
    goal: 'Compute the lattice constant, bulk modulus and cohesive energy of fcc nickel from an interatomic potential, with the lattice constant within 1 % of the measured value and the bulk modulus between 170 and 200 GPa.',
    criteria: [
      { field: 'deviation_percent', max: 1 },
      { field: 'bulk_modulus_GPa', min: 170, max: 200 },
    ],
  },
  {
    id: 'charger',
    goal: 'Design a 30 x 20 mm two-layer single-cell Li-ion charger board with an MCP73831 (SOT23-5) charging at 500 mA from a 2-pin 5 V header, a status LED with its resistor, the input and battery capacitors the datasheet asks for and a 2-pin JST PH battery connector. Route everything with no design-rule violations.',
    criteria: [
      { field: 'design_ok', equals: 'true' },
      { field: 'drc_violations', max: 0 },
    ],
  },
];
