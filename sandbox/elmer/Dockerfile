# A second finite-element program, beside CalculiX.
#
# Elmer is somebody else's code — Fortran, written at CSC in Finland, in use for decades — and
# that is the whole reason it is here: two programs agreeing is worth something, one program
# agreeing with itself is not. It comes from the Elmer team's own package source, because no
# distribution carries it. It meshes with its own Gmsh, converts with its own ElmerGrid and
# solves with its own ElmerSolver. The image never sees the network once it is built.
FROM ubuntu:22.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends software-properties-common ca-certificates gnupg dirmngr \
 && add-apt-repository -y ppa:elmer-csc-ubuntu/elmer-csc-ppa \
 && apt-get update \
 && apt-get install -y elmerfem-csc \
 && apt-get install -y --no-install-recommends gmsh python3 python3-numpy python-is-python3 libopenblas0 \
 && apt-get purge -y software-properties-common \
 && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 10001 solver
USER solver
WORKDIR /tmp
