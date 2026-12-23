#!/usr/bin/env bash
# Prints the SHA-256 of every file in a build, sorted by path, in `sha256sum` format.
# CI publishes this list for each deploy and checks the live site against it; you can
# check it yourself against the live site or your own build.
#
#   scripts/hash-dist.sh [dist]
set -euo pipefail
cd "${1:-dist}"

# xargs runs an external program, so pick one rather than defining a shell function.
if command -v sha256sum >/dev/null; then SUM=(sha256sum); else SUM=(shasum -a 256); fi

find . -type f ! -name '.*' -print0 | LC_ALL=C sort -z | xargs -0 "${SUM[@]}" | sed 's#  \./#  #'
