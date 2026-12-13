import type { Kind } from './kit.ts';
import { moleculeKind } from './molecule.ts';
import { simKind } from './sim.ts';
import { circuitKind } from './circuit.ts';
import { opticsKind } from './optics.ts';
import { dataKind } from './data.ts';
import { quantumKind } from './quantum.ts';
import { orbitKind } from './orbit.ts';
import { assemblyKind } from './assembly.ts';
import { missionKind } from './mission.ts';

/** Every kind of result the viewer can show besides solids, by its key in scene.json. */
export const KINDS: Kind[] = [moleculeKind, simKind, circuitKind, opticsKind, dataKind, quantumKind, orbitKind, assemblyKind, missionKind];
