# Base image for a bot's own computer: an open-source sandbox desktop (upstream in README) plus the
# engineering tools that make work visible — FreeCAD and KiCad on the X desktop, and
# CadQuery on the system Python the sandbox runs. Without this layer every fresh
# computer re-installs ~1.5 GB of CAD packages through the gateway before a demo can
# start (see "warm computers" in docs). Build:
#   docker build -t reality-computer:dev sandbox/computer
# and set COMPUTER_IMAGE=reality-computer:dev. (npm run computer:build passes the Provebench
# viewer as the build context "provebench".)

# Provebench, the lab bench app on the desktop: its viewer built once into static files.
FROM node:22-slim AS provebench-viewer
WORKDIR /viewer
COPY --from=provebench viewer/ ./
RUN npm install --no-save --no-package-lock --no-audit --no-fund three@0.170.0 vite@6.3.5 \
    && npx vite build --outDir /app \
    && test -s /app/index.html

FROM ghcr.io/agent-infra/sandbox:1.11.0

USER root

# FreeCAD for STEP assemblies, KiCad for boards and schematics, pip for CadQuery.
# --no-install-recommends keeps the extra desktops and docs out of the layer.
# Ubuntu 22.04 ships KiCad 6.0, which cannot open the KiCad 9 boards the lab writes (and its
# first start asks to configure a settings path). KiCad 9 comes from the project's own PPA, built
# against Ubuntu's OpenCASCADE 7.5, which Ubuntu's FreeCAD 0.19 uses too: the two install together.
# (FreeCAD 0.21 from its maintainers' PPA needs OpenCASCADE 7.6 and cannot.)
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       software-properties-common ca-certificates gnupg \
    && add-apt-repository -y ppa:kicad/kicad-9.0-releases \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       freecad \
       kicad \
       python3-pip \
    && rm -rf /var/lib/apt/lists/*

# KiCad asks which settings to start with on its very first launch, which would sit in front
# of every board a bot opens. A settings folder in the skeleton home skips that.
RUN mkdir -p /etc/skel/.config/kicad/9.0 \
    && printf '{"meta":{"filename":"kicad_common.json","version":3}}' > /etc/skel/.config/kicad/9.0/kicad_common.json

# A way to press keys in a window: after a board opens, Alt+3 brings up KiCad's 3D viewer,
# where the lab's part models show. Its own layer, so the big one above stays cached.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends xdotool \
    && rm -rf /var/lib/apt/lists/*

# Eyes that can measure: a bot reads the screen with OCR to get the exact position of a button,
# since judging pixels from a picture alone misses small targets.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tesseract-ocr scrot imagemagick \
    && rm -rf /var/lib/apt/lists/*

# CadQuery on the interpreter the sandbox uses, wheels only: the OCP kernel is a
# binary wheel, nothing has to compile.
RUN python3 -m pip install --no-cache-dir --only-binary=:all: cadquery \
    && python3 -c "import cadquery; print('cadquery', cadquery.__version__)"

# STEP assemblies keep their part names only if FreeCAD does not merge them into one
# compound on import. The preference file turns that off; it is seeded into every new
# desktop home (the sandbox entrypoint runs `useradd --create-home`, which copies
# /etc/skel) and copied again on start for existing homes.
COPY freecad-user.cfg /opt/reality/freecad-user.cfg
# The same for KiCad: its settings and library tables, copied into the home at every start since
# the home is not built from /etc/skel. Without them KiCad asks how to configure itself, and the PCB
# editor asks for a library table, in front of every board a bot opens. The tables here are empty;
# the layer below replaces them with the ones naming KiCad's official libraries.
COPY kicad /opt/reality/kicad

# KiCad's official libraries: symbols, footprints and 3D models, so a bot that draws a schematic
# or edits a board by hand uses the real parts (XT60, MOSFETs, regulators) and the 3D viewer shows
# real bodies. Its own layer, last of the big ones, so the layers above stay cached. The library
# tables then name every library (KiCad's own templates) instead of none.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       kicad-symbols kicad-footprints kicad-packages3d \
    && rm -rf /var/lib/apt/lists/* \
    && test -s /usr/share/kicad/template/fp-lib-table \
    && test -s /usr/share/kicad/template/sym-lib-table \
    && cp /usr/share/kicad/template/fp-lib-table /usr/share/kicad/template/sym-lib-table /opt/reality/kicad/ \
    && grep -q '(lib (name Connector_AMASS)' /opt/reality/kicad/fp-lib-table \
    && test -s /usr/share/kicad/footprints/Connector_AMASS.pretty/AMASS_XT60-M_1x02_P7.20mm_Vertical.kicad_mod

COPY freecad-user.cfg /etc/skel/.FreeCAD/user.cfg
COPY freecad-user.cfg /etc/skel/.config/FreeCAD/user.cfg

# The browser searches with DuckDuckGo, which every computer may reach: Google is not allowed,
# so a search typed into the address bar used to end on an error page.
COPY browser-search.json /etc/chromium/policies/managed/reality-search.json

# The sandbox's own entrypoint (/opt/gem/run.sh) creates the `gem` desktop user at
# container start; do not switch USER here or the image cannot start (the user does
# not exist in /etc/passwd yet). Tools stay readable for it under /usr.

# The two that must work together: KiCad 9 (it opens the lab's boards) and FreeCAD on the same
# OpenCASCADE. A build that lost either fails here, not on a bot's screen.
RUN kicad-cli version | grep -q '^9\.' \
    && python3 -c "import sys; sys.path.append('/usr/lib/freecad-python3/lib'); import FreeCAD, Part; print('FreeCAD', FreeCAD.Version()[:2])"

# A desk to start from: icons for the programs (Browser, Provebench, FreeCAD, KiCad) on a dark
# background, drawn by PCManFM. A bot opens what it needs; nothing sits in front at the start.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends pcmanfm librsvg2-common x11-utils \
    && rm -rf /var/lib/apt/lists/*
COPY --from=provebench-viewer /app /opt/reality/provebench/app
COPY provebench/serve.py provebench/icon.svg /opt/reality/provebench/
COPY provebench/provebench /usr/local/bin/provebench
COPY provebench/browser /usr/local/bin/reality-browser
COPY desktop /opt/reality/desktop
RUN chmod 755 /usr/local/bin/provebench /usr/local/bin/reality-browser \
    && sed -i 's/\r$//' /usr/local/bin/provebench /usr/local/bin/reality-browser /opt/reality/provebench/serve.py \
    && python3 -c "import ast; ast.parse(open('/opt/reality/provebench/serve.py').read())" \
    && command -v pcmanfm

# Programs can say which buttons, fields and menus they show (the accessibility bus, as for people
# who cannot see the screen). The little local model that clicks for a bot reads them there, by name
# instead of by picture. Its own small layer, last, so an existing image only gains this step.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       at-spi2-core gir1.2-atspi-2.0 libatk-adaptor libgail-common python3-gi python3-pyatspi \
    && rm -rf /var/lib/apt/lists/* \
    && /usr/bin/python3 -c "import pyatspi"
