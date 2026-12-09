package ai.offgridmobile.reinstall

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.google.android.gms.auth.blockstore.Blockstore
import com.google.android.gms.auth.blockstore.DeleteBytesRequest
import com.google.android.gms.auth.blockstore.RetrieveBytesRequest
import com.google.android.gms.auth.blockstore.StoreBytesData

/**
 * Small values that must outlive an uninstall on this phone: the device id and the Pro licence.
 *
 * allowBackup is off, so the Keychain is wiped by an uninstall and a reinstaller lost Pro and burned
 * a new seat. Google Block Store keeps up to 16 entries of 4 KB across a reinstall on the same
 * device. Cloud backup stays off: nothing leaves the phone.
 */
class ReinstallStoreModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val client by lazy { Blockstore.getClient(reactApplicationContext) }

    override fun getName(): String = "ReinstallStore"

    @ReactMethod
    fun get(key: String, promise: Promise) {
        val request = RetrieveBytesRequest.Builder().setKeys(listOf(key)).build()
        client.retrieveBytes(request)
            .addOnSuccessListener { response ->
                val bytes = response.blockstoreDataMap[key]?.bytes
                promise.resolve(bytes?.toString(Charsets.UTF_8))
            }
            .addOnFailureListener { promise.reject("REINSTALL_STORE_GET", it) }
    }

    @ReactMethod
    fun set(key: String, value: String, promise: Promise) {
        val data = StoreBytesData.Builder()
            .setKey(key)
            .setBytes(value.toByteArray(Charsets.UTF_8))
            .setShouldBackupToCloud(false)
            .build()
        client.storeBytes(data)
            .addOnSuccessListener { promise.resolve(true) }
            .addOnFailureListener { promise.reject("REINSTALL_STORE_SET", it) }
    }

    @ReactMethod
    fun remove(key: String, promise: Promise) {
        val request = DeleteBytesRequest.Builder().setKeys(listOf(key)).build()
        client.deleteBytes(request)
            .addOnSuccessListener { promise.resolve(it) }
            .addOnFailureListener { promise.reject("REINSTALL_STORE_REMOVE", it) }
    }
}
