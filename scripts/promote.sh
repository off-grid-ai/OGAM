#!/usr/bin/env bash
set -euo pipefail

# promote.sh - bless a tested BETA cut to production on all three channels, reusing
# the EXACT bytes that were tested. The other half of scripts/uat.sh (which cuts a
# beta to Play internal testing + TestFlight + a GitHub prerelease). Nothing here rebuilds
# the app.
#
#   Usage: scripts/promote.sh v0.0.103-beta.1 [--ios|--android|--github]   (no target arg = all three)
#
# What it does (promote-as-is, per channel):
#   * Repo:    tag v<version> ON THE TESTED BETA COMMIT (not arbitrary HEAD), bump
#              package.json there if needed, and push only the release tag.
#   * Play:    fastlane android promote - moves the internal-testing AAB to production (draft),
#              PINNED to the tested versionCode recovered from the beta tag.
#   * iOS:     fastlane ios promote - attaches the EXACT tested TestFlight build (pinned
#              by build_number) to a new App Store version (no binary upload).
#   * GitHub:  download the APK, AAB and IPA from the beta prerelease and attach them to a fresh
#              v<version> full release (not prerelease, marked latest). No rebuild.
#
# The tested store build id (Android versionCode / iOS CURRENT_PROJECT_VERSION) is the
# SINGLE SOURCE OF TRUTH: uat.sh records it in the beta tag's annotation ("Build: <n>", a
# format owned by scripts/lib/version.js) and this script reads it back to pin the exact
# tested bytes on both stores instead of "whatever is latest on the track".
#
# Two final gates stay MANUAL, by design (a script must not do these):
#   * Play:    the production release is a DRAFT - confirm the rollout % in the console.
#   * iOS:     the App Store version is created but NOT submitted - hit Submit in ASC.
#
# Credentials come from fastlane/.env (same as uat.sh). Requires: node, gh, bundle.
# The tested beta commit must be an ancestor of origin/main. Promotion pushes only
# the release tag; main may have advanced since the beta was tested.

# PROMOTE_ROOT: the checkout to release from, when this script runs from elsewhere (CI runs main's
# script against the tested commit's checkout).
ROOT_DIR="${PROMOTE_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$ROOT_DIR"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BOLD='\033[1m'; NC='\033[0m'
info()  { echo -e "${GREEN}[INFO]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*"; exit 1; }

BETA_TAG="${1:-}"
[ -n "$BETA_TAG" ] || error "Usage: scripts/promote.sh <beta-tag> [--ios|--android|--github]  (e.g. v0.0.103-beta.1)"

DO_IOS=1; DO_ANDROID=1; DO_GITHUB=1
case "${2:-}" in
  --ios)     DO_ANDROID=0; DO_GITHUB=0 ;;
  --android) DO_IOS=0; DO_GITHUB=0 ;;
  --github)  DO_IOS=0; DO_ANDROID=0 ;;
  "" ) ;;
  * ) error "Unknown arg '$2'. Use --ios, --android, --github, or no arg for all." ;;
esac

# ── pre-flight ─────────────────────────────────────────────────────
command -v node   >/dev/null || error "node not installed"
command -v gh     >/dev/null || error "gh CLI not installed"
# fastlane needs Ruby 3.2+; a shell without Homebrew's PATH finds macOS's 2.6 first.
source "$ROOT_DIR/scripts/lib/ruby-path.sh"
use_modern_ruby || error "No Ruby 3.2+ for fastlane (see above)."
command -v bundle >/dev/null || error "bundler not installed (bundle install)"
[ -f fastlane/Fastfile ]     || error "fastlane/Fastfile not found"
[ -z "$(git status --porcelain)" ] || error "Working tree is dirty. Commit or stash first."

# ── derive the target version from the beta tag (single source of truth) ──
TARGET_VERSION=$(node scripts/lib/version.js target-from-beta "$BETA_TAG") || error "Could not derive a version from '$BETA_TAG'"
CURRENT_VERSION=$(node -p "require('./package.json').version")
info "Promoting ${BOLD}${BETA_TAG}${NC} → production ${BOLD}${TARGET_VERSION}${NC} (package.json currently ${CURRENT_VERSION})"

# ── release notes: written for people, checked before anything ships ──
# Store notes are what users read, so they are written by hand for each production release and
# cover everything since the last production release, never the beta's commit list:
#   release-notes/<version>.md        App Store What's New, the GitHub release and Slack (<= 4000)
#   release-notes/<version>.play.txt  Play's "What's new" (Play caps it at 500 characters)
STORE_NOTES="release-notes/${TARGET_VERSION}.md"
PLAY_NOTES="release-notes/${TARGET_VERSION}.play.txt"
for f in "$STORE_NOTES" "$PLAY_NOTES"; do
  [ -s "$f" ] || error "Missing ${f}. Write the user-facing notes for ${TARGET_VERSION} (everything since the last production release) before promoting."
done
# The self-update publisher signs with tweetnacl. promote.yml sets up Node only (no node_modules), so
# its two packages come in at the lockfile's versions, beside the checkout, when they are missing.
publisher_deps() {
  [ -d "$ROOT_DIR/node_modules/tweetnacl" ] && [ -d "$ROOT_DIR/node_modules/tweetnacl-util" ] && return 0
  local dir specs
  dir="$(mktemp -d)"
  specs="$(node -p "const l=require(process.argv[1]).packages;['tweetnacl','tweetnacl-util'].map(n=>n+'@'+l['node_modules/'+n].version).join(' ')" "$ROOT_DIR/package-lock.json")" || return 1
  # shellcheck disable=SC2086
  npm install --silent --no-audit --no-fund --no-save --prefix "$dir" $specs >/dev/null || return 1
  export NODE_PATH="$dir/node_modules${NODE_PATH:+:$NODE_PATH}"
}
note_len() { node -e "process.stdout.write(String([...require('fs').readFileSync(process.argv[1],'utf8').trim()].length))" "$1"; }
[ "$(note_len "$PLAY_NOTES")" -le 500 ] || error "${PLAY_NOTES} is $(note_len "$PLAY_NOTES") characters; Play allows 500."
[ "$(note_len "$STORE_NOTES")" -le 4000 ] || error "${STORE_NOTES} is $(note_len "$STORE_NOTES") characters; the App Store allows 4000."
if grep -Eq '\([0-9a-f]{7,40}\)' "$STORE_NOTES" "$PLAY_NOTES"; then
  error "The release notes carry commit hashes. Store notes are for users: write the changes they will notice."
fi
info "Release notes: ${STORE_NOTES} and ${PLAY_NOTES}."

# ── assert we are promoting what was tested: the beta tag's commit is on main ──
git fetch --tags --quiet origin || error "Could not fetch tags/refs"
git rev-parse -q --verify "refs/tags/${BETA_TAG}" >/dev/null || error "Tag ${BETA_TAG} not found locally (git fetch --tags)"
BETA_SHA=$(git rev-list -n1 "$BETA_TAG")
if ! git merge-base --is-ancestor "$BETA_SHA" origin/main; then
  error "The commit for ${BETA_TAG} (${BETA_SHA:0:8}) is NOT on origin/main. Refusing to promote a build that isn't on main."
fi
info "Verified ${BETA_TAG} (${BETA_SHA:0:8}) is on origin/main."

# ── the published Android engine updates must fit the engine inside this build ──
# Checked here and not on every push: a branch with a newer engine cannot pass until its packs are published.
if [ "$DO_ANDROID" = 1 ] || [ "$DO_GITHUB" = 1 ]; then
  # OGAI-E holds the check and the engine. The beta tag names the commit the build was made with.
  OGAI_SHA=$(git tag -l --format='%(contents)' "$BETA_TAG" | sed -n 's/^OGAI-E: //p' | tail -1)
  OLD_CHECK="${BETA_SHA}:scripts/check-engine-packs.mjs"
  if [ -n "$OGAI_SHA" ]; then
    OGAI_DIR=$(mktemp -d)
    git -C "$OGAI_DIR" init -q
    git -C "$OGAI_DIR" fetch -q --depth 1 "${OGAI_E_REMOTE:-https://github.com/off-grid-ai/ogai-e.git}" "$OGAI_SHA" && git -C "$OGAI_DIR" checkout -q FETCH_HEAD || \
      error "Could not read OGAI-E at ${OGAI_SHA}, which ${BETA_TAG} was built with."
    RN_VERSION=$(git show "${BETA_SHA}:package-lock.json" | node -e 'console.log(JSON.parse(require("fs").readFileSync(0,"utf8")).packages["node_modules/react-native"].version)')
    node "$OGAI_DIR/packages/react-native/scripts/check-engine-packs.mjs" --react-native "$RN_VERSION" || error "The published engine packs do not fit ${BETA_TAG} (see above). Nothing was released."
    rm -rf "$OGAI_DIR"
  elif git cat-file -e "$OLD_CHECK" 2>/dev/null; then
    # A beta cut before the engine moved to OGAI-E carries its own check.
    OLD_SCRIPT="$(mktemp -d)/check-engine-packs.mjs"
    git show "$OLD_CHECK" > "$OLD_SCRIPT"
    node "$OLD_SCRIPT" "$BETA_SHA" || error "The published engine packs do not fit ${BETA_TAG} (see above). Nothing was released."
  else
    warn "${BETA_TAG} was cut before there was a check of its engine packs: the tests on its push checked them."
  fi
fi

# ── recover the tested store build id from the beta tag (single source of truth) ──
# uat.sh annotated the beta tag with "Build: <n>". We read it back here so the store promotes
# are PINNED to the exact tested versionCode / TestFlight build, not "latest processed". If it
# is unrecoverable we FAIL FAST rather than silently promote the wrong bytes. The annotated
# tag is primary; the GitHub prerelease body is a fallback recovery path (uat.sh writes both).
TAG_ANNOTATION=$(git for-each-ref "refs/tags/${BETA_TAG}" --format='%(contents)')
TESTED_BUILD=$(node scripts/lib/version.js build-from-annotation "$TAG_ANNOTATION" 2>/dev/null || echo "")
if [ -z "$TESTED_BUILD" ]; then
  warn "No build id in the ${BETA_TAG} tag annotation - trying the GitHub prerelease body…"
  GH_BODY=$(gh release view "$BETA_TAG" --json body -q .body 2>/dev/null || echo "")
  TESTED_BUILD=$(node scripts/lib/version.js build-from-annotation "$GH_BODY" 2>/dev/null || echo "")
fi
[ -n "$TESTED_BUILD" ] || error "Could not recover the tested build id for ${BETA_TAG} (no 'Build: <n>' in the tag annotation or the GitHub prerelease body). Refusing to promote 'latest' and risk shipping the wrong build. Re-cut the beta with a uat.sh that records the build id."
info "Tested build id for ${BETA_TAG}: ${BOLD}${TESTED_BUILD}${NC} (pins Play versionCode + TestFlight build)."

# ── 1. reconcile the repo: tag v<version> ON THE TESTED BETA COMMIT, bump, push ──
# The vX.Y.Z tag MUST map to the tested beta lineage, so we base the release commit on
# BETA_SHA - never on the operator's current HEAD, which can be ahead of / different from the
# tested bytes. Only the tag is pushed; no branch is moved.
REMOTE_HAS_TAG=$(git ls-remote --tags origin "refs/tags/v${TARGET_VERSION}" 2>/dev/null || echo "")
if [ -n "$REMOTE_HAS_TAG" ]; then
  # Already released on origin - a true idempotent no-op for the repo step.
  warn "Tag v${TARGET_VERSION} already on origin - skipping the version bump/tag (already released)."
else
  # The tag may exist ONLY locally (a prior run created it but the push failed). Do NOT skip in
  # that case - re-attempt the push so a partial run becomes complete. Only (re)create the
  # commit/tag when they are absent locally too.
  if ! git rev-parse -q --verify "refs/tags/v${TARGET_VERSION}" >/dev/null; then
    info "Basing v${TARGET_VERSION} on the tested commit ${BETA_SHA:0:8}, bumping package.json, tagging."
    # Work on a detached checkout of the TESTED commit so the bump/tag ride the tested bytes.
    git checkout --quiet "$BETA_SHA"
    node -e "const fs=require('fs'),p=require('./package.json');p.version='${TARGET_VERSION}';fs.writeFileSync('./package.json',JSON.stringify(p,null,2)+'\n')"
    # Keep package-lock's top-level version in step if present (no full reinstall).
    [ -f package-lock.json ] && node -e "const fs=require('fs'),l=require('./package-lock.json');l.version='${TARGET_VERSION}';if(l.packages&&l.packages['']){l.packages[''].version='${TARGET_VERSION}';}fs.writeFileSync('./package-lock.json',JSON.stringify(l,null,2)+'\n')" || true
    git add package.json package-lock.json 2>/dev/null || git add package.json
    # uat.sh now cuts every beta at its OWN version and commits package.json with it, so by the time
    # a beta is promoted the number is usually ALREADY correct on the tested commit and there is
    # nothing to commit. `git commit` exits non-zero on an empty index, which under `set -e` would
    # abort the promote before it reached the stores. The tag is the point of this step, not the
    # commit: with nothing to change, v<version> lands directly on the tested bytes, which is
    # strictly closer to "promote what was tested" than a commit on top of them.
    if git diff --cached --quiet; then
      info "package.json is already ${TARGET_VERSION} on the tested commit - tagging those bytes as-is."
    else
      git commit -m "chore(release): ${TARGET_VERSION}"
    fi
    git tag "v${TARGET_VERSION}"
  else
    warn "Tag v${TARGET_VERSION} exists locally but NOT on origin - a prior run's push failed. Re-attempting the push (idempotent)."
  fi
  # Publish the tested release without moving main.
  git push origin "refs/tags/v${TARGET_VERSION}"
fi

# ── 2. Play: promote the tested internal-testing build to production (draft), version-pinned ──
if [ "$DO_ANDROID" = 1 ]; then
  info "Play: promoting the tested internal-testing build (versionCode ${TESTED_BUILD}) to production (draft)…"
  bundle exec fastlane android promote version_code:"${TESTED_BUILD}" notes_file:"${ROOT_DIR}/${PLAY_NOTES}"
  info "Play done - open Play Console then Production and confirm the rollout %."
fi

# ── 3. App Store: attach the EXACT tested TestFlight build to a new version ──
if [ "$DO_IOS" = 1 ]; then
  info "App Store: attaching the tested TestFlight build (${TESTED_BUILD}) to version ${TARGET_VERSION}…"
  bundle exec fastlane ios promote app_version:"${TARGET_VERSION}" build_number:"${TESTED_BUILD}" notes_file:"${ROOT_DIR}/${STORE_NOTES}"
  info "App Store done - open App Store Connect and hit Submit for Review."
fi

# ── 4. GitHub: cut a clean v<version> full release from the tested builds ──
if [ "$DO_GITHUB" = 1 ]; then
  info "GitHub: cutting v${TARGET_VERSION} from the tested ${BETA_TAG} builds (no rebuild)…"
  TMP_ASSETS="$(mktemp -d)"
  trap 'rm -rf "$TMP_ASSETS"' EXIT
  # Reuse the tested bytes: every build the beta prerelease carries (the APK, the AAB and the IPA).
  ASSETS=()
  if gh release download "$BETA_TAG" -D "$TMP_ASSETS" --pattern "*.apk" --pattern "*.aab" --pattern "*.ipa" 2>/dev/null; then
    while IFS= read -r asset; do ASSETS+=("$asset"); done < <(find "$TMP_ASSETS" -type f \( -name "*.apk" -o -name "*.aab" -o -name "*.ipa" \) | sort)
  fi
  # A template ending in XXXXXX: GNU mktemp (Linux CI) rejects `-t name` without one. mktemp returns a REAL path; appending ".md" would orphan that file and misdirect the
  # `rm -f "$NOTES_FILE"` cleanup. Use the path mktemp actually created.
  NOTES_FILE="$(mktemp "${TMPDIR:-/tmp}/promote-notes.XXXXXX")"
  # The user-facing notes, then the full change list since the last PRODUCTION release (never
  # since the beta: the beta sits on the same commit, so that range is empty).
  PREV_RELEASE=$(git describe --tags --abbrev=0 --match 'v[0-9]*' --exclude "v${TARGET_VERSION}" --exclude '*-beta*' "v${TARGET_VERSION}" 2>/dev/null || echo "")
  { printf '## Highlights\n\n'; cat "$STORE_NOTES"
    [ -n "$PREV_RELEASE" ] && printf '\n**Full Changelog**: https://github.com/off-grid-ai/OGAM/compare/%s...v%s\n' "$PREV_RELEASE" "$TARGET_VERSION"
  } > "$NOTES_FILE"
  # Slack hears about a release once: from the run that creates it. A re-run (to re-attach builds
  # or refresh notes) must not announce the same version again.
  ANNOUNCE=1
  if gh release view "v${TARGET_VERSION}" >/dev/null 2>&1; then
    ANNOUNCE=0
    warn "GitHub release v${TARGET_VERSION} already exists - refreshing its notes (idempotent re-run)."
    gh release edit "v${TARGET_VERSION}" --notes-file "$NOTES_FILE"
    # A re-run also attaches the tested builds, replacing any copy already there.
    if [ "${#ASSETS[@]}" -gt 0 ]; then
      gh release upload "v${TARGET_VERSION}" "${ASSETS[@]}" --clobber
      info "Attached the tested builds to v${TARGET_VERSION}: $(for a in "${ASSETS[@]}"; do basename "$a"; done | tr '\n' ' ')"
    fi
  elif [ "${#ASSETS[@]}" -gt 0 ]; then
    gh release create "v${TARGET_VERSION}" "${ASSETS[@]}" --title "Off Grid ${TARGET_VERSION}" --notes-file "$NOTES_FILE" --latest
    info "Cut GitHub release v${TARGET_VERSION} with the tested builds: $(for a in "${ASSETS[@]}"; do basename "$a"; done | tr '\n' ' ')"
  else
    warn "No builds found on ${BETA_TAG} - creating the release without a binary (attach manually or run the iOS AltStore workflow)."
    gh release create "v${TARGET_VERSION}" --title "Off Grid ${TARGET_VERSION}" --notes-file "$NOTES_FILE" --latest
  fi
  # Website and GitHub installs update themselves (src/services/appUpdates): publish the tested
  # ai.offgridmobile APK as their update. The Google Play build never self-updates.
  # Fail-soft: the release above stands either way; rerun scripts/publish-app-update.js by hand.
  SELF_UPDATE_APK="$(find "$TMP_ASSETS" -type f -name 'OffgridMobile-*.apk' ! -name '*with-model*' | head -1)"
  if [ -n "$SELF_UPDATE_APK" ] && { [ -n "${APP_UPDATE_SIGNING_KEY:-}" ] || [ -f "$HOME/.config/offgrid/ota/app-update-ed25519.json" ]; }; then
    if publisher_deps; then
      node "$ROOT_DIR/scripts/publish-app-update.js" "$SELF_UPDATE_APK" --rollout "${APP_UPDATE_ROLLOUT:-100}" \
        || warn "The self-update for website and GitHub installs did not publish; run scripts/publish-app-update.js."
    else
      warn "Could not install the self-update publisher's signing packages; run scripts/publish-app-update.js."
    fi
  else
    warn "No ai.offgridmobile APK or no APP_UPDATE_SIGNING_KEY: website and GitHub installs are not offered this release."
  fi
  # Announce production in Slack, as uat.sh does for a beta. Fail-soft: a chat message must
  # never fail a release. The webhook comes from .env.keygen locally (the SLACK_WEBHOOK_URL secret
  # in CI); notify-slack-release.mjs no-ops without one.
  if [ "$ANNOUNCE" = 1 ]; then
    SLACK_WEBHOOK_URL="${SLACK_WEBHOOK_URL:-$(sed -n 's/^SLACK_WEBHOOK_URL=//p' "$ROOT_DIR/.env.keygen" 2>/dev/null)}" \
      PRODUCT="Off Grid AI Mobile" VERSION="$TARGET_VERSION" CHANNEL_LABEL="production" \
      RELEASE_URL="$(gh release view "v${TARGET_VERSION}" --json url -q .url 2>/dev/null)" NOTES_FILE="$NOTES_FILE" \
      node "$ROOT_DIR/scripts/notify-slack-release.mjs" || true
  else
    info "Slack already announced v${TARGET_VERSION} when it was created; not posting again."
  fi
  rm -f "$NOTES_FILE"
fi

echo ""
info "${BOLD}Promotion staged for ${TARGET_VERSION}.${NC} Remaining MANUAL gates:"
# if, not `[ ] && echo`: a store left out of this run would make the script's last status 1.
if [ "$DO_ANDROID" = 1 ]; then echo "  • Play Console  → Production → confirm rollout %"; fi
if [ "$DO_IOS" = 1 ]; then echo "  • App Store Connect → Submit for Review"; fi
