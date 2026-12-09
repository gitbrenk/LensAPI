#!/usr/bin/env sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$script_dir/.."
docker compose up --build --detach
printf 'Poly Lens is starting at http://localhost:8000\n'
