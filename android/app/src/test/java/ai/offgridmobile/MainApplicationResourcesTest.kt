package ai.offgridmobile

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import android.content.res.Resources
import android.hardware.display.DisplayManager
import android.util.DisplayMetrics
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDisplay

/**
 * The real MainApplication over Android's real DisplayManager, which belongs to the application and
 * asks it for its resources while it reads the display.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class, qualifiers = "w360dp-h792dp-xxhdpi")
class MainApplicationResourcesTest {
  /** Counts the reads that reach Android, and hands out the application's own DisplayManager, as ContextImpl does. */
  private class Base(base: Context) : ContextWrapper(base) {
    lateinit var application: Application
    var reads = 0

    override fun getResources(): Resources {
      reads++
      // Stands in for the stack running out: a loop ends here instead of going on for minutes.
      if (reads > 100) throw StackOverflowError("the application asked itself for its resources $reads times")
      return super.getResources()
    }

    override fun getSystemService(name: String): Any? =
      if (name == Context.DISPLAY_SERVICE) displays else super.getSystemService(name)

    private val displays by lazy {
      DisplayManager::class.java.getConstructor(Context::class.java).newInstance(application)
    }
  }

  @Suppress("DEPRECATION")
  @Test
  fun `one read of the resources measures the display once, and still scales the text`() {
    Shadows.shadowOf(ShadowDisplay.getDefaultDisplay()).apply {
      // Twice as fine as the phone's default density: text then comes out twice as large.
      setXdpi(2f * DisplayMetrics.DENSITY_DEVICE_STABLE)
      setYdpi(2f * DisplayMetrics.DENSITY_DEVICE_STABLE)
    }
    // A font size of its own gives this context fresh metrics, read from the panel set above.
    val config = Configuration().apply { fontScale = 1f }
    val base = Base(RuntimeEnvironment.getApplication().createConfigurationContext(config))
    val app = MainApplication()
    base.application = app
    ContextWrapper::class.java.getDeclaredMethod("attachBaseContext", Context::class.java)
      .apply { isAccessible = true }
      .invoke(app, base)

    val metrics = app.resources.displayMetrics

    assertTrue("one read became ${base.reads}", base.reads in 2..5)
    assertEquals(2f * metrics.density, metrics.scaledDensity, 0.001f)
  }
}
