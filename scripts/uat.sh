#!/usr/bin/env bash
set -euo pipefail

# uat.sh - ship a BETA build to external testers (TestFlight external groups + Play open
# testing) and cut a GitHub PRERELEASE tag. Same fundamental as scripts/release.sh (build
# locally, generate grouped release notes, tag on GitHub) - but flavored as a beta:
#
#   * Beta version = <NEXT patch>-beta.<N> once the current version is live (0.0.102 live →
#     0.0.103-beta.1), else another beta of the version still in test (0.0.103-beta.2). A
#     beta is a PRE-RELEASE OF THE NEXT version, never the current one: the current version
#     is already LIVE on the stores, so its TestFlight train is CLOSED to new builds
#     ("Invalid Pre-Release Train"). N auto-increments from the last matching prerelease tag.
#   * Store build number (Android versionCode / iOS CURRENT_PROJECT_VERSION) = unix
#     timestamp, so every TestFlight / Play upload is unique + increasing. Stores order
#     builds by this number, NOT by the version string.
#   * The store BINARY carries the plain PRODUCTION version on BOTH platforms (Android
#     versionName + iOS MARKETING_VERSION = the NEXT numeric version, no "-beta" suffix). A
#     suffix is user-visible and frozen into the binary, so it would block promote-as-is
#     (a tested beta build being promoted internal testing→production unchanged) and get carried to
#     production forever. The "-beta.N" label lives only in the git tag, the GitHub
#     prerelease, and the store release notes - never in the shipped binary. Approve a beta,
#     then run scripts/promote.sh <tag> to bless that exact tested build to production.
#   * Release notes are generated FROM THE COMMITS by `claude -p` (falls back to a grouped
#     commit list), and pushed to TestFlight (What to Test) + Play internal testing + the GH release.
#
# Usage: scripts/uat.sh [--ios|--android|--resume-ios] [--plan|--build-only|--upload-only|--finalize]
#   (no arg = both platforms, every stage, exactly as before)
# --resume-ios reuses the already-built AAB/APK/IPA after a failed Play
# upload that was completed manually. It uploads only the IPA, then commits,
# tags, pushes, and creates the GitHub prerelease.
#
# Stages, so CI can build Android and iOS in parallel (.github/workflows/uat-dev.yml) and still
# publish nothing until every build exists, and tag nothing until every upload shipped:
#   --plan         compute the beta version, its number and the store build number, write the notes;
#                  print them as KEY=VALUE (and to $GITHUB_OUTPUT when set). Builds nothing.
#   --build-only   apply the bump in the working tree and build; no upload, commit or tag.
#   --upload-only  upload the artifacts a --build-only left in place; no commit or tag.
#   --finalize     apply the bump, commit it, tag, push, create the GitHub prerelease, tell Slack.
# Every stage after --plan takes the plan as UAT_VERSION, UAT_BETA_N, UAT_BUILD_NUMBER and
# UAT_SHARED_SHA (and the notes as UAT_NOTES), so all of them ship the same version and build.
#
# By default HEAD must equal origin/main. Set RELEASE_BRANCH explicitly to use another ref.
# ../shared must be clean and at origin/main (or origin/$SHARED_BRANCH when set, for a release branch
# whose shared changes are not on main yet); its commit is recorded in the beta tag.
#
# Build → upload → THEN commit/tag/push, so a failed build never leaves a dangling tag.
# Credentials come from fastlane/.env (see fastlane/.env.example). On a Mac whose keychain
# already holds the distribution cert, export SKIP_KEYCHAIN_IMPORT=1.

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BOLD='\033[1m'; NC='\033[0m'
info()  { echo -e "${GREEN}[INFO]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*"; }
error() { echo -e "${RED}[ERROR]${NC} $*"; exit 1; }

DO_IOS=1; DO_ANDROID=1; RESUME_IOS=0; MODE=all
for arg in "$@"; do
  case "$arg" in
    --ios) DO_ANDROID=0 ;; --android) DO_IOS=0 ;; --resume-ios) RESUME_IOS=1 ;;
    --plan) MODE=plan ;; --build-only) MODE=build ;; --upload-only) MODE=upload ;; --finalize) MODE=finalize ;;
    * ) error "Unknown arg '$arg'. Use --ios, --android, --resume-ios, --plan, --build-only, --upload-only, --finalize, or no arg for both." ;;
  esac
done
[ "$MODE" = all ] || [ "$RESUME_IOS" = 0 ] || error "--resume-ios runs every stage itself; it cannot be combined with a stage."
# A stage after --plan ships the plan's numbers, never its own: the platforms run on separate machines.
if [ "$MODE" = build ] || [ "$MODE" = upload ] || [ "$MODE" = finalize ]; then
  for name in UAT_VERSION UAT_BETA_N UAT_BUILD_NUMBER UAT_SHARED_SHA; do
    [ -n "${!name:-}" ] || error "$name is not set. Run scripts/uat.sh --plan first and pass its values."
  done
fi
stage() { for wanted in "$@"; do [ "$MODE" = "$wanted" ] && return 0; done; return 1; }
# GNU sed (Linux runners) and BSD sed (macOS) spell in-place editing differently.
# The version the next beta targets: the next patch once CURRENT has shipped to production (its plain
# tag exists), else CURRENT itself.
next_beta_target() {
  local current="$1" released_tag="$2"
  if [ -n "$released_tag" ]; then
    node -e 'const [a,b,c]=process.argv[1].split(".").map(Number); console.log(a+"."+b+"."+(c+1))' "$current"
  else
    echo "$current"
  fi
}
sed_in_place() { if sed --version >/dev/null 2>&1; then sed -i "$@"; else sed -i '' "$@"; fi; }

# ── pre-flight ─────────────────────────────────────────────────────
command -v node   >/dev/null || error "node not installed"
! stage all finalize || command -v gh >/dev/null || error "gh CLI not installed"
# fastlane needs Ruby 3.2+; a shell without Homebrew's PATH finds macOS's 2.6 first.
source "$ROOT_DIR/scripts/lib/ruby-path.sh"
! stage all build upload || use_modern_ruby || error "No Ruby 3.2+ for fastlane (see above)."
! stage all build upload || command -v bundle >/dev/null || error "bundler not installed (bundle install)"
! stage all build upload || [ -f fastlane/Fastfile ] || error "fastlane/Fastfile not found"
# iOS betas go to the TestFlight external groups this names. Check it now: a missing value found at
# upload time would come after the Play upload already shipped.
# Same rule as the Fastfile's testflight_external_groups: at least one non-empty name between commas.
if [ "$DO_IOS" = 1 ] && stage all plan upload; then
  groups="${TESTFLIGHT_EXTERNAL_GROUPS:-$( (sed -n 's/^TESTFLIGHT_EXTERNAL_GROUPS=//p' fastlane/.env 2>/dev/null || true) | tail -1)}"
  groups="${groups%\"}"; groups="${groups#\"}"
  [ -n "$(printf '%s' "$groups" | tr ',' '\n' | tr -d '[:space:]')" ] || \
    error "TESTFLIGHT_EXTERNAL_GROUPS is not set or names no group (fastlane/.env). Name the TestFlight external groups, comma-separated."
fi
# Ignore fastlane/README.md — fastlane regenerates it on every run, so it is dirty by the time a
# second build starts (and after any prior run). It is not source we build from.
[ -z "$(git status --porcelain | grep -vE 'fastlane/README\.md$' || true)" ] || error "Working tree is dirty. Commit or stash first."
git fetch --no-recurse-submodules --quiet origin main || error "Could not refresh origin/main"
if [ -z "${RELEASE_BRANCH:-}" ]; then
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || error "HEAD must equal origin/main. Set RELEASE_BRANCH explicitly to build another release branch."
fi
SHARED_DIR="$ROOT_DIR/../shared"
if [ -n "${UAT_SHARED_SHA:-}" ] && ! stage all plan; then
  # The plan pinned ../shared: a build checks it is at that commit, and the tag records it.
  SHARED_SHA="$UAT_SHARED_SHA"
  if stage build; then
    [ -z "$(git -C "$SHARED_DIR" status --porcelain)" ] || error "../shared is dirty. Commit or stash its changes first."
    [ "$(git -C "$SHARED_DIR" rev-parse HEAD)" = "$SHARED_SHA" ] || error "../shared must be at the plan's commit $SHARED_SHA."
  fi
else
[ -d "$SHARED_DIR/.git" ] || [ -f "$SHARED_DIR/.git" ] || error "Shared repository not found at ../shared"
[ -z "$(git -C "$SHARED_DIR" status --porcelain)" ] || error "../shared is dirty. Commit or stash its changes first."
SHARED_BRANCH="${SHARED_BRANCH:-main}"
git -C "$SHARED_DIR" fetch --no-recurse-submodules --quiet origin "$SHARED_BRANCH" || error "Could not refresh ../shared origin/$SHARED_BRANCH"
SHARED_SHA=$(git -C "$SHARED_DIR" rev-parse HEAD)
[ "$SHARED_SHA" = "$(git -C "$SHARED_DIR" rev-parse "origin/$SHARED_BRANCH")" ] || error "../shared HEAD must equal origin/$SHARED_BRANCH. Update ../shared before building."
fi
# A beta should ship the newest engines (on iOS a release is the only way one reaches people; on
# Android it is the fallback under over-the-air engine packs). Warn, never block: the daily engine
# PR is where they move.
if ! stage all plan; then :
elif ENGINE_REPORT=$(node scripts/update-engines.js --check 2>/dev/null); then
  NEWER=$(node -e 'const r=JSON.parse(process.argv[1]);console.log([...r.changed,...r.held].map(c=>`${c.id} ${c.from} → ${c.to}`).join(", "))' "$ENGINE_REPORT")
  [ -z "$NEWER" ] || warn "Newer engines exist and are not in this beta: $NEWER (see scripts/update-engines.js)"
else
  warn "Could not check for newer engines"
fi
if stage all build; then
  [ "$DO_ANDROID" = 0 ] || { [ -f android/gradlew ] || error "android/gradlew not found"; [ -n "${ANDROID_HOME:-}" ] || error "ANDROID_HOME not set"; }
  [ "$DO_IOS" = 0 ]     || command -v xcodebuild >/dev/null || error "xcodebuild not installed"
fi

# ── compute the beta version ───────────────────────────────────────
# A beta targets the NEXT version, not the live one (the live train is closed - see header).
# The cut's version is the number the GitHub release, both stores and the app show. package.json is set
# to it below and committed with the build; successive betas of one release share it and differ by their
# beta number (the tag) and their store build number (what the app's About shows in brackets).
CURRENT_VERSION=$(node -p "require('./package.json').version")
if [ -n "${UAT_VERSION:-}" ] && ! stage all plan; then
TARGET_VERSION="$UAT_VERSION"
N="$UAT_BETA_N"
BUILD_NUMBER="$UAT_BUILD_NUMBER"
BETA_VERSION="${TARGET_VERSION}-beta.${N}"
TAG="v${BETA_VERSION}"
# Nothing is tagged twice: a tag already on the remote means this plan shipped (or was taken) before.
if stage finalize && git ls-remote --exit-code --tags origin "refs/tags/$TAG" >/dev/null 2>&1; then
  error "Tag $TAG is already on origin. Run a new --plan."
fi
else
# --no-recurse-submodules: this fetch only needs CORE tags to pick the next beta number. Recursing
# into the pro submodule made it try to fetch pro commits referenced by old tag history that are no
# longer on pro's remote (e.g. after a pro branch was deleted/rebased) → "not our ref" → the whole
# tag refresh failed and blocked the build. The submodule is already checked out at the pinned commit.
git fetch --tags --no-recurse-submodules --quiet || error "Could not refresh tags. Refusing to pick a beta number from stale tag history (would risk reusing an already-published beta tag and failing the tag push after the store uploads)."
# A version that reached production has its plain tag (promote.sh pushes v<version>): its train is
# closed, so the next beta is the next patch. A version not promoted yet is still the release being
# tested, so the next cut is another beta of it (0.0.123-beta.1 then 0.0.123-beta.2, never 0.0.124-beta.1
# for the same release). Each cut still has its own store build number.
TARGET_VERSION=$(next_beta_target "$CURRENT_VERSION" "$(git tag -l "v${CURRENT_VERSION}")")
LAST_N=$(git tag -l "v${TARGET_VERSION}-beta.*" | sed -E "s/.*-beta\.([0-9]+)$/\1/" | sort -n | tail -1)
N=$(( ${LAST_N:-0} + 1 ))
BETA_VERSION="${TARGET_VERSION}-beta.${N}"
TAG="v${BETA_VERSION}"
if [ "$RESUME_IOS" = 1 ]; then
  command -v python3 >/dev/null || error "python3 is needed to verify the saved IPA"
  IPA=build/OffgridMobile.ipa
  AAB=android/app/build/outputs/bundle/release/app-release.aab
  APK=android/app/build/outputs/apk/release/app-release.apk
  APK_METADATA=android/app/build/outputs/apk/release/output-metadata.json
  for artifact in "$IPA" "$AAB" "$APK" "$APK_METADATA"; do
    [ -f "$artifact" ] || error "Missing saved release artifact: $artifact"
  done
  IPA_VERSION=$(python3 -c 'import plistlib,zipfile; z=zipfile.ZipFile("build/OffgridMobile.ipa"); print(plistlib.loads(z.read("Payload/OffgridMobile.app/Info.plist"))["CFBundleShortVersionString"])')
  BUILD_NUMBER=$(python3 -c 'import plistlib,zipfile; z=zipfile.ZipFile("build/OffgridMobile.ipa"); print(plistlib.loads(z.read("Payload/OffgridMobile.app/Info.plist"))["CFBundleVersion"])')
  [ "$IPA_VERSION" = "$TARGET_VERSION" ] || error "Saved IPA is $IPA_VERSION, expected $TARGET_VERSION"
  node -e 'const m=require("./android/app/build/outputs/apk/release/output-metadata.json").elements[0]; if (m.versionName !== process.argv[1] || String(m.versionCode) !== process.argv[2]) process.exit(1)' "$TARGET_VERSION" "$BUILD_NUMBER" || error "Saved Android release does not match IPA version/build"
  info "Resuming saved ${TARGET_VERSION} build ${BUILD_NUMBER}; Android was uploaded manually"
else
  BUILD_NUMBER=$(date +%s)
fi
fi
info "Beta build: ${BOLD}${BETA_VERSION}${NC} (build ${BUILD_NUMBER}) - the app will report ${TARGET_VERSION} on both stores (previous cut: ${CURRENT_VERSION})"

# ── apply the version / build-number bump (working tree; committed only on success) ──
# package.json first, and for BOTH platforms: it is the base the next cut reads, so a cut that moved
# only the native files would hand the same version to every later build. npm owns package-lock's
# copy of the number, which is why this is `npm version` and not a sed.
# A plan changes nothing: it only names the version.
if ! stage plan; then
npm version "$TARGET_VERSION" --no-git-tag-version --allow-same-version >/dev/null || error "Could not set package.json to ${TARGET_VERSION}"
if [ "$DO_ANDROID" = 1 ]; then
  sed_in_place "s/versionCode .*/versionCode $BUILD_NUMBER/" android/app/build.gradle
  # versionName = this cut's own version, no "-beta" suffix, matching iOS's MARKETING_VERSION
  # below. versionName is frozen into the AAB and is what the app displays, so a "-beta" suffix
  # here would ride the exact tested bytes to production forever and block Play's promote-as-is
  # (internal testing -> production, same AAB). Because every cut now takes the NEXT version, this number
  # is unique per build on its own: the GitHub release, both stores and the app all read 0.0.104.
  # The "-beta.N" label stays in the git tag, the GitHub prerelease, and the store release notes.
  sed_in_place "s/versionName .*/versionName \"$TARGET_VERSION\"/" android/app/build.gradle
fi
if [ "$DO_IOS" = 1 ]; then
  # iOS marketing version = NEXT plain numeric version (App Store rejects "-beta", and this
  # opens a fresh TestFlight train since the live version's train is closed); build no. bumps.
  sed_in_place "s/MARKETING_VERSION = .*/MARKETING_VERSION = $TARGET_VERSION;/" ios/OffgridMobile.xcodeproj/project.pbxproj
  sed_in_place "s/CURRENT_PROJECT_VERSION = .*/CURRENT_PROJECT_VERSION = $BUILD_NUMBER;/" ios/OffgridMobile.xcodeproj/project.pbxproj
fi
fi
cleanup() {
  git checkout -- package.json package-lock.json android/app/build.gradle ios/OffgridMobile.xcodeproj/project.pbxproj 2>/dev/null || true
  rm -f "$NOTES_FILE" "${ANDROID_CHANGELOG:-}" 2>/dev/null || true
}
trap 'cleanup' EXIT

# ── generate release notes from commits (claude -p, else grouped fallback) ──
LAST_TAG=$(git describe --tags --abbrev=0 2>/dev/null || echo "")
RANGE=${LAST_TAG:+${LAST_TAG}..HEAD}
# Testers read these notes, so a commit that touches only tests, CI, docs or the release scripts is left out.
WHAT_TESTERS_SEE=(. ':(exclude)__tests__' ':(exclude).github' ':(exclude).husky' ':(exclude).artifacts' ':(exclude)docs' ':(exclude)release-notes'
  ':(exclude,glob)*.md' ':(exclude,glob)scripts/*' ':(exclude)scripts/lib' ':(exclude)jest.*' ':(exclude)knip.json'
  ':(exclude,glob)**/src/test/**' ':(exclude,glob)**/src/androidTest/**' ':(exclude,glob)ios/*Tests/**' ':(exclude,glob)**/[Tt]ests/**')
COMMITS=$(git log ${RANGE:-HEAD~30..HEAD} --pretty=format:"%s (%h)" --no-merges -- "${WHAT_TESTERS_SEE[@]}" 2>/dev/null || git log --pretty=format:"%s (%h)" --no-merges -30 -- "${WHAT_TESTERS_SEE[@]}")
# Notes live OUTSIDE the repo so they never dirty the tree (a failed run must not block the
# next). The Android changelog (written under fastlane/metadata by the beta lane) IS in-repo;
# the trap below removes it on any exit so leftovers can't fail the clean-tree pre-check.
NOTES_FILE="$(mktemp "${TMPDIR:-/tmp}/uat-notes.XXXXXX").md"
ANDROID_CHANGELOG="$ROOT_DIR/fastlane/metadata/android/en-US/changelogs/${BUILD_NUMBER}.txt"

gen_notes_with_claude() {
  command -v claude >/dev/null || return 1
  printf '%s\n' "$COMMITS" | claude -p \
"Turn these git commits into concise user-facing beta release notes for testers of Off Grid AI (a private on-device AI app). Group under short markdown headings (Features / Fixes / Improvements). One bullet per user-visible change, plain language, focus on the outcome. Say what the tester gets, in words anyone understands. Leave out tests, CI, build scripts, refactors and how the code works. Join commits about one thing into one bullet, 25 bullets at most. Follow the brand voice: no em dashes, no exclamation marks, no words like revolutionary/seamlessly/robust. Output ONLY the markdown, no preamble." \
    2>/dev/null
}

if [ -n "${UAT_NOTES:-}" ] && ! stage all plan; then
  # The plan wrote the notes once, so both stores and the GitHub release carry the same words.
  [ -f "$UAT_NOTES" ] || error "UAT_NOTES names no file: $UAT_NOTES"
  cp "$UAT_NOTES" "$NOTES_FILE"
  info "Release notes from the plan"
elif NOTES=$(gen_notes_with_claude) && [ -n "$NOTES" ]; then
  printf '%s\n' "$NOTES" > "$NOTES_FILE"
  info "Release notes generated by claude -p"
else
  warn "claude -p unavailable/failed - falling back to a grouped commit list"
  {
    echo "## ${BETA_VERSION}"; echo ""
    # `|| true` on each: under set -euo pipefail a grep with no match returns non-zero and
    # would abort the whole script (e.g. a beta with only chore/test commits and no feat/fix).
    printf '%s\n' "$COMMITS" | grep -iE "^feat" | sed 's/^/- /' || true
    printf '%s\n' "$COMMITS" | grep -iE "^fix"  | sed 's/^/- /' || true
    printf '%s\n' "$COMMITS" | grep -ivE "^(feat|fix|chore|test|docs|ci|refactor)" | sed 's/^/- /' || true
  } > "$NOTES_FILE"
fi
export UAT_CHANGELOG_PATH="$NOTES_FILE"
info "Notes:"; sed 's/^/    /' "$NOTES_FILE"; echo ""

if stage plan; then
  # The values every later stage takes; CI reads them from $GITHUB_OUTPUT.
  PLAN="UAT_VERSION=${TARGET_VERSION}
UAT_BETA_N=${N}
UAT_BUILD_NUMBER=${BUILD_NUMBER}
UAT_SHARED_SHA=${SHARED_SHA}"
  printf '%s\n' "$PLAN"
  [ -z "${GITHUB_OUTPUT:-}" ] || printf '%s\n' "$PLAN" >> "$GITHUB_OUTPUT"
  [ -z "${UAT_NOTES_OUT:-}" ] || cp "$NOTES_FILE" "$UAT_NOTES_OUT"
  exit 0
fi

# ── BUILD everything first, publish nothing yet ────────────────────
# Singular creation: a build/signing failure must NEVER leave a half-published beta (e.g. an
# Android bundle already on Play with no matching TestFlight build, which then piles up on
# every retry). So we build ALL artifacts up front - the steps that actually fail (compile,
# signing, export) happen before a single upload - and only publish once every artifact
# exists. The fastlane beta lanes read UAT_CHANGELOG_PATH at upload time.
if stage all build && [ "$DO_ANDROID" = 1 ] && [ "$RESUME_IOS" = 0 ]; then
  info "Android → building signed AAB…"; bundle exec fastlane android build
  # Also build the sideloadable APK for the GitHub prerelease (the AAB isn't installable;
  # testers grabbing the build off GitHub need the APK - same as scripts/release.sh).
  info "Android → building installable APK for GitHub…"; (cd android && ./gradlew assembleRelease)
  AAB_SRC="android/app/build/outputs/bundle/release/app-release.aab"
  APK_SRC="android/app/build/outputs/apk/release/app-release.apk"
  [ -f "$AAB_SRC" ] || error "AAB not found at $AAB_SRC"
  [ -f "$APK_SRC" ] || error "APK not found at $APK_SRC"
  # Gradle signs a release with the debug key when the release key is not configured. A debug-signed
  # APK cannot update an installed release ("App not installed", 0.0.136-beta.1), so it never ships.
  APKSIGNER="$(ls -d "$ANDROID_HOME"/build-tools/*/ | sort -V | tail -1)apksigner"
  SIGNER="$("$APKSIGNER" verify --print-certs "$APK_SRC" 2>/dev/null | grep -m1 'certificate DN' || true)"
  [ -n "$SIGNER" ] || error "Could not read the APK's signer with $APKSIGNER"
  case "$SIGNER" in *"Android Debug"*) error "The APK is signed with the debug key: set OFFGRID_UPLOAD_STORE_FILE and its passwords (the release key), then build again";; esac
fi
if stage all build && [ "$DO_IOS" = 1 ] && [ "$RESUME_IOS" = 0 ]; then
  info "iOS → building signed IPA…"; bundle exec fastlane ios build
  [ -f build/OffgridMobile.ipa ] || error "IPA not found at build/OffgridMobile.ipa"
fi

if stage build; then info "Built; the upload waits for every platform's build (--upload-only)."; exit 0; fi

# ── PUBLISH - reached only if every build above succeeded ───────────
if stage upload; then
  [ "$DO_ANDROID" = 0 ] || [ -f android/app/build/outputs/bundle/release/app-release.aab ] || error "AAB not found: run --build-only first"
  [ "$DO_IOS" = 0 ] || [ -f build/OffgridMobile.ipa ] || error "IPA not found: run --build-only first"
fi
if stage all upload; then
# A failed Play upload stops the beta, so a run never reports success for a build Play did not get.
if [ "$DO_ANDROID" = 1 ] && [ "$RESUME_IOS" = 0 ]; then
  info "Android → Play internal testing (AAB)…"
  bundle exec fastlane android upload_beta
fi
if [ "$DO_IOS" = 1 ];     then info "iOS → TestFlight external…";     bundle exec fastlane ios upload_beta;     fi
fi
if stage upload; then info "Uploaded; the tag and the GitHub prerelease wait for every platform (--finalize)."; exit 0; fi

# ── success → commit the bump, cut the PRERELEASE tag, GH prerelease ──
# Every beta release carries all three: the APK (sideload), the AAB (Play) and the IPA (TestFlight).
# A run that built only one platform uploads to its store but cuts no release.
for f in android/app/build/outputs/apk/release/app-release.apk \
         android/app/build/outputs/bundle/release/app-release.aab \
         build/OffgridMobile.ipa; do
  [ -f "$f" ] || error "No release without the APK, AAB and IPA: $f is missing. Run the beta for both platforms."
done
trap - EXIT   # keep the bump now that the build shipped
# package.json (and npm's copy of the number in the lock) always ride the commit: the version bump is
# not platform-specific, and leaving it out would let the next cut read a stale base and reuse this
# version. package-lock.json is optional only because a repo may not have one.
FILES=(package.json); [ -f package-lock.json ] && FILES+=(package-lock.json)
[ "$DO_ANDROID" = 1 ] && FILES+=(android/app/build.gradle)
[ "$DO_IOS" = 1 ] && FILES+=(ios/OffgridMobile.xcodeproj/project.pbxproj)
git add "${FILES[@]}"
git commit -m "chore(beta): ${BETA_VERSION} (build ${BUILD_NUMBER}) [skip ci]"
# Annotate the tag with the tested store build id (Android versionCode / iOS
# CURRENT_PROJECT_VERSION). This is the SINGLE SOURCE OF TRUTH promote.sh reads back so it
# pins the EXACT tested build on both stores instead of "latest processed". The line format
# is owned by scripts/lib/version.js so the writer here and the reader in promote can never
# drift. Also stored in the GitHub prerelease body below as a redundant recovery path.
BUILD_LINE=$(node scripts/lib/version.js build-line "$BUILD_NUMBER") || error "Could not format the build annotation for ${BUILD_NUMBER}"
git tag -a "$TAG" -m "Off Grid ${BETA_VERSION}

${BUILD_LINE}
Shared: ${SHARED_SHA}"
git push && git push origin "$TAG"

# Attach the installable APK (for sideload testers), the AAB (Play-store artifact) and the IPA
# (the TestFlight upload), version-named so the release page is self-describing.
GH_ARGS=()
APK_DST="$ROOT_DIR/OffgridMobile-${BETA_VERSION}.apk"
AAB_DST="$ROOT_DIR/OffgridMobile-${BETA_VERSION}.aab"
IPA_DST="$ROOT_DIR/OffgridMobile-${BETA_VERSION}.ipa"
cp android/app/build/outputs/apk/release/app-release.apk "$APK_DST"; GH_ARGS+=("$APK_DST")
cp android/app/build/outputs/bundle/release/app-release.aab "$AAB_DST"; GH_ARGS+=("$AAB_DST")
cp build/OffgridMobile.ipa "$IPA_DST"; GH_ARGS+=("$IPA_DST")
# Google signs Play's copy with its own key, so the APK below cannot install over it, and a tester who
# uninstalls to get round that loses their chats. Say so before the first heading, on GitHub and in Slack.
ANDROID_COPIES="## Android: which copy to install
- **You got the app from GitHub or our website:** install the APK from this release. Your chats and models stay.
- **You got the app from Google Play:** the APK can't install over it, because Google signs its own copy. Get this beta through Google Play testing. Ask us on Slack and we'll add you.
- **Please don't uninstall to get around it.** That deletes the chats and models on your phone.
"
LEAD=$(sed '/^#/,$d' "$NOTES_FILE"); REST=$(sed -n '/^#/,$p' "$NOTES_FILE")
printf '%s\n\n%s\n%s\n' "$LEAD" "$ANDROID_COPIES" "$REST" > "$NOTES_FILE"
# Carry the tested build id into the prerelease body too (redundant with the annotated tag),
# so `gh release view "$TAG"` is a second recovery path if the local tag object is missing.
printf '\n\n%s\n' "$BUILD_LINE" >> "$NOTES_FILE"
gh release create "$TAG" ${GH_ARGS[@]+"${GH_ARGS[@]}"} --prerelease --title "Off Grid ${BETA_VERSION} (beta)" --notes-file "$NOTES_FILE"

# Announce the beta in Slack — fail-soft, a chat message must never fail a shipped build. Webhook comes
# from .env.keygen locally (mirrors the SLACK_WEBHOOK_URL repo secret the release workflows use);
# notify-slack-release.mjs no-ops if it is unset.
SLACK_WEBHOOK_URL="${SLACK_WEBHOOK_URL:-$(sed -n 's/^SLACK_WEBHOOK_URL=//p' "$ROOT_DIR/.env.keygen" 2>/dev/null)}" \
  PRODUCT="Off Grid AI Mobile" VERSION="$BETA_VERSION" CHANNEL_LABEL="beta" \
  RELEASE_URL="$(gh release view "$TAG" --json url -q .url 2>/dev/null)" NOTES_FILE="$NOTES_FILE" \
  node "$ROOT_DIR/scripts/notify-slack-release.mjs" || true

rm -f "$NOTES_FILE" "${ANDROID_CHANGELOG:-}" "$APK_DST" "$AAB_DST" "$IPA_DST"
echo ""
info "${BOLD}Beta ${BETA_VERSION} shipped.${NC}"
[ "$DO_IOS" = 1 ]     && info "  iOS:     TestFlight external groups (after Beta App Review)"
[ "$DO_ANDROID" = 1 ] && info "  Android: the APK on the GitHub prerelease (and Play internal testing)"
info "  GitHub:  $(gh release view "$TAG" --json url -q .url 2>/dev/null)"
info "Approve the beta, then run scripts/release.sh to cut the real version to production."
