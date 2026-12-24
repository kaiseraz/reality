# Elmer, the second structural program

A second opinion on a beam, from code nobody here wrote: ElmerSolver, from CSC in Finland.
It writes its own geometry, meshes it with its own Gmsh, converts with ElmerGrid and solves —
nothing of our setup reaches it but the shape, the material and the load.

Built from the Elmer team's own package source, because no distribution carries it. After the
build it never sees the network again.

    docker build -t reality-instrument-elmer:dev sandbox/elmer

About 1.45 GB. Absent from a machine, a run loses the comparison, not a number — and nothing it
says counts until it has passed the case in `ELMER_OPINION` (apps/server/src/lab/solver.ts):
a 400 mm steel cantilever against the closed form.
