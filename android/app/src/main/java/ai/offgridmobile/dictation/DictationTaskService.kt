package ai.offgridmobile.dictation

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/** Runs the JS dictation task (`OffGridDictation`) for one recording, with the app open or not. */
class DictationTaskService : HeadlessJsTaskService() {
    override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
        val path = intent?.getStringExtra("path") ?: return null
        // No deadline: a long recording on a slow phone, or a computer far away, takes what it takes.
        return HeadlessJsTaskConfig("OffGridDictation", Arguments.createMap().apply {
            putString("path", path)
            putBoolean("live", intent.getBooleanExtra("live", false))
        }, 0, true)
    }
}
