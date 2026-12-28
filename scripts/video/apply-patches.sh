#!/bin/bash
set -euo pipefail
# Applies one platform's local patches (scripts/video/patches.txt) to a stable-diffusion.cpp checkout,
# in the list's order. A build can run it again: CI prepares the source, then Gradle does.
#
# A later patch can change the lines an earlier one wrote, and then git cannot see that the earlier one is there.
# So the patches in the tree come off newest first, whichever platform put them there, and go back on in order with
# this platform's. A tree that is already right is left alone, so nothing rebuilds.
#
#   apply-patches.sh <android|ios> <source>   apply them
#   apply-patches.sh --list <android|ios>     print each patch's path, for a build key
VIDEO="$(cd "$(dirname "$0")" && pwd)"
# Prints "<target> <patch path>" for each of the platform's patches, or for every patch ("all").
patches() {
  local target patch platforms
  while read -r target patch platforms; do
    case "$target" in ''|'#'*) continue ;; esac
    case "$1:,$platforms," in all:*|*",$1,"*) echo "$target $VIDEO/$patch" ;; esac
  done < "$VIDEO/patches.txt"
}
# What the tree is now, and what it was asked to be: the same twice means there is nothing to do.
state() {
  { patches all | while read -r _ patch; do cat "$patch"; done
    git -C "$2" rev-parse HEAD; git -C "$2" diff; git -C "$2/ggml" rev-parse HEAD; git -C "$2/ggml" diff
    echo "$1"; } | git hash-object --stdin
}
case "${1:-}" in
  --list) patches "$2" | cut -d' ' -f2- ;;
  android|ios)
    source_dir="$2"
    stamp="$(git -C "$source_dir" rev-parse --absolute-git-dir)/offgrid-patches-$1"
    if [ "$(cat "$stamp" 2>/dev/null)" = "$(state "$1" "$source_dir")" ]; then exit 0; fi
    wanted="$(patches "$1")"
    newest_first="$(patches all | awk '{ line[NR] = $0 } END { for (i = NR; i > 0; i--) print line[i] }')"
    while read -r target patch; do
      if git -C "$source_dir/$target" apply --reverse --check "$patch" 2>/dev/null; then
        git -C "$source_dir/$target" apply --reverse "$patch"
        wanted="$wanted"$'\n'"$target $patch"
      fi
    done <<< "$newest_first"
    while read -r target patch; do
      case $'\n'"$wanted"$'\n' in *$'\n'"$target $patch"$'\n'*) git -C "$source_dir/$target" apply "$patch" ;; esac
    done < <(patches all)
    state "$1" "$source_dir" > "$stamp"
    ;;
  *) echo "usage: apply-patches.sh <android|ios> <source> | --list <android|ios>" >&2; exit 2 ;;
esac
