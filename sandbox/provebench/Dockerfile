# The lab bench (packages/provebench) as a Reality sandbox: build123d on OpenCascade, the bench that
# measures every number twice, ngspice, RDKit and SciPy. Built from the package folder:
#   docker build -f sandbox/provebench/Dockerfile -t reality-provebench:dev packages/provebench
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libxrender1 ngspice \
 && rm -rf /var/lib/apt/lists/*

# Pinned like provebench's own image, so the numbers are the same here and there.
RUN pip install --no-cache-dir build123d==0.14.0 trimesh==5.2.5 jsonschema mcp==2.3.0 shapely==2.0.6 \
 && pip install --no-cache-dir rdkit==2026.3.6 scipy==1.18.1

COPY core/ /opt/provebench/core/
COPY spec/ /opt/provebench/spec/
RUN pip install --no-cache-dir --no-deps /opt/provebench/core \
 && python -c "import provebench, build123d, OCP; print('provebench ready')"

# The runner starts `python -I /input/main.py` as the same unprivileged user as the other
# sandboxes; HOME is /tmp at run time (a tmpfs). No entrypoint of provebench's own.
RUN useradd --uid 10001 --no-create-home --home-dir /tmp sandbox || true
USER sandbox
WORKDIR /tmp
ENTRYPOINT []
CMD ["python", "--version"]
