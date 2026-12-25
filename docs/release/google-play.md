# Google Play release

Google Play builds are `ai.offgridmobile`, the original listing, which Google reinstated on appeal (16 Dec 2026). The website, GitHub and every other store use the same package. The second listing, `co.getoffgridai` (Wednesday Solutions developer account, app 4974843248946790419), gets no new builds from here.

Every beta uploads to internal testing, which skips Play review (switched off 14 Dec 2026, back on 25 Dec 2026). The production steps in `release.yml` and `promote.yml` are still switched off. While a build is in review for open testing or production, sending another one to review puts it at the back of the queue.

## How the package is chosen

- `android/app/build.gradle` reads `-PoffgridApplicationId` and defaults to `ai.offgridmobile`.
- `fastlane/Appfile` names `ai.offgridmobile`. The Android bundle lanes pass it to gradle (`PLAY_BUILD`).
- A Play build also passes `-PoffgridPlayBuild=true`, which leaves out the app's own updater (`android/appupdate`) and its `REQUEST_INSTALL_PACKAGES` permission. Play forbids both. The package name no longer tells a Play build apart, so never build a Play AAB without this flag.
- The APK (`./gradlew assembleRelease`) has the updater.

## Normal release

`scripts/uat.sh` (or the UAT workflow) on main builds the one AAB and uploads it to the internal-testing track; `scripts/promote.sh` ships that same AAB to production. The upload uses the service account `off-grid-ai@off-grid-ai.iam.gserviceaccount.com`, which is Admin on the app. CI reads it from the `PLAY_STORE_JSON_KEY` secret; a Mac reads `PLAY_STORE_JSON_KEY_PATH` in `fastlane/.env`.

## What the first co.getoffgridai release (0.0.129, 2 Dec 2026) needed

1. Build the AAB from main with the upload key: `./gradlew bundleRelease -PoffgridApplicationId=co.getoffgridai`, signing properties `OFFGRID_UPLOAD_*` (upload key SHA-256 `2a882a68…`).
2. Upload through the Play API (the Console is not required). A brand-new app takes only a **draft** release, so commit the edit with the production release as `draft`.
3. In the Console, before the release can be sent:
   - Production → Countries / regions: add the countries (178 at launch).
   - Declarations the bundle triggers: All files access (Downloads Sync), Photo and video permissions (Sync), Foreground service permissions (connected device, data sync, media processing, special use). The foreground-service form requires a video link: https://www.youtube.com/watch?v=Mqa0ZE5UkWI (unlisted) shows video generation, the Sync connection and a model download with their notifications.
   - Accept the "version code significantly higher" warning: build numbers are Unix timestamps, which fit Play's limit until 2036.
4. Publishing overview → Send changes for review. Managed publishing is off, so the release goes live on approval.

## Things that broke on the way

- `uat.sh` refuses to build anything other than `origin/main`; the Play package change has to be merged first.
- A single-shot upload of the 1.8 GB AAB from the Linux workstation died with TLS `bad record mac`. Use a chunked resumable upload (multiples of 256 KiB) that resumes from the server's offset; fastlane's supply already does this.
- In zsh, `"$B:commit"` applies the `:c` modifier; write `"${B}:commit"`.
