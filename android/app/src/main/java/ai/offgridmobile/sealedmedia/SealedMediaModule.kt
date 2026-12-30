package ai.offgridmobile.sealedmedia

import ai.offgridmobile.SafePromise
import android.system.ErrnoException
import android.system.OsConstants
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import java.io.File
import java.util.concurrent.Executors

/** Opens what someone shared, away from the JavaScript thread: a recording's pieces, a passphrase's key. */
class SealedMediaModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val work = Executors.newSingleThreadExecutor()

    override fun getName(): String = NAME

    /** Resolves { state, status }. Rejects when the disk refuses the write, with ENOSPC when it is full. */
    @ReactMethod
    fun takePiece(piece: ReadableMap, promise: Promise) {
        val safe = SafePromise(promise, NAME)
        work.execute {
            try {
                val taken = SealedPiece(
                    url = piece.getString("url")!!,
                    start = piece.getDouble("start").toLong(),
                    end = piece.getDouble("end").toLong(),
                    whole = piece.getBoolean("whole"),
                    key = Base64.decode(piece.getString("key"), Base64.DEFAULT),
                    aad = piece.getString("aad")!!.toByteArray(Charsets.US_ASCII),
                    file = File(piece.getString("path")!!),
                    offset = piece.getDouble("offset").toLong(),
                ).take()
                safe.resolve(
                    Arguments.createMap().apply {
                        putString("state", taken.state)
                        putInt("status", taken.status)
                    },
                )
            } catch (error: Exception) {
                val full = generateSequence<Throwable>(error) { it.cause }
                    .any { it is ErrnoException && it.errno == OsConstants.ENOSPC }
                // The class only: a message can hold the address.
                safe.reject(if (full) "ENOSPC" else "sealed_media", "could not save the recording: ${error.javaClass.simpleName}")
            }
        }
    }

    /** Resolves the passphrase's key (PassphraseKey). Everything goes in and out as base64. */
    @ReactMethod
    fun stretchPassphrase(ask: ReadableMap, promise: Promise) {
        val safe = SafePromise(promise, NAME)
        work.execute {
            try {
                val key = PassphraseKey.stretch(
                    passphrase = Base64.decode(ask.getString("passphrase"), Base64.DEFAULT),
                    salt = Base64.decode(ask.getString("salt"), Base64.DEFAULT),
                    n = ask.getInt("n"),
                    r = ask.getInt("r"),
                    p = ask.getInt("p"),
                    bytes = ask.getInt("bytes"),
                )
                safe.resolve(Base64.encodeToString(key, Base64.NO_WRAP))
            } catch (error: Throwable) { // Out of memory too: the caller then does it in JavaScript.
                safe.reject("sealed_media", "could not stretch the passphrase: ${error.javaClass.simpleName}")
            }
        }
    }

    override fun invalidate() {
        work.shutdown()
        super.invalidate()
    }

    private companion object {
        const val NAME = "SealedMediaModule"
    }
}
