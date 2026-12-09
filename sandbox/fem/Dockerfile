# The structures lab: parts computed the way an engineer checks them, under the same lockdown as
# the other sandboxes (no network, read-only, no capabilities, limits; see the runner).
#   FreeCAD (headless, its Python API) builds the solid and its FEM analysis,
#   Gmsh meshes it into second-order tetrahedra, CalculiX solves it (linear static, frequencies).
# Build:
#   docker build -t reality-fem:dev sandbox/fem
FROM debian:bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       freecad-python3 calculix-ccx gmsh python3-numpy ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# The runner starts `python -I -`; FreeCAD's modules load from its library folder.
ENV PYTHONPATH=/usr/lib/freecad-python3/lib:/usr/share/freecad/Ext:/usr/share/freecad/Mod/Fem:/usr/share/freecad/Mod
RUN ln -sf /usr/bin/python3 /usr/local/bin/python \
    && python3 -c "import sys; sys.path.append('/usr/lib/freecad-python3/lib'); import FreeCAD, Part, Fem; print('FreeCAD', FreeCAD.Version()[:3])" \
    && ccx -v 2>&1 | head -2; gmsh --version

# The same unprivileged user as the other sandboxes. HOME is /tmp at run time (a tmpfs).
RUN useradd --uid 10001 --no-create-home --home-dir /tmp sandbox || true
USER sandbox
WORKDIR /tmp
