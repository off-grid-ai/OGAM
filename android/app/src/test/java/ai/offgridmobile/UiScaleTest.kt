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
  private class ScaledContext(base: Context, private val defaultDpi: Int) : ContextWrapper(base) {
    override fun getResources(): Resources = super.getResources().also { UiScale.applyTo(it, baseContext, defaultDpi) }
  }

  private fun phone(fontScale: Float = 1f, densityDpi: Int = 480, defaultDpi: Int = 480): Context {
    val config = Configuration().apply {
      this.fontScale = fontScale
      this.densityDpi = densityDpi
    }
    return ScaledContext(RuntimeEnvironment.getApplication().createConfigurationContext(config), defaultDpi)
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
  private fun textScale(phone: Context) = phone.resources.displayMetrics.scaledDensity

  @Test
  fun `text is never drawn smaller than the phone asks for`() {
    assertEquals(3f, textScale(phone()), 0.001f)
  }

  @Test
  fun `the person's font size reaches the text`() {
    assertEquals(3f * 1.3f, textScale(phone(fontScale = 1.3f)), 0.001f)
    assertEquals(3f * 0.85f, textScale(phone(fontScale = 0.85f)), 0.001f)
  }

  @Test
  fun `the person's display size reaches the text`() {
    setPanel(480f)
    assertEquals(4f, textScale(phone(densityDpi = 640)), 0.001f)
    assertEquals(2.5f, textScale(phone(densityDpi = 400)), 0.001f)
  }

  @Test
  fun `a panel finer than its density keeps its larger text, at any display size`() {
    setPanel(528f)
    assertEquals(3.3f, textScale(phone()), 0.001f)
    assertEquals(4.4f, textScale(phone(densityDpi = 640)), 0.001f)
  }

  @Test
  fun `reading twice does not scale text twice`() {
    setPanel(528f)
    val phone = phone()
    phone.resources
    assertEquals(3.3f, textScale(phone), 0.001f)
  }
}
