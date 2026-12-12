package expo.modules.approveevidence

import android.os.Handler
import android.os.Looper
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ApproveEvidenceModule : Module() {
  private val evidence = StudentEvidence()
  private val main = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("ApproveEvidence")
    AsyncFunction("enrollmentKey") { scope: String -> evidence.enrollmentKey(scope) }
    AsyncFunction("sign") { scope: String, challenge: String -> evidence.sign(scope, challenge) }
    AsyncFunction("scan") { company: Int, promise: Promise ->
      main.post {
        val activity = appContext.currentActivity
        if (activity == null || (activity as? LifecycleOwner)?.lifecycle?.currentState != Lifecycle.State.RESUMED) {
          promise.reject("ERR_SCAN", "Open the app to scan.", null)
        } else {
          evidence.scan(activity, company) { value ->
            if (value == null) promise.reject("ERR_SCAN", "Room signal unavailable.", null)
            else promise.resolve(value)
          }
        }
      }
      Unit
    }
    AsyncFunction("stop") { main.post { evidence.stop() }; Unit }
    OnActivityEntersBackground { main.post { evidence.stop() } }
    OnDestroy { main.post { evidence.stop() } }
  }
}
