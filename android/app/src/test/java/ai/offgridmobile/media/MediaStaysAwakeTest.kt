package ai.offgridmobile.media

import ai.offgrid.ogai.media.MediaService
import android.app.Application
import android.app.Service
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowPowerManager

/**
 * A clip, a picture or a film is finished with the screen off: the processor stays on for as long as
 * the work runs, and not a moment longer.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class MediaStaysAwakeTest {
    @Before fun startClean() { ShadowPowerManager.reset() }

    private fun staysAwakeWhileRunning(service: Class<out Service>) {
        val running = Robolectric.buildService(service).create().startCommand(0, 1)
        val lock = ShadowPowerManager.getLatestWakeLock()
        assertNotNull("no wake lock: the work stands still when the screen is off", lock)
        assertTrue(lock.isHeld)
        running.destroy()
        assertFalse("the phone is kept awake after the work ended", lock.isHeld)
    }

    @Test fun clipsAndPictures() = staysAwakeWhileRunning(MediaService::class.java)

    @Suppress("UNCHECKED_CAST")
    @Test fun films() {
        // Films come with Pro; a build without it has no such service.
        val film = runCatching { Class.forName("ai.offgridmobile.film.FilmRenderService") }.getOrNull()
        assumeTrue(film != null)
        staysAwakeWhileRunning(film as Class<out Service>)
    }
}
