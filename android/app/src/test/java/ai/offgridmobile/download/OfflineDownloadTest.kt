package ai.offgridmobile.download

import ai.offgridmobile.PhoneNetwork
import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.Data
import androidx.work.ForegroundUpdater
import androidx.work.ListenableWorker.Result
import androidx.work.ProgressUpdater
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.impl.utils.futures.SettableFuture
import androidx.work.impl.utils.taskexecutor.WorkManagerTaskExecutor
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.Promise
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNetworkCapabilities
import org.robolectric.shadows.ShadowStatFs

/** The phone says it is online throughout, as it does behind a VPN left on. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class OfflineDownloadTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val dao = DownloadDatabase.getInstance(context).downloadDao()
    private val file = File(context.filesDir, "m.gguf")
    private val notified = mutableListOf<String>()
    private val client = WorkerDownload.httpClient
    private val wait = WorkerDownload.offlineRetryMs

    @Before
    fun sayOnline() {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        val internet = ShadowNetworkCapabilities.newInstance()
        shadowOf(internet).addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        shadowOf(connectivity).setNetworkCapabilities(connectivity.activeNetwork, internet)
        assertTrue(PhoneNetwork.isOnline(context))
    }

    @After
    fun putBack() {
        WorkerDownload.httpClient = client
        WorkerDownload.offlineRetryMs = wait
    }

    /** Runs a download on WorkManager's last allowed try; its first requests fail with [failures]. */
    private fun run(failures: List<IOException>, seen: MutableList<DownloadStatus> = mutableListOf()): Result = runBlocking {
        val left = failures.toMutableList()
        WorkerDownload.offlineRetryMs = { 1L }
        WorkerDownload.httpClient = OkHttpClient.Builder().addInterceptor { chain ->
            seen += runBlocking { dao.getDownload("d")!!.status }
            if (left.isNotEmpty()) throw left.removeAt(0)
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK")
                .body("abc".toResponseBody()).build()
        }.build()
        dao.insertDownload(
            DownloadEntity(
                id = "d", url = "https://huggingface.co/x/resolve/main/m.gguf", fileName = "m.gguf", modelId = "x/m",
                destination = file.path, totalBytes = 0, downloadedBytes = 0, status = DownloadStatus.QUEUED,
                createdAt = 0,
            ),
        )
        worker(tries = 5).doWork()
    }

    private fun worker(tries: Int): WorkerDownload {
        val done = { SettableFuture.create<Void>().apply { set(null) } }
        val background = Executors.newSingleThreadExecutor()
        return WorkerDownload(
            context,
            WorkerParameters(
                UUID.randomUUID(), Data.Builder().putString(WorkerDownload.KEY_DOWNLOAD_ID, "d").build(), emptyList(),
                WorkerParameters.RuntimeExtras(), tries, 0, background, Dispatchers.Default,
                WorkManagerTaskExecutor(background), androidx.work.DefaultWorkerFactory,
                ProgressUpdater { _, _, _ -> done() }, ForegroundUpdater { _, _, info ->
                    notified += NotificationCompat.getContentTitle(info.notification).toString()
                    done()
                },
            ),
        )
    }

    @Test
    fun `a download waits out any time offline and then finishes, though the phone says it is online`() {
        val seen = mutableListOf<DownloadStatus>()
        assertEquals(Result.success(), run(List(20) { UnknownHostException("huggingface.co") }, seen))
        assertEquals("abc", file.readText())
        // From the first failed try to the last, the row says it waits for the internet.
        assertEquals(List(20) { DownloadStatus.WAITING_FOR_NETWORK }, seen.drop(1))
        // So does its notification, until bytes arrive again.
        assertEquals(listOf("Downloading model", "Waiting for the internet", "Downloading model"), notified)
    }

    /** Android downloads landed on shared storage before 2027: one half done there when the app updates goes on there. */
    @Test
    fun `a download half done where they used to land finishes there and is saved as the model`() {
        val old = File(context.getExternalFilesDir("Download"), "d_m.gguf").apply { writeText("ab") }
        ShadowStatFs.registerStats(old.parentFile, 1000, 1000, 1000) // The fake phone is full unless told otherwise.
        val ranges = mutableListOf<String?>()
        WorkerDownload.httpClient = OkHttpClient.Builder().addInterceptor { chain ->
            ranges += chain.request().header("Range")
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(206).message("Partial")
                .body("c".toResponseBody()).build()
        }.build()
        val model = File(context.filesDir, "models/m.gguf")
        runBlocking {
            dao.insertDownload(row(old, DownloadStatus.QUEUED))
            assertEquals(Result.success(), worker(tries = 0).doWork())
            assertEquals("abc", old.readText())
            call { module().moveCompletedDownload("d", model.path, it) }
            assertEquals(null, dao.getDownload("d"))
        }
        assertEquals(listOf<String?>("bytes=2-"), ranges)
        assertEquals("abc", model.readText())
        assertFalse(old.exists())
    }

    @Test
    fun `a pause keeps what arrived, a cancel leaves nothing behind`() {
        val part = File(DownloadManagerModule.downloadsDir(context), "d_m.gguf").apply { writeText("ab") }
        runBlocking { dao.insertDownload(row(part, DownloadStatus.RUNNING)) }

        call { module().pauseDownload("d", it) }
        assertEquals("ab", part.readText())
        assertEquals(DownloadStatus.PAUSED, runBlocking { dao.getDownload("d")!!.status })

        call { module().cancelDownload("d", it) }
        assertFalse(part.exists())
    }

    private fun row(at: File, status: DownloadStatus) = DownloadEntity(
        id = "d", url = "https://huggingface.co/x/resolve/main/m.gguf", fileName = "m.gguf", modelId = "x/m",
        destination = at.path, totalBytes = 3, downloadedBytes = at.length(), status = status, createdAt = 0,
    )

    private fun module(): DownloadManagerModule {
        runCatching { WorkManager.initialize(context, Configuration.Builder().build()) }
        return DownloadManagerModule(BridgeReactContext(context))
    }

    /** Makes the call the app makes and waits for its answer. */
    private fun call(ask: (Promise) -> Unit) {
        val answer = CountDownLatch(1)
        var refused: Any? = null
        ask(Proxy.newProxyInstance(javaClass.classLoader, arrayOf(Promise::class.java)) { _, method, args ->
            if (method.name == "reject") refused = args?.joinToString()
            answer.countDown()
            null
        } as Promise)
        for (i in 0 until 200) {
            shadowOf(Looper.getMainLooper()).idle()
            if (answer.await(25, TimeUnit.MILLISECONDS)) break
        }
        assertEquals(0L, answer.count)
        assertEquals(null, refused)
    }

    @Test
    fun `a server that was reached and does not answer still ends after the allowed tries`() {
        assertEquals(Result.failure(), run(listOf(SocketTimeoutException())))
        assertEquals(DownloadStatus.FAILED, runBlocking { dao.getDownload("d")!!.status })
    }

    @Test
    fun `the notification Android 11 and older ask for first is the download's own, so it goes with it`() {
        run(emptyList())
        val first = runBlocking { worker(tries = 0).getForegroundInfo() }
        assertEquals(WorkerDownload.notificationIdFor("d"), first.notificationId)
        assertEquals("m.gguf", NotificationCompat.getContentText(first.notification).toString())
    }
}
