package ai.offgridmobile.chipprobe

import android.app.Application
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.Process
import android.os.RemoteException
import android.system.Os
import kotlin.concurrent.thread

/**
 * Tries one chip with one model, in the process ":probe". A graphics driver can kill the process it runs in, and
 * nothing catches that; here it kills this one and the app only sees the connection end (ChipProbeModule).
 *
 * The process lives for one try. It ends itself when the app lets go of it, which also stops a chip that hangs
 * and gives its memory back at once.
 */
class ChipProbeService : Service() {
    private val messenger = Messenger(Handler(Looper.getMainLooper()) { message ->
        val answerTo = message.replyTo
        val ask = Bundle(message.data)
        thread(name = "chip-probe") { answer(answerTo, runProbe(ask)) }
        true
    })

    override fun onBind(intent: Intent?): IBinder = messenger.binder

    override fun onUnbind(intent: Intent?): Boolean {
        Process.killProcess(Process.myPid())
        return false
    }

    private fun answer(to: Messenger, result: String) {
        val message = Message.obtain()
        message.data = Bundle().apply { putString(RESULT, result) }
        try {
            to.send(message)
        } catch (_: RemoteException) {
            Process.killProcess(Process.myPid()) // The app is gone: nobody is waiting.
        }
    }

    private fun runProbe(ask: Bundle): String {
        // Where the NPU finds its own libraries; the app's process has it set by llama.rn.
        ask.getString("adspPath")?.let { Os.setenv("ADSP_LIBRARY_PATH", it, true) }
        return ChipProbeNative.run(
            core = ask.getString("core").orEmpty(),
            model = ask.getString("model").orEmpty(),
            devices = ask.getStringArray("devices").orEmpty(),
            prompts = ask.getStringArray("prompts").orEmpty(),
            freshReads = ask.getInt("freshReads"),
            top = ask.getInt("top"),
            contextSize = ask.getInt("contextSize"),
            batch = ask.getInt("batch"),
            microBatch = ask.getInt("microBatch"),
            threads = ask.getInt("threads"),
            useMmap = ask.getBoolean("useMmap"),
        )
    }

    companion object {
        const val RESULT = "result"

        /** Whether this is the probe's process, where the app itself (React Native) must not start. */
        fun isProbeProcess(app: Application): Boolean {
            val name = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) Application.getProcessName()
            else java.io.File("/proc/self/cmdline").readText().trimEnd('\u0000')
            return name == "${app.packageName}:probe"
        }
    }
}
