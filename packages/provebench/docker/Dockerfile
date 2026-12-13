# provebench core: Python + build123d (OpenCascade) + the MCP server.
# Build from the repository root: docker build -f docker/Dockerfile -t provebench:dev .
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libxrender1 ngspice \
 && rm -rf /var/lib/apt/lists/*

# Pinned, so a rebuild gives the same kernel and the same numbers.
RUN pip install --no-cache-dir build123d==0.14.0 trimesh==5.2.5 jsonschema mcp==2.3.0 pytest shapely==2.0.6 imageio-ffmpeg==0.5.1
# Science kinds: RDKit builds and embeds molecules (and is the second opinion on formula and mass), SciPy integrates.
RUN pip install --no-cache-dir rdkit==2026.3.6 scipy==1.18.1

WORKDIR /opt/provebench
COPY core/ /opt/provebench/core/
COPY spec/ /opt/provebench/spec/
COPY examples/ /opt/provebench/examples/
RUN pip install --no-cache-dir --no-deps /opt/provebench/core

RUN useradd -m bench && mkdir -p /work/out && chown -R bench /work
USER bench
WORKDIR /work
ENV PROVEBENCH_OUT=/work/out
ENTRYPOINT ["provebench"]
CMD ["--help"]
