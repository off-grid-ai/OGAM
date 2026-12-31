package ai.offgridmobile.sealedmedia

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * One piece of a shared recording: fetched, opened with its key and put in its place in the file.
 *
 * How a recording is cut up and what each piece is authenticated against is decided once, in the shared
 * sync package, and passed down. JavaScript has no AES of its own here, and four megabytes a time over
 * the bridge would cost more than the download. Plain JVM code, so its test runs it as itself.
 */
class SealedPiece(
    private val url: String,
    /** The piece's bytes in the sealed object, [end] not included. */
    private val start: Long,
    private val end: Long,
    /** The sealed object is this one piece, so storage may answer 200 with all of it. */
    private val whole: Boolean,
    private val key: ByteArray,
    private val aad: ByteArray,
    private val file: File,
    /** Where the opened bytes go. */
    private val offset: Long,
) {
    /** [status] is storage's answer, 0 when there was none. */
    data class Taken(val state: String, val status: Int)

    /** Throws only when the disk refuses the write. */
    fun take(): Taken {
        val length = (end - start).toInt()
        val connection = try {
            URL(url).openConnection() as HttpURLConnection
        } catch (_: IOException) {
            return Taken(OFFLINE, 0)
        }
        var status = 0
        val sealed = try {
            connection.connectTimeout = CONNECT_MS
            connection.readTimeout = READ_MS
            connection.setRequestProperty("Range", "bytes=$start-${end - 1}")
            // Asked for as it lies in storage: a transparent gzip would drop the range.
            connection.setRequestProperty("Accept-Encoding", "identity")
            status = connection.responseCode
            if (status != 206 && !(whole && status in 200..299)) return Taken(REFUSED, status)
            read(connection, length)
        } catch (_: IOException) {
            return Taken(OFFLINE, status)
        } finally {
            connection.disconnect()
        }
        if (sealed.size != length) return Taken(OFFLINE, status)
        val plain = try {
            open(sealed)
        } catch (_: GeneralSecurityException) {
            return Taken(MALFORMED, status)
        } catch (_: IllegalArgumentException) {
            return Taken(MALFORMED, status)
        }
        write(plain)
        return Taken(OK, status)
    }

    /** At most one byte more than the piece, so a server that ignores the range cannot fill memory. */
    private fun read(connection: HttpURLConnection, length: Int): ByteArray {
        val out = ByteArrayOutputStream(length)
        val buffer = ByteArray(64 * 1024)
        connection.inputStream.use { body ->
            while (out.size() <= length) {
                val n = body.read(buffer, 0, minOf(buffer.size, length + 1 - out.size()))
                if (n <= 0) break
                out.write(buffer, 0, n)
            }
        }
        return out.toByteArray()
    }

    private fun open(sealed: ByteArray): ByteArray {
        if (sealed.size < NONCE_BYTES + TAG_BYTES) throw GeneralSecurityException("too short")
        return Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BYTES * 8, sealed, 0, NONCE_BYTES))
            updateAAD(aad)
            doFinal(sealed, NONCE_BYTES, sealed.size - NONCE_BYTES)
        }
    }

    private fun write(plain: ByteArray) {
        file.parentFile?.mkdirs()
        RandomAccessFile(file, "rw").use {
            it.seek(offset)
            it.write(plain)
            // Whatever an earlier try left behind this piece goes: the file's size is how far it came.
            it.setLength(offset + plain.size)
        }
    }

    companion object {
        const val OK = "ok"
        const val OFFLINE = "offline"
        const val REFUSED = "refused"
        const val MALFORMED = "malformed"
        private const val NONCE_BYTES = 12
        private const val TAG_BYTES = 16
        private const val CONNECT_MS = 15_000
        private const val READ_MS = 30_000
    }
}
