package ai.offgridmobile.appupdate

/**
 * Whether a downloaded APK may replace this app. Pure, so the JVM tests cover every refusal.
 * Android itself also refuses an update signed with another key; this check says why before the
 * person is ever asked to install it.
 */
object ApkCheck {
    data class Apk(val packageName: String?, val versionCode: Long, val signerSha256: Set<String>, val sha256: String)

    /** null when the APK may be installed; otherwise the reason it may not. */
    fun refusal(apk: Apk, expectedSha256: String, packageName: String, installedVersionCode: Long, installedSigners: Set<String>): String? =
        when {
            !apk.sha256.equals(expectedSha256, ignoreCase = true) -> "sha256 does not match the manifest"
            apk.packageName != packageName -> "package ${apk.packageName} is not $packageName"
            apk.versionCode <= installedVersionCode -> "version ${apk.versionCode} is not newer than ${installedVersionCode}"
            installedSigners.isEmpty() || apk.signerSha256 != installedSigners -> "signed with a different key"
            else -> null
        }
}
