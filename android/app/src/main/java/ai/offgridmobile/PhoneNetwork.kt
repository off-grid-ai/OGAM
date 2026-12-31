package ai.offgridmobile

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.system.ErrnoException
import android.system.OsConstants
import java.net.NoRouteToHostException
import java.net.UnknownHostException

/** The one place that answers whether the phone is online. The computer app follows the same rule. */
object PhoneNetwork {

    /**
     * What the phone says of itself. It can say yes with no internet behind it (Wi-Fi without a line, a
     * VPN left on), so a failed request is asked too: [isOffline]. Not NET_CAPABILITY_VALIDATED: a VPN
     * with nothing under it keeps it, and a network that blocks Google's check never gets it.
     */
    fun isOnline(context: Context): Boolean {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        val network = connectivity?.getNetworkCapabilities(connectivity.activeNetwork)
        return network?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    }

    /** Whether [failure] is the phone being offline: it says so, or the address was not found or not reached. */
    fun isOffline(failure: Throwable, saysOnline: Boolean): Boolean = !saysOnline || neverReachedAServer(failure)

    private fun neverReachedAServer(failure: Throwable): Boolean =
        generateSequence(failure) { it.cause }.take(MAX_CAUSES).any {
            it is UnknownHostException || it is NoRouteToHostException ||
                (it is ErrnoException && (it.errno == OsConstants.ENETUNREACH || it.errno == OsConstants.EHOSTUNREACH))
        }

    private const val MAX_CAUSES = 8
}
