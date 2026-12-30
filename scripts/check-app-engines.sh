#!/usr/bin/env bash
# Opens the finished apps and stops the release when an engine is missing from one. OGAI-E holds the check and what
# each engine leaves in an app; this names the engines Off Grid AI Mobile ships. One not made for a platform is skipped.
# Nothing in the app may report home, so a library that does (Firebase, ML Kit, Google's uploader) stops the release too.
#   scripts/check-app-engines.sh app.apk app.aab OffgridMobile.ipa
set -euo pipefail
NEEDS=(
  llama.cpp            # chat, search and reranking
  litert-lm            # chat
  mlx                  # chat (iPhone)
  stable-diffusion.cpp # pictures and clips
  local-dream          # pictures (Android)
  core-ml-pictures     # pictures (iPhone)
  whisper.cpp          # transcription
  kokoro               # voices
  phone-speech         # the phone's own transcription and voices
)
cd "$(dirname "$0")/.."
exec node node_modules/@ogai/react-native/scripts/check-app-engines.mjs "$@" --needs "$(IFS=,; echo "${NEEDS[*]}")" --no-reporting
