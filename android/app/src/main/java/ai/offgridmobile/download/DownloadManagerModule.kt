package ai.offgridmobile.download

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import android.os.Environment
import android.os.PowerManager
import android.provider.Settings
import androidx.lifecycle.LiveData
import androidx.lifecycle.Observer
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.UUID
import ai.offgridmobile.SafePromise

class DownloadManagerModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val downloadDao = DownloadDatabase.getInstance(reactContext).downloadDao()
    private val workManager = WorkManager.getInstance(reactContext)

    /** Each watcher with the LiveData it sits on: WorkManager hands out a new LiveData per call, so only this one can let it go. */
    private val workObservers = mutableMapOf<String, Pair<LiveData<List<WorkInfo>>, Observer<List<WorkInfo>>>>()

    init {
        DownloadEventBridge.attach(reactContext)
    }

    override fun getName(): String = NAME

    override fun onCatalystInstanceDestroy() {
        workObservers.keys.toList().forEach { removeWorkObserver(it) }
        workObservers.clear()
        super.onCatalystInstanceDestroy()
        scope.cancel()
    }

    // -------------------------------------------------------------------------
    // React methods
    // -------------------------------------------------------------------------

    @ReactMethod
    fun startDownload(params: ReadableMap, promise: Promise) {
        scope.launch {
            try {
                val url = params.getString("url")
                    ?: return@launch SafePromise(promise, NAME).reject("DOWNLOAD_ERROR", "URL is required")
                val fileName = params.getString("fileName")?.let { File(it).name }
                    ?: return@launch SafePromise(promise, NAME).reject("DOWNLOAD_ERROR", "fileName is required")

                if (!WorkerDownload.isHostAllowed(url)) {
                    return@launch SafePromise(promise, NAME).reject("DOWNLOAD_ERROR", "Download URL host not allowed")
                }

                val modelId = params.getString("modelId") ?: ""
                val modelKey = params.getString("modelKey")
                val modelType = params.getString("modelType") ?: "text"
                val quantization = params.getString("quantization")
                val combinedTotalBytes = if (params.hasKey("combinedTotalBytes")) params.getDouble("combinedTotalBytes").toLong() else 0L
                val mmProjDownloadId = params.getString("mmProjDownloadId")
                val metadataJson = params.getString("metadataJson")
                val totalBytes = if (params.hasKey("totalBytes")) params.getDouble("totalBytes").toLong() else 0L
                val expectedSha256 = params.getString("sha256")?.lowercase()?.takeIf { it.length == 64 }

                val downloadId = UUID.randomUUID().toString()
                // Resolving the downloads directory creates it on disk, so it runs on IO, never on main.
                val destination = withContext(Dispatchers.IO) {
                    File(downloadsDir(reactApplicationContext), "${downloadId}_${fileName}").absolutePath
                }

                val entity = DownloadEntity(
                    id = downloadId,
                    url = url,
                    fileName = fileName,
                    modelId = modelId,
                    destination = destination,
                    totalBytes = totalBytes,
                    downloadedBytes = 0L,
                    status = DownloadStatus.QUEUED,
                    createdAt = System.currentTimeMillis(),
                    expectedSha256 = expectedSha256,
                    modelType = modelType,
                    modelKey = modelKey,
                    quantization = quantization,
                    combinedTotalBytes = combinedTotalBytes,
                    mmProjDownloadId = mmProjDownloadId,
                    metadataJson = metadataJson,
                )

                withContext(Dispatchers.IO) {
                    downloadDao.insertDownload(entity)
                }
                WorkerDownload.enqueue(reactApplicationContext, downloadId)

                val result = Arguments.createMap().apply {
                    putString("downloadId", downloadId)
                    putString("fileName", fileName)
                    putString("modelId", modelId)
                }
                SafePromise(promise, NAME).resolve(result)
                // After the answer: with no internet the first event is the only one for a while, and JS
                // drops an event for an id it does not know yet. LiveData replays the current state.
                registerObserver(downloadId, fileName, modelId)
            } catch (e: Exception) {
                SafePromise(promise, NAME).reject("DOWNLOAD_ERROR", "Failed to start download: ${e.message}", e)
            }
        }
    }

    @ReactMethod
    fun retryDownload(downloadId: String, promise: Promise) {
        scope.launch {
            try {
                val download = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                    ?: return@launch SafePromise(promise, NAME).reject("RETRY_ERROR", "Download not found")
                if (download.status != DownloadStatus.FAILED) {
                    return@launch SafePromise(promise, NAME).reject("RETRY_ERROR", "Download is not in a failed state")
                }
                withContext(Dispatchers.IO) {
                    downloadDao.updateStatus(downloadId, DownloadStatus.QUEUED)
                }
                // Enqueue before observeForever so the LiveData replay sees the new
                // ENQUEUED WorkInfo, not the stale FAILED one from the previous run.
                WorkerDownload.enqueue(reactApplicationContext, downloadId)
                registerObserver(downloadId, download.fileName, download.modelId)
                SafePromise(promise, NAME).resolve(true)
            } catch (e: Exception) {
                // Roll back DB so hydration after restart doesn't leave a zombie QUEUED row.
                runCatching { withContext(Dispatchers.IO) { downloadDao.updateStatus(downloadId, DownloadStatus.FAILED) } }
                SafePromise(promise, NAME).reject("RETRY_ERROR", "Failed to retry download: ${e.message}", e)
            }
        }
    }

    @ReactMethod
    fun pauseDownload(downloadId: String, promise: Promise) {
        scope.launch {
            try {
                val download = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                    ?: return@launch SafePromise(promise, NAME).reject("PAUSE_ERROR", "Download not found")
                if (download.status != DownloadStatus.RUNNING && download.status != DownloadStatus.QUEUED &&
                    download.status != DownloadStatus.WAITING_FOR_NETWORK && download.status != DownloadStatus.RETRYING) {
                    return@launch SafePromise(promise, NAME).reject("PAUSE_ERROR", "Download cannot be paused")
                }
                withContext(Dispatchers.IO) { downloadDao.updateStatus(downloadId, DownloadStatus.PAUSED) }
                removeWorkObserver(downloadId)
                WorkerDownload.cancel(reactApplicationContext, downloadId)
                DownloadEventBridge.progress(downloadId, download.fileName, download.modelId,
                    download.downloadedBytes, download.totalBytes, "paused")
                SafePromise(promise, NAME).resolve(true)
            } catch (e: Exception) {
                SafePromise(promise, NAME).reject("PAUSE_ERROR", "Failed to pause download: ${e.message}", e)
            }
        }
    }

    @ReactMethod
    fun resumeDownload(downloadId: String, promise: Promise) {
        scope.launch {
            try {
                val download = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                    ?: return@launch SafePromise(promise, NAME).reject("RESUME_ERROR", "Download not found")
                if (download.status != DownloadStatus.PAUSED) {
                    return@launch SafePromise(promise, NAME).reject("RESUME_ERROR", "Download is not paused")
                }
                withContext(Dispatchers.IO) { downloadDao.updateStatus(downloadId, DownloadStatus.QUEUED) }
                WorkerDownload.enqueue(reactApplicationContext, downloadId)
                registerObserver(downloadId, download.fileName, download.modelId)
                SafePromise(promise, NAME).resolve(true)
            } catch (e: Exception) {
                SafePromise(promise, NAME).reject("RESUME_ERROR", "Failed to resume download: ${e.message}", e)
            }
        }
    }

    @ReactMethod
    fun cancelDownload(downloadId: String, promise: Promise) {
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val download = downloadDao.getDownload(downloadId)
                    if (download != null) {
                        downloadDao.updateStatus(downloadId, DownloadStatus.CANCELLED, DownloadReason.USER_CANCELLED)
                        val file = File(download.destination)
                        if (file.exists()) file.delete()
                    }
                }
                WorkerDownload.cancel(reactApplicationContext, downloadId)
                workManager.pruneWork()
                removeWorkObserver(downloadId)
                SafePromise(promise, NAME).resolve(true)
            } catch (e: Exception) {
                SafePromise(promise, NAME).reject("CANCEL_ERROR", "Failed to cancel download: ${e.message}", e)
            }
        }
    }

    @ReactMethod
    fun getActiveDownloads(promise: Promise) {
        scope.launch {
            try {
                val downloads = withContext(Dispatchers.IO) {
                    downloadDao.getAllDownloads().first().filter {
                        it.status != DownloadStatus.CANCELLED
                    }
                }
                val result = Arguments.createArray()
                downloads.forEach { d ->
                    val uiState = DownloadReason.toUiState(d.status, d.error)
                    result.pushMap(Arguments.createMap().apply {
                        putString("id", d.id)
                        putString("url", d.url)
                        putString("fileName", d.fileName)
                        putString("modelId", d.modelId)
                        putString("modelKey", d.modelKey)
                        putString("modelType", d.modelType)
                        putString("quantization", d.quantization)
                        putDouble("totalBytes", d.totalBytes.toDouble())
                        putDouble("bytesDownloaded", d.downloadedBytes.toDouble())
                        putDouble("combinedTotalBytes", d.combinedTotalBytes.toDouble())
                        putString("mmProjDownloadId", d.mmProjDownloadId)
                        putString("metadataJson", d.metadataJson)
                        putString("status", uiState.status)
                        putString("localUri", Uri.fromFile(File(d.destination)).toString())
                        putString("reason", uiState.reason ?: "")
                        putString("reasonCode", uiState.reasonCode ?: "")
                        putDouble("createdAt", d.createdAt.toDouble())
                    })
                }
                SafePromise(promise, NAME).resolve(result)
            } catch (e: Exception) {
                SafePromise(promise, NAME).reject("QUERY_ERROR", "Failed to get active downloads: ${e.message}", e)
            }
        }
    }

    @ReactMethod
    fun getDownloadProgress(downloadId: String, promise: Promise) {
        scope.launch {
            try {
                val d = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                if (d == null) {
                    SafePromise(promise, NAME).reject("QUERY_ERROR", "Download not found")
                    return@launch
                }
                val uiState = DownloadReason.toUiState(d.status, d.error)
                val result = Arguments.createMap().apply {
                    putString("downloadId", d.id)
                    putDouble("bytesDownloaded", d.downloadedBytes.toDouble())
                    putDouble("totalBytes", d.totalBytes.toDouble())
                    putString("status", uiState.status)
                    putString("localUri", Uri.fromFile(File(d.destination)).toString())
                    putString("reason", uiState.reason ?: "")
                    putString("reasonCode", uiState.reasonCode ?: "")
                }
                SafePromise(promise, NAME).resolve(result)
            } catch (e: Exception) {
                SafePromise(promise, NAME).reject("PROGRESS_ERROR", "Failed to get progress: ${e.message}", e)
            }
        }
    }

    @ReactMethod
    fun moveCompletedDownload(downloadId: String, targetPath: String, promise: Promise) {
        scope.launch {
            try {
                val allowed = withContext(Dispatchers.IO) { validateTargetPath(targetPath) }
                if (!allowed) {
                    return@launch SafePromise(promise, NAME)
                        .reject("MOVE_ERROR", "Target path is outside the app sandbox.")
                }

                val download = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                    ?: return@launch SafePromise(promise, NAME).reject("MOVE_ERROR", "Download info not found")

                val movedPath = withContext(Dispatchers.IO) { moveCompletedDownloadInternal(download, targetPath) }
                SafePromise(promise, NAME).resolve(movedPath)
            } catch (e: Exception) {
                SafePromise(promise, NAME).reject("MOVE_ERROR", "Failed to move completed download: ${e.message}", e)
            }
        }
    }

    private fun validateTargetPath(targetPath: String): Boolean {
        if (targetPath.isEmpty()) return true
        val allowedDirs = listOfNotNull(
            reactApplicationContext.filesDir,
            reactApplicationContext.cacheDir,
            reactApplicationContext.getExternalFilesDir(null),
        )
        return isInsideAny(File(targetPath), allowedDirs)
    }

    /** One move at a time: opening the app during a copy asks for the same move again, and the second waits, then finds it done. */
    private suspend fun moveCompletedDownloadInternal(download: DownloadEntity, targetPath: String): String =
        moves.withLock { moveOnce(download, targetPath) }

    private suspend fun moveOnce(download: DownloadEntity, targetPath: String): String {
        val sourceFile = File(download.destination)
        if (targetPath.isEmpty()) {
            withContext(Dispatchers.IO) { downloadDao.deleteDownload(download) }
            return sourceFile.absolutePath
        }

        val existingTarget = resolveExistingTargetPath(sourceFile, targetPath, download)
        if (existingTarget != null) return existingTarget

        val targetFile = File(targetPath)
        targetFile.parentFile?.mkdirs()
        val movedPath = moveFile(sourceFile, targetFile)
        withContext(Dispatchers.IO) { downloadDao.deleteDownload(download) }
        return movedPath
    }

    private suspend fun resolveExistingTargetPath(
        sourceFile: File,
        targetPath: String,
        download: DownloadEntity,
    ): String? {
        if (sourceFile.exists()) return null
        val targetFile = File(targetPath)
        check(targetFile.exists()) { "Downloaded file not found: ${sourceFile.absolutePath}" }
        withContext(Dispatchers.IO) { downloadDao.deleteDownload(download) }
        return targetPath
    }

    private suspend fun moveFile(sourceFile: File, targetFile: File): String = withContext(Dispatchers.IO) {
        if (!sourceFile.renameTo(targetFile)) {
            copyIntoPlace(sourceFile, targetFile)
            if (!sourceFile.delete()) sourceFile.deleteOnExit()
        }
        targetFile.absolutePath
    }

    @ReactMethod
    fun startProgressPolling() {
        scope.launch {
            val active = withContext(Dispatchers.IO) {
                downloadDao.getAllDownloads().first().filter {
                    it.status == DownloadStatus.QUEUED || it.status == DownloadStatus.RUNNING
                }
            }
            active.forEach { if (!workObservers.containsKey(it.id)) registerObserver(it.id, it.fileName, it.modelId) }
        }
    }

    @ReactMethod
    fun stopProgressPolling() {
        workObservers.keys.toList().forEach { removeWorkObserver(it) }
        workObservers.clear()
    }

    /** Ask for POST_NOTIFICATIONS (Android 13+) so the foreground-service download
     *  notification is visible. The download still runs as an FGS if denied; this only
     *  affects notification visibility. Best-effort, no-op when unavailable/granted. */
    @ReactMethod
    fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val activity = reactApplicationContext.currentActivity ?: return
        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS)
            == PackageManager.PERMISSION_GRANTED) return
        try {
            ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 8123)
        } catch (_: Exception) { /* activity gone or already prompting */ }
    }

    @ReactMethod
    fun addListener(eventName: String) { /* required for RN event emitter */ }

    @ReactMethod
    fun removeListeners(count: Int) { /* required for RN event emitter */ }

    @ReactMethod
    fun isBatteryOptimizationIgnored(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                promise.resolve(true)
                return
            }
            val pm = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            promise.resolve(pm.isIgnoringBatteryOptimizations(reactApplicationContext.packageName))
        } catch (e: Exception) {
            promise.resolve(true)
        }
    }

    @ReactMethod
    fun requestBatteryOptimizationIgnore() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:${reactApplicationContext.packageName}")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            reactApplicationContext.startActivity(intent)
        } catch (_: Exception) {
            // startActivity is a best-effort call; ignore failures on restricted devices
        }
    }

    // -------------------------------------------------------------------------
    // WorkInfo observer management
    // -------------------------------------------------------------------------

    private fun registerObserver(downloadId: String, fileName: String, modelId: String) {
        removeWorkObserver(downloadId)

        val observer = Observer<List<WorkInfo>> { workInfos ->
            val info = workInfos.firstOrNull() ?: return@Observer
            when (info.state) {
                WorkInfo.State.RUNNING -> {
                    val bytes = info.progress.getLong(WorkerDownload.KEY_PROGRESS, -1L)
                    val total = info.progress.getLong(WorkerDownload.KEY_TOTAL, -1L)
                    if (bytes == -1L || total == -1L) {
                        scope.launch {
                            val d = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                            if (d != null) {
                                DownloadEventBridge.progress(
                                    downloadId, fileName, modelId, d.downloadedBytes, d.totalBytes,
                                    DownloadStatus.RUNNING.name.lowercase(),
                                )
                            }
                        }
                    } else {
                        DownloadEventBridge.progress(
                            downloadId, fileName, modelId, bytes, total,
                            DownloadStatus.RUNNING.name.lowercase(),
                        )
                    }
                }
                WorkInfo.State.ENQUEUED,
                WorkInfo.State.BLOCKED,
                -> {
                    scope.launch {
                        val d = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                            ?: return@launch
                        // WorkManager keeps work whose network constraint is not met ENQUEUED
                        // (BLOCKED is only for work that waits for other work), so the phone's
                        // own connection tells waiting for the internet from plain pending.
                        // Persist it so a restart while still offline restores the visible
                        // state. The work starts by itself when the internet is back.
                        if (startsWaitingForInternet(d.status, isNetworkAvailable(reactApplicationContext))) {
                            withContext(Dispatchers.IO) {
                                downloadDao.updateStatus(downloadId, DownloadStatus.WAITING_FOR_NETWORK)
                            }
                            DownloadEventBridge.progress(
                                downloadId, d.fileName, d.modelId,
                                d.downloadedBytes, d.totalBytes,
                                "waiting_for_network",
                                "Waiting for network",
                                "network_lost",
                            )
                            return@launch
                        }
                        val uiState = DownloadReason.toUiState(d.status, d.error)
                        DownloadEventBridge.progress(
                            downloadId,
                            d.fileName,
                            d.modelId,
                            d.downloadedBytes,
                            d.totalBytes,
                            uiState.status,
                            uiState.reason,
                            uiState.reasonCode,
                        )
                    }
                }
                WorkInfo.State.SUCCEEDED -> {
                    scope.launch {
                        val d = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                        if (d != null) {
                            DownloadEventBridge.complete(
                                downloadId, d.fileName, d.modelId,
                                Uri.fromFile(File(d.destination)).toString(),
                                d.downloadedBytes, d.totalBytes,
                            )
                        }
                        removeWorkObserver(downloadId)
                    }
                }
                WorkInfo.State.FAILED -> {
                    scope.launch {
                        val d = withContext(Dispatchers.IO) { downloadDao.getDownload(downloadId) }
                        val uiState = DownloadReason.toUiState(d?.status ?: DownloadStatus.FAILED, d?.error)
                        DownloadEventBridge.error(
                            downloadId,
                            d?.fileName ?: "",
                            d?.modelId ?: "",
                            uiState.reason ?: "Something went wrong while downloading.",
                            uiState.reasonCode,
                        )
                        removeWorkObserver(downloadId)
                    }
                }
                WorkInfo.State.CANCELLED -> {
                    scope.launch { removeWorkObserver(downloadId) }
                }
                else -> Unit
            }
        }

        val work = workManager.getWorkInfosForUniqueWorkLiveData(WorkerDownload.workName(downloadId))
        workObservers[downloadId] = work to observer
        work.observeForever(observer)
    }

    private fun removeWorkObserver(downloadId: String) {
        workObservers.remove(downloadId)?.let { (work, observer) -> work.removeObserver(observer) }
    }

    // -------------------------------------------------------------------------

    private fun isNetworkAvailable(context: Context): Boolean {
        val connectivityManager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? android.net.ConnectivityManager
        if (connectivityManager != null) {
            val capabilities = connectivityManager.getNetworkCapabilities(connectivityManager.activeNetwork)
            if (capabilities != null) {
                return capabilities.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
            }
        }
        return false
    }

    companion object {
        const val NAME = "DownloadManagerModule"
        const val PREFS_NAME = "OffgridWorkerDownloads"
        const val DOWNLOADS_KEY = "downloads"

        private val moves = Mutex()

        /** Whether queued work now has to be shown as waiting for the internet (once: a row that says so stays). */
        internal fun startsWaitingForInternet(status: DownloadStatus, online: Boolean): Boolean =
            !online && status != DownloadStatus.WAITING_FOR_NETWORK && status != DownloadStatus.PAUSED

        /**
         * True when [target] resolves inside one of [allowedDirs]. Compares whole path segments, so
         * a sibling such as `files-evil` does not pass for `files`, and `..` is resolved first.
         */
        internal fun isInsideAny(target: File, allowedDirs: List<File>): Boolean {
            val path = target.canonicalPath
            return allowedDirs.any { dir ->
                val root = dir.canonicalPath
                path == root || path.startsWith(root + File.separator)
            }
        }

        /**
         * Copies [source] to [target] so that [target] is only ever a whole file. Downloads land on
         * external storage and models live in internal storage, so a finished download is usually
         * copied, and a model takes seconds. Copied under its own name, a half-written model was
         * taken for a finished one and refused by the engine.
         */
        internal fun copyIntoPlace(
            source: File,
            target: File,
            copy: (File, File) -> Unit = { from, to -> from.copyTo(to, overwrite = true) },
        ) {
            val partial = File(target.path + ".part")
            try {
                copy(source, partial)
                if (partial.length() != source.length()) throw IOException("${target.name} was not copied in full")
                if (!partial.renameTo(target)) throw IOException("${target.name} could not be moved into place")
            } finally {
                if (partial.exists() && !partial.delete()) partial.deleteOnExit()
            }
        }

        /**
         * The directory new downloads land in. Blocking disk IO: call it off the main thread.
         * External storage can be unavailable, and then the app's internal files directory is used
         * instead of a path relative to the process working directory.
         */
        internal fun downloadsDir(context: Context): File =
            context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
                ?: File(context.filesDir, Environment.DIRECTORY_DOWNLOADS).apply { mkdirs() }
    }
}
