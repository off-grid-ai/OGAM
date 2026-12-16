package ai.offgridmobile.appupdate

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.security.MessageDigest

/**
 * Installs a newer APK of this app, outside any store (website, GitHub). JS decides whether and
 * what to download (services/appUpdates); this module tells JS who installed the app, checks a
 * downloaded APK, and hands it to Android's PackageInstaller, which asks the person to confirm.
 */
class AppUpdateModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = NAME

    init {
        InstallResultReceiver.listener = { status, message ->
            val event = Arguments.createMap().apply {
                putString("status", status)
                putString("message", message)
            }
            reactApplicationContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(EVENT, event)
        }
    }

    @ReactMethod
    fun getInfo(promise: Promise) {
        try {
            val context = reactApplicationContext
            val pm = context.packageManager
            val info = Arguments.createMap().apply {
                putString("packageName", context.packageName)
                putDouble("versionCode", versionCode(ownPackageInfo(0)).toDouble())
                putString("installer", installer(context))
                putBoolean("canRequestInstalls", Build.VERSION.SDK_INT < Build.VERSION_CODES.O || pm.canRequestPackageInstalls())
            }
            promise.resolve(info)
        } catch (error: Exception) {
            promise.reject("APP_UPDATE_INFO", error)
        }
    }

    /** Resolves null when the APK at [path] may replace this app, or the reason it may not. */
    @ReactMethod
    fun checkApk(path: String, expectedSha256: String, promise: Promise) {
        Thread {
            try {
                val file = File(path.removePrefix("file://"))
                val archive = archiveInfo(file.path)
                val apk = ApkCheck.Apk(
                    packageName = archive?.packageName,
                    versionCode = archive?.let { versionCode(it) } ?: -1,
                    signerSha256 = archive?.let { signers(it) } ?: emptySet(),
                    sha256 = sha256(file),
                )
                val own = ownPackageInfo(signerFlag())
                promise.resolve(
                    ApkCheck.refusal(apk, expectedSha256, reactApplicationContext.packageName, versionCode(own), signers(own))
                )
            } catch (error: Exception) {
                promise.reject("APP_UPDATE_CHECK", error)
            }
        }.start()
    }

    /** Opens Android's "Install unknown apps" switch for this app. */
    @ReactMethod
    fun openInstallPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val intent = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${reactApplicationContext.packageName}"))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        reactApplicationContext.startActivity(intent)
    }

    /** Hands the APK to PackageInstaller. The outcome arrives as an [EVENT]; a success ends this process. */
    @ReactMethod
    fun install(path: String, promise: Promise) {
        Thread {
            val context = reactApplicationContext
            val installer = context.packageManager.packageInstaller
            var sessionId: Int? = null
            var committed = false
            try {
                val file = File(path.removePrefix("file://"))
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(context.packageName)
                    setSize(file.length())
                    // An app updating itself may skip the confirmation dialog (Android 12+). Android
                    // falls back to asking (STATUS_PENDING_USER_ACTION) when it does not allow that.
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                    }
                }
                val id = installer.createSession(params)
                sessionId = id
                installer.openSession(id).use { session ->
                    file.inputStream().use { input ->
                        session.openWrite("base.apk", 0, file.length()).use { output ->
                            input.copyTo(output)
                            session.fsync(output)
                        }
                    }
                    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                    val callback = PendingIntent.getBroadcast(
                        context, id, Intent(context, InstallResultReceiver::class.java).setPackage(context.packageName), flags,
                    )
                    session.commit(callback.intentSender)
                    committed = true
                }
                promise.resolve(null)
            } catch (error: Exception) {
                // A session that never committed holds the half-staged APK until Android sweeps it; a
                // retry makes a new one, so drop this one now.
                val id = sessionId
                if (id != null && !committed) runCatching { installer.abandonSession(id) }
                promise.reject("APP_UPDATE_INSTALL", error)
            }
        }.start()
    }

    @ReactMethod fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {
        // NativeEventEmitter requires it; install events go out through the device emitter.
    }
    @ReactMethod fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Double) {
        // NativeEventEmitter requires it; there is nothing to release.
    }

    private fun ownPackageInfo(flags: Int): PackageInfo {
        val pm = reactApplicationContext.packageManager
        val name = reactApplicationContext.packageName
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(name, PackageManager.PackageInfoFlags.of(flags.toLong()))
        } else {
            @Suppress("DEPRECATION") pm.getPackageInfo(name, flags)
        }
    }

    private fun archiveInfo(path: String): PackageInfo? {
        val pm = reactApplicationContext.packageManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(path, PackageManager.PackageInfoFlags.of(signerFlag().toLong()))
        } else {
            @Suppress("DEPRECATION") pm.getPackageArchiveInfo(path, signerFlag())
        }
    }

    companion object {
        const val NAME = "AppUpdate"
        const val EVENT = "AppUpdateInstallStatus"

        @Suppress("DEPRECATION")
        fun signerFlag(): Int =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

        @Suppress("DEPRECATION")
        fun versionCode(info: PackageInfo): Long =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()

        @Suppress("DEPRECATION")
        fun signers(info: PackageInfo): Set<String> {
            val certs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.signingInfo?.let { if (it.hasMultipleSigners()) it.apkContentsSigners else it.signingCertificateHistory }
            } else {
                info.signatures
            }
            return certs.orEmpty().map { hex(MessageDigest.getInstance("SHA-256").digest(it.toByteArray())) }.toSet()
        }

        fun installer(context: Context): String? =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
            } else {
                @Suppress("DEPRECATION") context.packageManager.getInstallerPackageName(context.packageName)
            }

        fun sha256(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(1 shl 16)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    digest.update(buffer, 0, read)
                }
            }
            return hex(digest.digest())
        }

        private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }
    }
}
