package ai.offgridmobile.sealedmedia

import java.nio.ByteBuffer
import java.nio.ByteOrder
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * scrypt (RFC 7914): the passphrase of a share, stretched to a key. Android has none of its own, and in
 * the app's JavaScript it takes many seconds with the screen frozen.
 */
object PassphraseKey {
    fun stretch(passphrase: ByteArray, salt: ByteArray, n: Int, r: Int, p: Int, bytes: Int): ByteArray {
        require(n > 1 && n and (n - 1) == 0) { "n must be a power of two" }
        val block = 128 * r
        val mixed = pbkdf2(passphrase, salt, p * block)
        val words = IntArray(block / 4)
        for (i in 0 until p) {
            val part = ByteBuffer.wrap(mixed, i * block, block).order(ByteOrder.LITTLE_ENDIAN).asIntBuffer()
            part.get(words)
            mix(words, n, r)
            part.rewind()
            part.put(words)
        }
        return pbkdf2(passphrase, mixed, bytes)
    }

    /** PBKDF2 with HMAC-SHA256 and one round, which is all scrypt asks of it. */
    private fun pbkdf2(passphrase: ByteArray, salt: ByteArray, bytes: Int): ByteArray {
        val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(passphrase, "HmacSHA256")) }
        val out = ByteArray(bytes)
        var at = 0
        var index = 1
        while (at < bytes) {
            mac.update(salt)
            val block = mac.doFinal(ByteBuffer.allocate(4).putInt(index++).array())
            val take = minOf(block.size, bytes - at)
            block.copyInto(out, at, 0, take)
            at += take
        }
        return out
    }

    private fun mix(x: IntArray, n: Int, r: Int) {
        val size = 32 * r
        val table = IntArray(size * n)
        val spare = IntArray(size)
        val salsa = IntArray(16)
        for (i in 0 until n) {
            x.copyInto(table, i * size)
            mixBlock(x, spare, salsa, r)
        }
        repeat(n) {
            val from = (x[size - 16] and (n - 1)) * size
            for (k in 0 until size) x[k] = x[k] xor table[from + k]
            mixBlock(x, spare, salsa, r)
        }
    }

    private fun mixBlock(b: IntArray, y: IntArray, x: IntArray, r: Int) {
        b.copyInto(x, 0, (2 * r - 1) * 16, 2 * r * 16)
        for (i in 0 until 2 * r) {
            for (k in 0 until 16) x[k] = x[k] xor b[i * 16 + k]
            salsa8(x)
            x.copyInto(y, (i / 2 + (i and 1) * r) * 16)
        }
        y.copyInto(b)
    }

    private fun salsa8(b: IntArray) {
        val x = b.copyOf()
        repeat(4) {
            quarter(x, 0, 4, 8, 12); quarter(x, 5, 9, 13, 1); quarter(x, 10, 14, 2, 6); quarter(x, 15, 3, 7, 11)
            quarter(x, 0, 1, 2, 3); quarter(x, 5, 6, 7, 4); quarter(x, 10, 11, 8, 9); quarter(x, 15, 12, 13, 14)
        }
        for (i in 0 until 16) b[i] += x[i]
    }

    private fun quarter(x: IntArray, a: Int, b: Int, c: Int, d: Int) {
        x[b] = x[b] xor (x[a] + x[d]).rotateLeft(7)
        x[c] = x[c] xor (x[b] + x[a]).rotateLeft(9)
        x[d] = x[d] xor (x[c] + x[b]).rotateLeft(13)
        x[a] = x[a] xor (x[d] + x[c]).rotateLeft(18)
    }
}
