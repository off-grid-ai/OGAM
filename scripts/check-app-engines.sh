#!/usr/bin/env bash
# Opens the finished apps and stops the release when an engine is missing from one. OGAI-E holds the check and what
# each engine leaves in an app; this names the engines Off Grid AI Mobile ships. One not made for a platform is skipped.
# Nothing in the app may report home. The QR scanner's Google library (ML Kit) is fine while Google's uploader has nowhere
# to send; an app where the uploader is registered, or with Firebase Analytics, Sentry and the like, stops the release.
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
  picture-labels       # the safety check of every picture
  onnxruntime          # search on a Snapdragon's AI chip (Android)
  phone-speech         # the phone's own transcription and voices
)
# The app brings these two models itself. Without the first, every picture made on the phone is blocked.
MODELS=(nsfw_384_xnnpack_fp32.pte all-MiniLM-L6-v2-Q8_0.gguf)
for app in "$@"; do
  if [ -d "$app" ]; then inside=$(find "$app" -type f); else inside=$(unzip -Z1 "$app"); fi
  for model in "${MODELS[@]}"; do
    grep -qF "/$model" <<<"$inside" || { echo "STOP: $model is not in $app." >&2; exit 1; }
  done
done
cd "$(dirname "$0")/.."
exec node node_modules/@ogai/react-native/scripts/check-app-engines.mjs "$@" --needs "$(IFS=,; echo "${NEEDS[*]}")" --no-reporting
