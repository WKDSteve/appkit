// A short secret of the page (a token), sealed for the shell: AES-256-GCM with a key of the Android Keystore that cannot
// be exported. The bytes: a version, the nonce (made by the Keystore, new each time), the text with its tag. The name of
// the secret is authenticated with them, so the seal of one secret does not open as another. The shell keeps the bytes in a file
// (`appkit-mobile::secret`), whose software stand-in writes the same form.

package io.github.wkdsteve.appkit

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.InvalidKeyException
import java.security.Key
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object Sealed {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val CIPHER = "AES/GCM/NoPadding"
    private const val VERSION: Byte = 1
    private const val NONCE = 12
    private const val TAG = 16

    /** The keys of secrets have names of their own: never the alias of a device key. */
    private fun alias(name: String) = "secret-$name"

    private fun store(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    /** Not bound to the person: the page asks GitHub at its start, without a prompt. Not in the StrongBox either, whose
     *  few slots the device keys take. */
    private fun make(name: String): SecretKey {
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val spec = KeyGenParameterSpec.Builder(alias(name), purposes)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
            init(spec)
            generateKey()
        }
    }

    fun seal(name: String, plain: ByteArray): ByteArray {
        val kept = try {
            store().getKey(alias(name), null)
        } catch (e: UnrecoverableKeyException) {
            null
        }
        val sealed = kept?.let {
            try {
                sealWith(it, name, plain)
            } catch (e: InvalidKeyException) {
                null
            }
        }
        // None yet, or one that is of no use any more: a new one takes its place, there is a new secret to seal.
        return sealed ?: sealWith(make(name), name, plain)
    }

    /** Refuses with `gone` what will never open; any other throw is a "not now". */
    fun open(name: String, sealed: ByteArray): ByteArray {
        val key = try {
            store().getKey(alias(name), null)
        } catch (e: UnrecoverableKeyException) {
            null
        } ?: throw Refusal("gone")
        return openWith(key, name, sealed)
    }

    fun forget(name: String) {
        val store = store()
        if (store.containsAlias(alias(name))) store.deleteEntry(alias(name))
        if (store.containsAlias(alias(name))) throw Refusal("failed")
    }

    internal fun sealWith(key: Key, name: String, plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(CIPHER)
        // The nonce is the Keystore's: it takes none from the caller.
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(name.toByteArray())
        val text = cipher.doFinal(plain)
        check(cipher.iv.size == NONCE)
        return byteArrayOf(VERSION) + cipher.iv + text
    }

    internal fun openWith(key: Key, name: String, sealed: ByteArray): ByteArray {
        if (sealed.size < 1 + NONCE + TAG || sealed[0] != VERSION) throw Refusal("gone")
        val cipher = Cipher.getInstance(CIPHER)
        try {
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG * 8, sealed, 1, NONCE))
            cipher.updateAAD(name.toByteArray())
            return cipher.doFinal(sealed, 1 + NONCE, sealed.size - 1 - NONCE)
        } catch (e: BadPaddingException) {
            // The tag does not fit (AEADBadTagException): another key, another name, or changed bytes.
            throw Refusal("gone")
        } catch (e: InvalidKeyException) {
            // The Keystore does not say apart whether this is for now or for good. Taken as for good, the person
            // enters the secret once more; the other way round the app could fail at every start.
            throw Refusal("gone")
        }
    }
}
