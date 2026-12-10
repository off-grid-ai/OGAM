package ai.offgridmobile.playupdate

import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.InstallStateUpdatedListener
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.InstallStatus
import com.google.android.play.core.install.model.UpdateAvailability

/**
 * Google Play In-App Updates: a new store release downloads inside the app and installs on a
 * restart, without the person opening the Play Store. Play does the download and the install; this
 * app never installs an APK itself on Play (services/appUpdates/playUpdate).
 */
class PlayUpdateModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    private val manager by lazy { AppUpdateManagerFactory.create(reactApplicationContext) }

    private val listener = InstallStateUpdatedListener { state ->
        val status = when (state.installStatus()) {
            InstallStatus.DOWNLOADING, InstallStatus.PENDING -> "downloading"
            InstallStatus.DOWNLOADED -> "downloaded"
            InstallStatus.INSTALLED -> "installed"
            InstallStatus.CANCELED -> "canceled"
            InstallStatus.FAILED -> "failed"
            else -> null
        } ?: return@InstallStateUpdatedListener
        val event = Arguments.createMap().apply {
            putString("status", status)
            putDouble("bytes", state.bytesDownloaded().toDouble())
            putDouble("total", state.totalBytesToDownload().toDouble())
        }
        reactApplicationContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(EVENT, event)
    }

    override fun getName(): String = NAME

    override fun initialize() {
        super.initialize()
        manager.registerListener(listener)
    }

    override fun invalidate() {
        manager.unregisterListener(listener)
        super.invalidate()
    }

    /** Who installed the app, and what Play says about a newer release. */
    @ReactMethod
    fun getInfo(promise: Promise) {
        val context = reactApplicationContext
        val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION") context.packageManager.getInstallerPackageName(context.packageName)
        }
        manager.appUpdateInfo
            .addOnSuccessListener { info ->
                promise.resolve(Arguments.createMap().apply {
                    putString("packageName", context.packageName)
                    putString("installer", installer)
                    putString(
                        "availability",
                        when (info.updateAvailability()) {
                            UpdateAvailability.UPDATE_AVAILABLE -> "available"
                            UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS -> "inProgress"
                            UpdateAvailability.UPDATE_NOT_AVAILABLE -> "none"
                            else -> "unknown"
                        },
                    )
                    putBoolean("downloaded", info.installStatus() == InstallStatus.DOWNLOADED)
                    putDouble("versionCode", info.availableVersionCode().toDouble())
                    putInt("priority", info.updatePriority())
                    putBoolean("flexibleAllowed", info.isUpdateTypeAllowed(AppUpdateType.FLEXIBLE))
                    putBoolean("immediateAllowed", info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE))
                })
            }
            .addOnFailureListener { promise.reject("PLAY_UPDATE_INFO", it) }
    }

    /** Starts Play's update flow: "flexible" downloads in the background, "immediate" takes over the screen. */
    @ReactMethod
    fun start(type: String, promise: Promise) {
        val activity = reactApplicationContext.currentActivity ?: return promise.reject("PLAY_UPDATE_START", "No activity")
        val updateType = if (type == "immediate") AppUpdateType.IMMEDIATE else AppUpdateType.FLEXIBLE
        manager.appUpdateInfo
            .addOnSuccessListener { info ->
                try {
                    @Suppress("DEPRECATION")
                    val started = manager.startUpdateFlowForResult(info, activity, AppUpdateOptions.defaultOptions(updateType), REQUEST_CODE)
                    promise.resolve(started)
                } catch (error: Exception) {
                    promise.reject("PLAY_UPDATE_START", error)
                }
            }
            .addOnFailureListener { promise.reject("PLAY_UPDATE_START", it) }
    }

    /** Installs a downloaded flexible update; Play restarts the app. */
    @ReactMethod
    fun complete(promise: Promise) {
        manager.completeUpdate()
            .addOnSuccessListener { promise.resolve(null) }
            .addOnFailureListener { promise.reject("PLAY_UPDATE_COMPLETE", it) }
    }

    @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {
        // NativeEventEmitter requires it; status events go out through the device emitter.
    }
    @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Double) {
        // NativeEventEmitter requires it; there is nothing to release.
    }

    companion object {
        const val NAME = "PlayUpdate"
        const val EVENT = "PlayUpdateStatus"
        private const val REQUEST_CODE = 4127
    }
}
