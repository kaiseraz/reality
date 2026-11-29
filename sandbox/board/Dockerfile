# The board lab: printed circuit boards the way a professional makes them, under the same lockdown
# as the other sandboxes (no network, read-only, no capabilities, limits; see the runner).
#   KiCad 9 with its Python API (pcbnew) and the official libraries: real footprints with their
#   courtyards, silkscreen and 3D models, copper zones filled by KiCad, its own design-rule check,
#   Gerbers, and photo-real renders (kicad-cli pcb render).
#   Freerouting, the autorouter KiCad itself connects to, on Java 21.
# Build:
#   docker build -t reality-board:dev sandbox/board
FROM kicad/kicad:9.0.9-full

USER root

# Java 21 (Eclipse Temurin, the OpenJDK build of Adoptium): Freerouting 2 needs it, Debian 12 has 17.
RUN apt-get update \
    && apt-get install -y --no-install-recommends wget apt-transport-https gpg ca-certificates \
    && wget -qO - https://packages.adoptium.net/artifactory/api/gpg/key/public \
       | gpg --dearmor -o /usr/share/keyrings/adoptium.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/adoptium.gpg] https://packages.adoptium.net/artifactory/deb bookworm main" \
       > /etc/apt/sources.list.d/adoptium.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends temurin-21-jre \
    && rm -rf /var/lib/apt/lists/*

# Freerouting, a fixed release, checked by its digest.
ARG FREEROUTING_VERSION=2.1.0
ARG FREEROUTING_SHA256=2c07d58f75dac03782664081e7a58b41c25400d871a9fcf166a2ea6fe60d5def
RUN mkdir -p /opt/freerouting \
    && wget -qO /opt/freerouting/freerouting.jar \
       "https://github.com/freerouting/freerouting/releases/download/v${FREEROUTING_VERSION}/freerouting-${FREEROUTING_VERSION}.jar" \
    && echo "$FREEROUTING_SHA256  /opt/freerouting/freerouting.jar" | sha256sum -c - \
    && java -version

# The runner starts `python -I -`; KiCad's Python is the system one.
RUN ln -sf /usr/bin/python3 /usr/local/bin/python \
    && python -c "import pcbnew; print('pcbnew', pcbnew.Version())" \
    && kicad-cli version

# The same unprivileged user as the other sandboxes. HOME is /tmp at run time (a tmpfs), where
# KiCad keeps its settings.
RUN useradd --uid 10001 --no-create-home --home-dir /tmp sandbox || true
USER sandbox
WORKDIR /tmp
