package ai.offgridmobile.playupdate

import android.content.Context
import android.os.Build

/**
 * Whether Google Play installed this app. Play updates such an install, and its rules keep the app
 * from loading native code Play did not deliver, so engine packs stay off there (MainApplication).
 */
object PlayInstall {
    private const val PLAY_STORE = "com.android.vending"

    fun isFromPlay(context: Context): Boolean {
        val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION") context.packageManager.getInstallerPackageName(context.packageName)
        }
        return installer == PLAY_STORE
    }
}
