package expo.modules.approveevidence

import java.security.KeyPairGenerator
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import org.junit.Assert.*
import org.junit.Test

class StudentEvidenceTest {
  @Test fun acceptsOnlyCompletePilotFrames() {
    val token = ByteArray(16) { (255 - it).toByte() }
    val frame = "APV1".toByteArray() + token
    assertEquals("fffefdfcfbfaf9f8f7f6f5f4f3f2f1f0", roomPayload(frame))
    assertNull(roomPayload("APV2".toByteArray() + token))
    assertNull(roomPayload(frame.copyOf(19)))
    assertNull(roomPayload(frame.copyOf(21)))
  }

  @Test fun exportsTheUncompressedPublicPoint() {
    val generator = KeyPairGenerator.getInstance("EC")
    generator.initialize(ECGenParameterSpec("secp256r1"))
    val key = generator.generateKeyPair().public as ECPublicKey
    val encoded = publicPoint(key)
    assertEquals(130, encoded.length)
    assertTrue(encoded.startsWith("04"))
    assertEquals(key.encoded.takeLast(65).joinToString("") { "%02x".format(it) }, encoded)
  }
}
