package ai.offgridmobile.sealedmedia

import java.io.File
import java.net.ServerSocket
import java.net.Socket
import java.nio.file.Files
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test

/** A shared recording's pieces, over a real socket and into a real file. */
class SealedPieceTest {
    private val key = ByteArray(32) { it.toByte() }
    private val recording = ByteArray(2_500) { (it * 7).toByte() }
    private val chunk = 1_000
    private val sealed = ArrayList<ByteArray>()
    private lateinit var folder: File
    private lateinit var file: File
    private lateinit var server: ServerSocket

    /** What storage does with the next request: the status, and how much of the body it sends. */
    private var status = 206
    private var sent = Int.MAX_VALUE
    private var asked = ""

    @Before
    fun setUp() {
        folder = Files.createTempDirectory("sealed").toFile()
        file = File(folder, "meetings/shared.part")
        recording.toList().chunked(chunk).forEachIndexed { i, plain ->
            val nonce = ByteArray(12) { (i + 1).toByte() }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            cipher.updateAAD("ogai-recording:$i:3".toByteArray())
            sealed.add(nonce + cipher.doFinal(plain.toByteArray()))
        }
        server = ServerSocket(0)
        thread(isDaemon = true) {
            while (!server.isClosed) runCatching { server.accept().use(::answer) }
        }
    }

    @After
    fun tearDown() {
        server.close()
        folder.deleteRecursively()
    }

    private fun answer(socket: Socket) {
        val head = generateSequence { socket.getInputStream().read().takeIf { it >= 0 }?.toChar() }
            .scan("") { text, c -> text + c }.first { it.endsWith("\r\n\r\n") }
        asked = Regex("(?i)range: bytes=(\\d+-\\d+)").find(head)!!.groupValues[1]
        val (from, to) = asked.split("-").map(String::toInt)
        val body = sealed.reduce(ByteArray::plus).copyOfRange(from, to + 1)
        socket.getOutputStream().run {
            write("HTTP/1.1 $status X\r\ncontent-length: ${body.size}\r\nconnection: close\r\n\r\n".toByteArray())
            write(body, 0, minOf(sent, body.size))
            flush()
        }
    }

    private fun take(index: Int, key: ByteArray = this.key, aad: String = "ogai-recording:$index:3"): SealedPiece.Taken {
        val start = index * (chunk + 28L)
        return SealedPiece(
            url = "http://127.0.0.1:${server.localPort}/video",
            start = start,
            end = start + sealed[index].size,
            whole = false,
            key = key,
            aad = aad.toByteArray(),
            file = file,
            offset = index * chunk.toLong(),
        ).take()
    }

    @Test
    fun `the pieces make the recording, byte for byte`() {
        for (i in 0..2) assertEquals("ok", take(i).state)
        assertEquals("2056-2583", asked)
        assertArrayEquals(recording, file.readBytes())
    }

    @Test
    fun `a line that drops mid-piece leaves the file as it was, and the next try carries on`() {
        take(0)
        sent = 400
        assertEquals("offline", take(1).state)
        assertEquals(1_000L, file.length())
        sent = Int.MAX_VALUE
        take(1)
        take(2)
        assertArrayEquals(recording, file.readBytes())
    }

    @Test
    fun `storage that refuses writes nothing and says why`() {
        for (refusal in listOf(404, 403, 500, 200)) {
            status = refusal
            assertEquals(SealedPiece.Taken("refused", refusal), take(0))
        }
        assertFalse(file.exists())
    }

    @Test
    fun `a wrong key or a piece from another place is not opened`() {
        assertEquals("malformed", take(0, key = ByteArray(32)).state)
        assertEquals("malformed", take(0, aad = "ogai-recording:1:3").state)
        assertFalse(file.exists())
    }

    @Test
    fun `no server is offline`() {
        server.close()
        assertEquals("offline", take(0).state)
    }
}
