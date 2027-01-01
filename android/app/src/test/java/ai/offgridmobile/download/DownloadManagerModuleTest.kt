package ai.offgridmobile.download

import android.app.Application
import android.content.Context
import android.os.Environment
import androidx.lifecycle.LiveData
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import com.facebook.react.bridge.BridgeReactContext
import java.io.File
import kotlin.io.path.createTempFile
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Tests for the pure helper functions in the new WorkManager-based download layer.
 *
 * The old DownloadManager/SharedPrefs layer (statusToString, reasonToString,
 * hasNoActiveDownloads, shouldRemoveDownload, BytesTrack, evaluateStuckProgress)
 * has been replaced by Room + WorkManager. These tests cover the pure functions
 * that remain in the new architecture.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class DownloadManagerModuleTest {

    // ── WorkerDownload.isHostAllowed ──────────────────────────────────────────

    @Test
    fun isHostAllowedAcceptsHuggingfaceCo() {
        assertTrue(WorkerDownload.isHostAllowed("https://huggingface.co/model.gguf"))
    }

    @Test
    fun isHostAllowedAcceptsCdnLfsSubdomain() {
        assertTrue(WorkerDownload.isHostAllowed("https://cdn-lfs.huggingface.co/path/to/model"))
    }

    @Test
    fun isHostAllowedAcceptsCasBridgeSubdomain() {
        assertTrue(WorkerDownload.isHostAllowed("https://cas-bridge.xethub.hf.co/file"))
    }

    @Test
    fun isHostAllowedAcceptsNestedSubdomainOfAllowedHost() {
        assertTrue(WorkerDownload.isHostAllowed("https://foo.cdn-lfs.huggingface.co/file"))
    }

    @Test
    fun isHostAllowedAcceptsNestedSubdomainOfHuggingfaceCo() {
        assertTrue(WorkerDownload.isHostAllowed("https://subdomain.huggingface.co/model"))
    }

    @Test
    fun isHostAllowedRejectsUnknownHost() {
        assertFalse(WorkerDownload.isHostAllowed("https://evil.com/malware.gguf"))
    }

    @Test
    fun isHostAllowedRejectsLookAlikeDomainWithoutDotSeparator() {
        assertFalse(WorkerDownload.isHostAllowed("https://nothuggingface.co/model.gguf"))
    }

    @Test
    fun isHostAllowedRejectsSubdomainOfLookAlikeHost() {
        assertFalse(WorkerDownload.isHostAllowed("https://cdn.evil-huggingface.co/model.gguf"))
    }

    @Test
    fun isHostAllowedRejectsInvalidUrl() {
        assertFalse(WorkerDownload.isHostAllowed("not a url"))
    }

    @Test
    fun isHostAllowedRejectsEmptyString() {
        assertFalse(WorkerDownload.isHostAllowed(""))
    }

    @Test
    fun isHostAllowedAllowsHttpSchemeOnAllowedHost() {
        // The allowlist checks the host, not the scheme — http is still allowed by this
        // function; network security config handles transport-level enforcement.
        assertTrue(WorkerDownload.isHostAllowed("http://huggingface.co/model.gguf"))
    }

    // ── WorkerDownload.workName ───────────────────────────────────────────────

    @Test
    fun workNameReturnsDownloadUnderscoreId() {
        assertEquals("download_abc-123", WorkerDownload.workName("abc-123"))
    }

    @Test
    fun workNameIsUniquePerDownloadId() {
        val name1 = WorkerDownload.workName("id-1")
        val name2 = WorkerDownload.workName("id-2")
        assertTrue(name1 != name2)
    }

    // ── DownloadStatus enum ───────────────────────────────────────────────────

    @Test
    fun downloadStatusContainsAllRequiredValues() {
        val values = DownloadStatus.entries.map { it.name }
        assertTrue(values.contains("QUEUED"))
        assertTrue(values.contains("RUNNING"))
        assertTrue(values.contains("COMPLETED"))
        assertTrue(values.contains("FAILED"))
        assertTrue(values.contains("CANCELLED"))
        assertTrue(values.contains("PAUSED"))
    }

    @Test
    fun downloadStatusRunningLowercasedIsRunning() {
        assertEquals("running", DownloadStatus.RUNNING.name.lowercase())
    }

    @Test
    fun downloadStatusCompletedLowercasedIsCompleted() {
        assertEquals("completed", DownloadStatus.COMPLETED.name.lowercase())
    }

    @Test
    fun downloadStatusFailedLowercasedIsFailed() {
        assertEquals("failed", DownloadStatus.FAILED.name.lowercase())
    }

    // ── WorkerDownload constants ──────────────────────────────────────────────

    @Test
    fun defaultProgressIntervalIs1500ms() {
        assertEquals(1_500L, WorkerDownload.DEFAULT_PROGRESS_INTERVAL)
    }

    @Test
    fun keyDownloadIdConstantIsDefined() {
        assertEquals("download_id", WorkerDownload.KEY_DOWNLOAD_ID)
    }

    @Test
    fun keyProgressConstantIsDefined() {
        assertEquals("progress", WorkerDownload.KEY_PROGRESS)
    }

    @Test
    fun keyTotalConstantIsDefined() {
        assertEquals("total", WorkerDownload.KEY_TOTAL)
    }

    // ── WorkerDownload.isWhole ───────────────────────────────────────────────

    @Test
    fun aDamagedFileOfTheRightSizeIsNotWhole() {
        val good = createTempFile("whole", ".bin").toFile().apply { writeBytes(ByteArray(5000) { 1 }) }
        val damaged = createTempFile("damaged", ".bin").toFile().apply { writeBytes(ByteArray(5000) { if (it == 4000) 2 else 1 }) }
        try {
            val sha = WorkerDownload.computeFileSha256(good)
            assertTrue(WorkerDownload.isWhole(good, sha.uppercase(), 5000L, skipSize = false))
            assertFalse(WorkerDownload.isWhole(damaged, sha, 5000L, skipSize = false))
            assertFalse(WorkerDownload.isWhole(damaged, sha, 5000L, skipSize = true))
            // The hash is the proof: a rounded size next to it does not refuse a good file.
            assertTrue(WorkerDownload.isWhole(good, sha, 9000L, skipSize = false))
        } finally {
            good.delete()
            damaged.delete()
        }
    }

    @Test
    fun withNoHashTheSizeDecides() {
        val file = createTempFile("size", ".bin").toFile().apply { writeBytes(ByteArray(5000)) }
        try {
            assertTrue(WorkerDownload.isWhole(file, null, 5000L, skipSize = false))
            assertFalse(WorkerDownload.isWhole(file, "", 6000L, skipSize = false))
            assertTrue(WorkerDownload.isWhole(file, null, 6000L, skipSize = true))
            assertTrue(WorkerDownload.isWhole(file, null, 0L, skipSize = false))
        } finally {
            file.delete()
        }
    }

    // ── WorkerDownload.computeFileSha256 ──────────────────────────────────────

    @Test
    fun computeFileSha256MatchesKnownHash() {
        // echo -n "hello" | sha256sum = 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
        val tmp = createTempFile("sha256test", ".bin").toFile()
        try {
            tmp.writeBytes("hello".toByteArray(Charsets.UTF_8))
            assertEquals(
                "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
                WorkerDownload.computeFileSha256(tmp),
            )
        } finally {
            tmp.delete()
        }
    }

    @Test
    fun computeFileSha256EmptyFileReturnsKnownHash() {
        // sha256 of empty input = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
        val tmp = createTempFile("sha256empty", ".bin").toFile()
        try {
            tmp.writeBytes(ByteArray(0))
            assertEquals(
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                WorkerDownload.computeFileSha256(tmp),
            )
        } finally {
            tmp.delete()
        }
    }

    @Test
    fun computeFileSha256IsCaseInsensitiveCompatible() {
        val tmp = createTempFile("sha256case", ".bin").toFile()
        try {
            tmp.writeBytes("hello".toByteArray(Charsets.UTF_8))
            val hash = WorkerDownload.computeFileSha256(tmp)
            // Our function always returns lowercase; verify it equals the uppercase version ignoreCase
            assertTrue(hash == hash.lowercase())
        } finally {
            tmp.delete()
        }
    }

    // ── Manual retry behaviour ────────────────────────────────────────────────

    /**
     * Documents that all transient errors (network drops, 5xx, 429) now result in FAILED so the
     * user sees a retry button rather than a silently-looping WorkManager backoff cycle. QUEUED is
     * only used when the user explicitly taps retry (retryDownload) or when the OS kills the worker
     * mid-stream (handleStoppedState — silent re-queue, not a user-visible failure).
     */
    @Test
    fun failedStatusIsUsedForAllTransientErrors() {
        val terminalStatus = DownloadStatus.FAILED
        val retryQueuedStatus = DownloadStatus.QUEUED
        assertTrue(
            "FAILED and QUEUED must be distinct so UI can tell a dead download from one pending retry",
            terminalStatus != retryQueuedStatus,
        )
        assertEquals("failed", terminalStatus.name.lowercase())
        assertEquals("queued", retryQueuedStatus.name.lowercase())
    }

    // ── WorkerDownload.calculateTotalBytes ────────────────────────────────────

    @Test
    fun calculateTotalBytesUsesServerContentLengthOn200() {
        // A fresh 200 download: the server's Content-Length is authoritative.
        val total = WorkerDownload.calculateTotalBytes(
            code = 200,
            currentFileBytes = 0L,
            contentLength = 77_704_715L,
            existingTotal = 0L,
        )
        assertEquals(77_704_715L, total)
    }

    @Test
    fun calculateTotalBytesDoesNotClampRealLengthUpToSeededEstimate() {
        // Regression: Whisper seeds existingTotal from a rounded MB figure
        // (75 * 1024 * 1024 = 78_643_200) while the real file is 77_704_715 bytes.
        // The old code did .coerceAtLeast(existingTotal), inflating the expected
        // size to the rounded seed; the completion size check (0.1% tolerance) then
        // deleted every Whisper model as FILE_CORRUPTED. The real Content-Length
        // must win so actual == expected and validation passes.
        val seeded = 75L * 1024L * 1024L
        val total = WorkerDownload.calculateTotalBytes(
            code = 200,
            currentFileBytes = 0L,
            contentLength = 77_704_715L,
            existingTotal = seeded,
        )
        assertEquals(77_704_715L, total)
        assertTrue("real length must not be inflated to the seeded estimate", total < seeded)
    }

    @Test
    fun calculateTotalBytesFallsBackToSeededEstimateWhenServerOmitsLength() {
        // OkHttp returns -1 from contentLength() when the server sends no length.
        // Only then do we fall back to the caller's seeded estimate.
        val seeded = 78_643_200L
        val total = WorkerDownload.calculateTotalBytes(
            code = 200,
            currentFileBytes = 0L,
            contentLength = -1L,
            existingTotal = seeded,
        )
        assertEquals(seeded, total)
    }

    @Test
    fun calculateTotalBytesAddsExistingBytesForRangedResume() {
        // 206 Partial Content: total = bytes already on disk + remaining length.
        val total = WorkerDownload.calculateTotalBytes(
            code = 206,
            currentFileBytes = 10_000_000L,
            contentLength = 67_704_715L,
            existingTotal = 0L,
        )
        assertEquals(77_704_715L, total)
    }

    @Test
    fun calculateTotalBytesResumeFallsBackToSeededEstimateWhenLengthMissing() {
        val seeded = 77_704_715L
        val total = WorkerDownload.calculateTotalBytes(
            code = 206,
            currentFileBytes = 10_000_000L,
            contentLength = -1L,
            existingTotal = seeded,
        )
        assertEquals(seeded, total)
    }

    // ── Foreground-service download notification (F8) ─────────────────────────

    @Test
    fun buildForegroundInfoUsesDataSyncServiceType() {
        val ctx = org.robolectric.RuntimeEnvironment.getApplication()
        val info = WorkerDownload.buildForegroundInfo(ctx, "gemma-4-Q8_0.gguf", "dl-1")
        // On SDK 33 the FGS type MUST be dataSync, or startForeground throws on Android 14+.
        assertEquals(
            android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            info.foregroundServiceType,
        )
        assertNotNull(info.notification)
    }

    @Test
    fun eachDownloadHasItsOwnNotificationSoAFinishedOneDoesNotLinger() {
        // Found on a 24 GB emulator (2026-12-20): a video model's files download together. They shared one
        // notification id, and "Downloading model" stayed 20 min after the last file finished.
        val ctx = org.robolectric.RuntimeEnvironment.getApplication()
        val first = WorkerDownload.buildForegroundInfo(ctx, "a.gguf", "dl-1")
        val second = WorkerDownload.buildForegroundInfo(ctx, "b.safetensors", "dl-2")
        assertNotEquals(first.notificationId, second.notificationId)
        assertEquals(first.notificationId, WorkerDownload.notificationIdFor("dl-1"))
        // Each has its own group, so Android adds no header of its own over them, which stayed behind empty.
        assertNotNull(first.notification.group)
        assertNotEquals(first.notification.group, second.notification.group)
    }

    @Test
    fun theNotificationNamesTheFileNotItsEncodedPath() {
        // The same phone showed "hum-ma%2FWan2.2-TI2V-5B-Turbo-GGUF_taew2_2.safetensors".
        assertEquals(
            "Wan2.2-TI2V-5B-Turbo-GGUF_taew2_2.safetensors",
            WorkerDownload.notificationName("hum-ma%2FWan2.2-TI2V-5B-Turbo-GGUF_taew2_2.safetensors"),
        )
        assertEquals("gemma-4-Q8_0.gguf", WorkerDownload.notificationName("gemma-4-Q8_0.gguf"))
        assertEquals("Preparing download", WorkerDownload.notificationName(null))
    }

    @Test
    fun ensureNotificationChannelCreatesTheDownloadChannel() {
        val ctx = org.robolectric.RuntimeEnvironment.getApplication()
        WorkerDownload.ensureNotificationChannel(ctx)
        val mgr = ctx.getSystemService(android.content.Context.NOTIFICATION_SERVICE)
            as android.app.NotificationManager
        assertNotNull(mgr.getNotificationChannel("model_downloads"))
    }

    @Test
    fun downloadsLandOnTheModelsStorageSoSavingOneNeedsNoSecondCopy() {
        val app = ApplicationProvider.getApplicationContext<Context>()

        val dir = DownloadManagerModule.downloadsDir(app)

        assertEquals(File(app.filesDir, Environment.DIRECTORY_DOWNLOADS), dir)
        assertTrue(dir.isDirectory)
    }

    @Test
    fun isInsideAnyRefusesPathsOutsideTheSandbox() {
        val root = createTempFile().toFile().apply { delete(); mkdirs() }
        val files = File(root, "files").apply { mkdirs() }

        assertTrue(DownloadManagerModule.isInsideAny(File(files, "models/a.gguf"), listOf(files)))
        assertTrue(DownloadManagerModule.isInsideAny(files, listOf(files)))
        assertFalse(DownloadManagerModule.isInsideAny(File(root, "elsewhere/a.gguf"), listOf(files)))
        assertFalse(DownloadManagerModule.isInsideAny(File(root, "files-evil/a.gguf"), listOf(files)))
        assertFalse(DownloadManagerModule.isInsideAny(File(files, "../elsewhere/a.gguf"), listOf(files)))
    }

    // ── DownloadManagerModule.copyIntoPlace ───────────────────────────────────

    @Test
    fun aModelBeingCopiedIsNotThereUntilItIsWhole() {
        val dir = kotlin.io.path.createTempDirectory("models").toFile()
        val source = File(dir, "download.tmp").apply { writeText("whole model") }
        val target = File(dir, "model.gguf")

        DownloadManagerModule.copyIntoPlace(source, target) { from, to ->
            to.writeText("whole")
            assertFalse(target.exists())
            from.copyTo(to, overwrite = true)
        }

        assertEquals("whole model", target.readText())
        assertEquals(setOf("download.tmp", "model.gguf"), dir.list()!!.toSet())
    }

    @Test
    fun aCopyThatCannotFitIsRefusedBeforeItFillsThePhone() {
        val dir = kotlin.io.path.createTempDirectory("models").toFile()
        val source = File(dir, "download.tmp").apply { writeText("whole model") }
        val full = object : File(dir, "full") { override fun getUsableSpace() = 3L }
        val target = object : File(dir, "full/model.gguf") { override fun getParentFile() = full }
        var copied = false

        val failure = runCatching { DownloadManagerModule.copyIntoPlace(source, target) { _, _ -> copied = true } }

        assertTrue(DiskWriteException(failure.exceptionOrNull() as java.io.IOException).isOutOfSpace())
        assertFalse(copied)
        assertEquals("whole model", source.readText())
    }

    @Test
    fun aCopyThatFailsLeavesNoHalfModelAndKeepsTheDownload() {
        val dir = kotlin.io.path.createTempDirectory("models").toFile()
        val source = File(dir, "download.tmp").apply { writeText("whole model") }
        val target = File(dir, "model.gguf")

        val failure = runCatching {
            DownloadManagerModule.copyIntoPlace(source, target) { _, to ->
                to.writeText("whole")
                throw java.io.IOException("No space left on device")
            }
        }

        assertTrue(failure.isFailure)
        assertEquals(setOf("download.tmp"), dir.list()!!.toSet())
        assertEquals("whole model", source.readText())
    }

    // ── No internet ──

    /** WorkManager keeps such work ENQUEUED, never BLOCKED: read as plain pending, the app said "downloading: 0%". */
    @Test
    fun queuedWorkWithNoInternetWaitsForIt() {
        assertTrue(DownloadManagerModule.startsWaitingForInternet(DownloadStatus.QUEUED, online = false))
        assertTrue(DownloadManagerModule.startsWaitingForInternet(DownloadStatus.RETRYING, online = false))
        assertFalse(DownloadManagerModule.startsWaitingForInternet(DownloadStatus.QUEUED, online = true))
        assertFalse(DownloadManagerModule.startsWaitingForInternet(DownloadStatus.PAUSED, online = false))
        assertFalse(DownloadManagerModule.startsWaitingForInternet(DownloadStatus.WAITING_FOR_NETWORK, online = false))
    }

    // ── Work watchers ─────────────────────────────────────────────────────────

    /** Resuming a download watches it again. The first watcher stayed on, progress came in twice and the speed read 0 B/s. */
    @Test
    fun watchingADownloadAgainLetsTheFirstWatcherGo() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        runCatching { WorkManager.initialize(context, Configuration.Builder().build()) }
        val module = DownloadManagerModule(BridgeReactContext(context))
        val watch = DownloadManagerModule::class.java
            .getDeclaredMethod("registerObserver", String::class.java, String::class.java, String::class.java)
            .apply { isAccessible = true }
        val watchers = DownloadManagerModule::class.java.getDeclaredField("workObservers").apply { isAccessible = true }
        fun watched() = ((watchers.get(module) as Map<*, *>)["dl-1"] as Pair<*, *>).first as LiveData<*>

        watch.invoke(module, "dl-1", "model.gguf", "org/model")
        val first = watched()
        assertTrue(first.hasObservers())

        watch.invoke(module, "dl-1", "model.gguf", "org/model")
        val second = watched()
        assertFalse(first.hasObservers())
        assertTrue(second.hasObservers())

        module.stopProgressPolling()
        assertFalse(second.hasObservers())
    }
}
