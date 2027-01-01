package ai.offgridmobile.download

import ai.offgridmobile.PhoneNetwork
import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.core.app.NotificationCompat
import androidx.test.core.app.ApplicationProvider
import androidx.work.Data
import androidx.work.ForegroundUpdater
import androidx.work.ListenableWorker.Result
import androidx.work.ProgressUpdater
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.impl.utils.futures.SettableFuture
import androidx.work.impl.utils.taskexecutor.WorkManagerTaskExecutor
import java.io.File
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.UUID
import java.util.concurrent.Executors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNetworkCapabilities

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
