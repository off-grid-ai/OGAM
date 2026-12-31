package ai.offgridmobile

import android.app.Application
import android.system.ErrnoException
import android.system.OsConstants
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class)
class PhoneNetworkTest {
    @Test
    fun `an address that is not found or not reached is offline, whatever the phone says`() {
        assertTrue(PhoneNetwork.isOffline(UnknownHostException("huggingface.co"), saysOnline = true))
        val unreachable = ConnectException("connect failed").apply {
            initCause(ErrnoException("connect", OsConstants.ENETUNREACH))
        }
        assertTrue(PhoneNetwork.isOffline(unreachable, saysOnline = true))
    }

    @Test
    fun `a server that was reached and failed is not offline, unless the phone says so`() {
        val refused = ConnectException("connect failed").apply {
            initCause(ErrnoException("connect", OsConstants.ECONNREFUSED))
        }
        for (failure in listOf(refused, SocketException("Connection reset"), SocketTimeoutException())) {
            assertFalse(PhoneNetwork.isOffline(failure, saysOnline = true))
            assertTrue(PhoneNetwork.isOffline(failure, saysOnline = false))
        }
    }
}
