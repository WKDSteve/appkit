// Screen protection: no screenshot, no picture in the app switcher, no screen recording. It is on unless the
// person switched it off in the settings of the app. The activity applies it in onCreate, before anything is drawn:
//
//     override fun onCreate(savedInstanceState: Bundle?) {
//       ScreenProtection.apply(this)
//       super.onCreate(savedInstanceState)
//     }
//
// The choice has a file of its own, so unpairing does not switch anything.

package io.github.wkdsteve.appkit

import android.app.Activity
import android.content.Context
import android.view.WindowManager

object ScreenProtection {
    private const val PREFS = "appkit-screen"
    private const val KEY = "protect"

    /** Whether it is on: yes, unless "off" can be read. */
    fun isOn(context: Context): Boolean =
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY, true)
        } catch (e: Exception) {
            true
        }

    /** Set or clear the flag of the window as the choice says. On the UI thread. */
    fun apply(activity: Activity) {
        if (isOn(activity)) {
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        } else {
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
    }

    /** Keep the choice; false when it could not be written, and then the old choice stays in force (a failed commit
     *  has already changed the value in memory). The window follows with [apply]. */
    fun keep(context: Context, on: Boolean): Boolean {
        val before = isOn(context)
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.edit().putBoolean(KEY, on).commit()) return true
        prefs.edit().putBoolean(KEY, before).apply()
        return false
    }
}
