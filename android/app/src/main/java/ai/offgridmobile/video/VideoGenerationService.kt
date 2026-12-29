package ai.offgridmobile.video

import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import java.util.concurrent.CompletableFuture

class VideoGenerationService : Service() {
    companion object {
        const val CHANNEL = "offgrid-video-generation"
        var admission = CompletableFuture<Unit>()
        var cancel: (() -> Unit)? = null
        // One lock for the running service and every update to its notification, so no update lands
        // after onDestroy and leaves an ongoing notification behind with no service to clear it.
        private val lock = Any()
        /** Android 15 ends a media-processing service after 6 hours, so no job is longer. */
        private const val MAX_JOB_MS = 6 * 60 * 60 * 1000L
        private var running: VideoGenerationService? = null
        /** The clip's step in its notification, so its progress shows while the app is in the background. */
        fun showStep(step: Int, total: Int) = synchronized(lock) {
            running?.let { it.notify(it.notification("Making frames · $step of $total", step, total)) }
        }
    }
    private var title = "Generating video"
    /** Keeps the processor on with the screen off: a foreground service alone does not, and the clip stood still. */
    private var wakeLock: PowerManager.WakeLock? = null
    private fun stayAwake() {
        if (wakeLock?.isHeld == true) return
        wakeLock = runCatching {
            getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "offgrid:media-generation")
                .apply { setReferenceCounted(false); acquire(MAX_JOB_MS) }
        }.getOrNull()
    }
    private fun notification(text: String, step: Int = 0, total: Int = 0): Notification {
        val stop = PendingIntent.getService(this, 0, Intent(this, VideoGenerationService::class.java).setAction("cancel"), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        if (total > 0) builder.setProgress(total, step, false)
        return builder.setContentTitle(title).setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_slideshow).setOngoing(true).setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build()).build()
    }
    private fun notify(notification: Notification) {
        runCatching { getSystemService(NotificationManager::class.java).notify(7413, notification) }
    }
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "cancel") { cancel?.invoke(); return START_NOT_STICKY }
        try {
            val manager = getSystemService(NotificationManager::class.java)
            if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(NotificationChannel(CHANNEL, "Media generation", NotificationManager.IMPORTANCE_LOW))
            title = if (intent?.getStringExtra("modality") == "image") "Generating image" else "Generating video"
            val notification = notification("Off Grid AI is using this device.")
            if (Build.VERSION.SDK_INT >= 35) startForeground(7413, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING)
            else if (Build.VERSION.SDK_INT >= 34) startForeground(7413, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            else startForeground(7413, notification)
            stayAwake()
            synchronized(lock) { running = this }
            admission.complete(Unit)
        } catch (error: Throwable) { admission.completeExceptionally(error); cancel?.invoke(); stopSelf() }
        return START_NOT_STICKY
    }
    override fun onTimeout(startId: Int, fgsType: Int) { cancel?.invoke(); stopSelf() }
    override fun onDestroy() {
        synchronized(lock) {
            running = null
            runCatching { getSystemService(NotificationManager::class.java).cancel(7413) }
        }
        runCatching { wakeLock?.release() }
        wakeLock = null
        cancel?.invoke()
        super.onDestroy()
    }
}
