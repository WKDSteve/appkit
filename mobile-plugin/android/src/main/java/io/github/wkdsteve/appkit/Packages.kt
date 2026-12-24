// The packages of an update (docs/MOBILE.md, "Updating the app"): what the platform reads from the installed app and from
// a downloaded file, and handing that file to the installer of Android. Whether it may be handed over is decided in Rust
// (appkit-mobile, `update`), from what is read here.
//
// The installer always asks the person: the session never says USER_ACTION_NOT_REQUIRED.

package io.github.wkdsteve.appkit

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.core.content.pm.PackageInfoCompat
import java.io.File
import java.security.MessageDigest

/** A refusal as one of the words the shell knows. */
internal class Refusal(val word: String) : Exception(word)

internal object Packages {
    private const val RESULT = "io.github.wkdsteve.appkit.INSTALL_RESULT"

    @Suppress("DEPRECATION")
    private fun flags(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES
        else PackageManager.GET_SIGNATURES

    /** Those that sign it now, not those of its past: an old key must not pass for the present one. */
    @Suppress("DEPRECATION")
    private fun signers(info: PackageInfo): List<Signature> =
        (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.signingInfo?.apkContentsSigners
        else info.signatures).orEmpty().filterNotNull()

    /** What the installed app is, or the file `path`. A file whose signature cannot be read has no certificates. */
    fun facts(context: Context, path: String?): Triple<String, Long, List<String>> {
        val manager = context.packageManager
        val info = if (path == null) manager.getPackageInfo(context.packageName, flags())
        else manager.getPackageArchiveInfo(own(context, path).path, flags()) ?: throw Refusal("missing")
        val digests = signers(info).map { signer ->
            MessageDigest.getInstance("SHA-256").digest(signer.toByteArray())
                .joinToString("") { "%02x".format(it) }
        }
        return Triple(info.packageName, PackageInfoCompat.getLongVersionCode(info), digests)
    }

    /** The file `path`, only from the app's private folders: nothing another app could change after it was checked. */
    private fun own(context: Context, path: String): File {
        val file = File(path).canonicalFile
        val inside = listOf(context.cacheDir, context.filesDir).any { file.startsWith(it.canonicalFile) }
        if (!inside || !file.isFile) throw Refusal("missing")
        return file
    }

    /** Whether the person lets this app hand packages to the installer. Android 7 has one switch for all apps and says so
     *  in the installer itself. */
    fun mayInstall(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        return try {
            context.packageManager.canRequestPackageInstalls()
        } catch (e: SecurityException) {
            // The app's manifest does not ask for REQUEST_INSTALL_PACKAGES: it is not one that updates itself.
            throw Refusal("unsupported")
        }
    }

    /** The page of the system where the person allows it for this app; none on Android 7. */
    fun settings(context: Context): Intent? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
        return Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
    }

    /** Hands the file to the installer and shows its question; `done` gets null (installed) or the word of the refusal.
     *  After an update of itself the system ends the app, so null is rarely seen. */
    fun install(activity: Activity, path: String, done: (String?) -> Unit) {
        val file = own(activity, path)
        val installer = activity.packageManager.packageInstaller
        // One at a time: a question the person left open is answered with "cancelled".
        installer.mySessions.forEach { abandon(installer, it.sessionId) }
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(activity.packageName)
            setSize(file.length())
        }
        val id = installer.createSession(params)
        var receiver: BroadcastReceiver? = null
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, file.length()).use { out ->
                    file.inputStream().use { it.copyTo(out) }
                    session.fsync(out)
                }
                val action = "$RESULT.$id"
                receiver = listen(activity, action, done)
                // Mutable: the installer adds its answer. It names this app, so nobody else can receive it.
                val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
                val answer = PendingIntent.getBroadcast(
                    activity,
                    id,
                    Intent(action).setPackage(activity.packageName),
                    PendingIntent.FLAG_UPDATE_CURRENT or mutable,
                )
                session.commit(answer.intentSender)
            }
        } catch (e: Exception) {
            // The throw is the answer: nothing may come after it.
            try {
                receiver?.let { activity.applicationContext.unregisterReceiver(it) }
            } catch (gone: IllegalArgumentException) {
                // The answer was there before the throw: it took itself off, and the session still has to go.
            }
            abandon(installer, id)
            throw e
        }
    }

    private fun abandon(installer: PackageInstaller, id: Int) {
        try {
            installer.abandonSession(id)
        } catch (e: SecurityException) {
            // Ended already.
        }
    }

    private fun listen(activity: Activity, action: String, done: (String?) -> Unit): BroadcastReceiver {
        val app = activity.applicationContext
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    @Suppress("DEPRECATION")
                    val question =
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                        } else {
                            intent.getParcelableExtra(Intent.EXTRA_INTENT)
                        }
                    try {
                        activity.startActivity(question!!)
                        // The answer of the person comes with the next broadcast.
                        return
                    } catch (e: Exception) {
                        finish("failed")
                        return
                    }
                }
                finish(
                    when (status) {
                        PackageInstaller.STATUS_SUCCESS -> null
                        PackageInstaller.STATUS_FAILURE_ABORTED -> "cancelled"
                        PackageInstaller.STATUS_FAILURE_BLOCKED -> "blocked"
                        PackageInstaller.STATUS_FAILURE_STORAGE -> "storage"
                        PackageInstaller.STATUS_FAILURE_CONFLICT,
                        PackageInstaller.STATUS_FAILURE_INCOMPATIBLE,
                        PackageInstaller.STATUS_FAILURE_INVALID -> "unfit"
                        else -> "failed"
                    }
                )
            }

            private fun finish(word: String?) {
                app.unregisterReceiver(this)
                done(word)
            }
        }
        ContextCompat.registerReceiver(app, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
        return receiver
    }
}
