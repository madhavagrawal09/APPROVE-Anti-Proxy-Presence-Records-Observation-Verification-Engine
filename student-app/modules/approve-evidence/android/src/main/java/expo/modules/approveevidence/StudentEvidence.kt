package expo.modules.approveevidence

import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.bluetooth.le.*
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.*
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
private val marker = "APV1".toByteArray(Charsets.US_ASCII)

internal class StudentEvidence {
  private val handler = Handler(Looper.getMainLooper())
  private var stopScan: (() -> Unit)? = null

  private fun alias(scope: String) = "approve." + MessageDigest.getInstance("SHA-256")
    .digest(scope.toByteArray(Charsets.UTF_8)).hex()

  private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  @Synchronized
  fun enrollmentKey(scope: String): String {
    val name = alias(scope)
    val keys = store()
    if (!keys.containsAlias(name)) {
      val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
      generator.initialize(KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256).build())
      generator.generateKeyPair()
    }
    return publicPoint(keys.getCertificate(name).publicKey as ECPublicKey)
  }

  // All scan state and callbacks are serialized on the main looper.
  @SuppressLint("MissingPermission")
  fun scan(context: Context, company: Int, complete: (String?) -> Unit) {
    if (stopScan != null) {
      complete(null)
      return
    }
    var scanner: BluetoothLeScanner? = null
    var callback: ScanCallback? = null
    var finished = false
    lateinit var timeout: Runnable
    fun finish(value: String?) {
      if (finished) return
      finished = true
      handler.removeCallbacks(timeout)
      callback?.let { runCatching { scanner?.stopScan(it) } }
      stopScan = null
      complete(value)
    }
    timeout = Runnable { finish(null) }
    try {
      val activeScanner = requireNotNull((context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager)
        .adapter?.bluetoothLeScanner)
      scanner = activeScanner
      val listener = object : ScanCallback() {
        override fun onScanResult(type: Int, result: ScanResult) {
          val data = result.scanRecord?.getManufacturerSpecificData(company) ?: return
          roomPayload(data)?.let { finish(it) }
        }
        override fun onScanFailed(code: Int) { finish(null) }
      }
      callback = listener
      stopScan = { finish(null) }
      handler.postDelayed(timeout, 10000)
      activeScanner.startScan(listOf(ScanFilter.Builder().setManufacturerData(company, marker).build()),
        ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), listener)
    } catch (_: Exception) { finish(null) }
  }

  fun stop() { stopScan?.invoke() }

  fun sign(scope: String, challenge: String): String {
    require(Regex("approve:check-in:v1:[0-9]+:[0-9]+:[0-9a-f]{64}").matches(challenge))
    val key = store().getKey(alias(scope), null) as? PrivateKey ?: error("Enrollment required")
    return Signature.getInstance("SHA256withECDSA").run {
      initSign(key)
      update(challenge.toByteArray(Charsets.US_ASCII))
      sign().hex()
    }
  }
}

internal fun roomPayload(data: ByteArray): String? {
  if (data.size != 20 || !data.copyOfRange(0, 4).contentEquals(marker)) return null
  return data.copyOfRange(4, 20).hex()
}

internal fun publicPoint(publicKey: ECPublicKey): String {
  val point = publicKey.w
  return "04" + point.affineX.toString(16).padStart(64, '0') + point.affineY.toString(16).padStart(64, '0')
}
