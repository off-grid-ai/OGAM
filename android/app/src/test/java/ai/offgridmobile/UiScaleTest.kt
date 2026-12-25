package ai.offgridmobile

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import android.content.res.Resources
import com.facebook.react.uimanager.DisplayMetricsHolder
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowDisplay

/**
 * A OnePlus Nord 5 set to 1080 wide: Android says 480 dpi, the panel really shows 384. React
 * Native must give JS the same width it lays out with, or everything placed from it lands off.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33], application = Application::class, qualifiers = "w360dp-h792dp-xxhdpi")
class UiScaleTest {
  /** Reads its resources the way MainApplication does. */
  private class ScaledContext(base: Context) : ContextWrapper(base) {
    override fun getResources(): Resources = super.getResources().also { UiScale.applyTo(it, baseContext) }
  }

  private fun phone(fontScale: Float = 1f): Context {
    val config = Configuration().apply { this.fontScale = fontScale }
    return ScaledContext(RuntimeEnvironment.getApplication().createConfigurationContext(config))
  }

  @Before
  fun panel() = setPanel(384f)

  private fun setPanel(dpi: Float) {
    Shadows.shadowOf(ShadowDisplay.getDefaultDisplay()).apply {
      setXdpi(dpi)
      setYdpi(dpi)
    }
  }

  @Test
  fun `the window JS sees is as wide as the screen React Native lays out`() {
    DisplayMetricsHolder.initDisplayMetrics(phone())
    val window = DisplayMetricsHolder.getWindowDisplayMetrics()
    val screen = DisplayMetricsHolder.getScreenDisplayMetrics()
    assertEquals(screen.density, window.density, 0f)
    assertEquals(360f, window.widthPixels / window.density, 0f)
  }

  @Suppress("DEPRECATION")
  @Test
  fun `text is sized by the real panel, on top of the person's font size`() {
    DisplayMetricsHolder.initDisplayMetrics(phone(fontScale = 0.9f))
    assertEquals(3f * 0.9f * 0.8f, DisplayMetricsHolder.getScreenDisplayMetrics().scaledDensity, 0.001f)
  }

  @Suppress("DEPRECATION")
  @Test
  fun `reading twice does not scale text twice`() {
    val phone = phone()
    phone.resources
    assertEquals(2.4f, phone.resources.displayMetrics.scaledDensity, 0.001f)
  }

  @Suppress("DEPRECATION")
  @Test
  fun `a phone with an honest density keeps its text size`() {
    setPanel(480f)
    assertEquals(3f, phone().resources.displayMetrics.scaledDensity, 0f)
  }
}
