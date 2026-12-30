#!/usr/bin/env bash
# Writes the version into both implementations before they are built: set-version.sh 1.2.3
set -euo pipefail
version="${1:?usage: set-version.sh <version>}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "not a version: $version" >&2; exit 1; }
cd "$(dirname "$0")/.."
for file in src/version.ts blood/version.blood; do
  # A temporary file, because `sed -i` differs between GNU and BSD.
  sed "s/0\.0\.0-development/$version/" "$file" > "$file.new"
  mv "$file.new" "$file"
  grep -q "\"$version\"" "$file" || { echo "version not written to $file" >&2; exit 1; }
done
