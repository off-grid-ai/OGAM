package ai.offgridmobile.sealedmedia

import org.junit.Assert.assertEquals
import org.junit.Test

class PassphraseKeyTest {
    @Test
    fun `the keys are the ones RFC 7914 gives`() {
        fun key(passphrase: String, salt: String, n: Int, r: Int, p: Int) =
            PassphraseKey.stretch(passphrase.toByteArray(), salt.toByteArray(), n, r, p, 64).joinToString("") { "%02x".format(it) }
        assertEquals("7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2d5432955613f0fcf62d49705242a9af9e61e85dc0d651e40dfcf017b45575887", key("pleaseletmein", "SodiumChloride", 16384, 8, 1))
        assertEquals("fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640", key("password", "NaCl", 1024, 8, 16))
    }
}
