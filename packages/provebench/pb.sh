#!/bin/sh
# Run provebench from this checkout (live code in core/) inside the provebench:dev image.
# Build the image once: docker build -f docker/Dockerfile -t provebench:dev .
export MSYS_NO_PATHCONV=1
exec docker run --rm -i -u root -e HOME=/tmp -v "$(pwd -W 2>/dev/null || pwd):/w" -w /w \
  -e PYTHONPATH=/w/core -e PROVEBENCH_OUT=/w/out --entrypoint python provebench:dev -m provebench "$@"
