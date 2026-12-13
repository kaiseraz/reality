# ADR 0001: a scene bundle, and every number measured twice

## Context

provebench should let any agent build physical designs and show them in 3D, and it should be usable on its own and later inside Reality. Agents write numbers on what they build; a model's own claim is worth nothing until something else confirms it.

## Decision

1. **The bundle is the contract.** A result is a folder: `model.glb` (one node per part, triangles ordered by B-rep face), `model.step`, `scene.json` (`provebench.scene/1`, see `spec/`) and `checks.json`. The core writes it, the viewer reads it, Reality will store and show it. Nothing else crosses between them.
2. **Agents model in build123d code**, run in the container. It is what models already know best for CAD, and it is exact B-rep geometry with STEP export. Parts are placed in their final position; the bench does not solve constraints.
3. **Faces are referenced as `part#i`**, the index in the part's face list. Agents find them with `find_face` (nearest to a point, by type and radius), which measures distance to the face itself, not to its centre.
4. **Every label is measured twice.** The kernel reads the analytic geometry. The independent check (`verify.py`) reads only the bundle and measures again on the mesh with other methods (fitting circles and planes, mesh volume, connected bodies). It shares no measuring code with the kernel side. Changing `scene.json` by hand does not change the verdict.
5. **The verdict says which way it failed**: a claim that differs from the model (mismatch) is not the same as two methods that disagree (unconfirmed).
6. **Python runs only in Docker**, with pinned versions, so the numbers are the same everywhere and the agent's code runs in a sandbox without network.

## Consequences

- Tori have no mesh fit yet; such labels are reported as unconfirmed rather than verified. Flex bends are cylinders (folds about a straight axis), so they are measured twice.
- The interference check is kernel-only and says so in its method.
- Face indices are stable within a build, not across rebuilds of a changed model; labels are written after the model is final, in the same run.
