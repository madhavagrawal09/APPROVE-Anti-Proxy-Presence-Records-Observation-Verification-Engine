import CoreBluetooth
import CryptoKit
import ExpoModulesCore
import Security
import UIKit

private extension Data {
  var hex: String { map { String(format: "%02x", $0) }.joined() }
}

private enum KeyError: Error { case unavailable }

private func key(_ scope: String, create: Bool) throws -> SecKey {
  let tag = Data(("approve." + Data(SHA256.hash(data: Data(scope.utf8))).hex).utf8)
  let query: [CFString: Any] = [
    kSecClass: kSecClassKey, kSecAttrApplicationTag: tag, kSecAttrKeyClass: kSecAttrKeyClassPrivate,
    kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecReturnRef: true
  ]
  var item: CFTypeRef?
  let status = SecItemCopyMatching(query as CFDictionary, &item)
  if status == errSecSuccess, let item { return (item as! SecKey) }
  guard create, status == errSecItemNotFound,
        let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                     .privateKeyUsage, nil) else { throw KeyError.unavailable }
  let attrs: [CFString: Any] = [
    kSecAttrTokenID: kSecAttrTokenIDSecureEnclave, kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom,
    kSecAttrKeySizeInBits: 256,
    kSecPrivateKeyAttrs: [kSecAttrIsPermanent: true, kSecAttrApplicationTag: tag, kSecAttrAccessControl: access] as [CFString: Any]
  ]
  guard let created = SecKeyCreateRandomKey(attrs as CFDictionary, nil) else { throw KeyError.unavailable }
  return created
}

private final class RoomScanner: NSObject, CBCentralManagerDelegate {
  private var manager: CBCentralManager?
  private var pending: Promise?
  private var deadline: DispatchWorkItem?
  private var company = 0

  func scan(_ company: Int, _ promise: Promise) {
    guard pending == nil, UIApplication.shared.applicationState == .active else {
      promise.reject("ERR_SCAN", "Open the app to scan."); return
    }
    self.company = company
    pending = promise
    manager = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false])
    let timeout = DispatchWorkItem { [weak self] in self?.finish(nil) }
    deadline = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: timeout)
  }

  func finish(_ value: String?) {
    guard let promise = pending else { return }
    pending = nil
    deadline?.cancel()
    deadline = nil
    if manager?.isScanning == true { manager?.stopScan() }
    manager?.delegate = nil
    manager = nil
    if let value { promise.resolve(value) }
    else { promise.reject("ERR_SCAN", "Room signal unavailable.") }
  }

  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    guard central === manager else { return }
    switch central.state {
    case .poweredOn: central.scanForPeripherals(withServices: nil)
    case .unknown, .resetting: break
    default: finish(nil)
    }
  }

  func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                      advertisementData: [String: Any], rssi RSSI: NSNumber) {
    guard central === manager, let data = advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data,
          data.count == 22, Int(data[0]) + 256 * Int(data[1]) == company,
          data[2..<6].elementsEqual("APV1".utf8) else { return }
    finish(Data(data.dropFirst(6)).hex)
  }
}

public final class ApproveEvidenceModule: Module {
  private let scanner = RoomScanner()
  public func definition() -> ModuleDefinition {
    Name("ApproveEvidence")
    AsyncFunction("enrollmentKey") { (scope: String) -> String in
      guard let pub = SecKeyCopyPublicKey(try key(scope, create: true)),
            let bytes = SecKeyCopyExternalRepresentation(pub, nil) else { throw KeyError.unavailable }
      return (bytes as Data).hex
    }
    AsyncFunction("sign") { (scope: String, challenge: String) -> String in
      guard challenge.range(of: #"\Aapprove:check-in:v1:[0-9]+:[0-9]+:[0-9a-f]{64}\z"#, options: .regularExpression) != nil,
            let sig = SecKeyCreateSignature(try key(scope, create: false), .ecdsaSignatureMessageX962SHA256,
                                            Data(challenge.utf8) as CFData, nil) else { throw KeyError.unavailable }
      return (sig as Data).hex
    }
    AsyncFunction("scan") { (company: Int, promise: Promise) in self.scanner.scan(company, promise) }.runOnQueue(.main)
    AsyncFunction("stop") { self.scanner.finish(nil) }.runOnQueue(.main)
    OnAppEntersBackground { DispatchQueue.main.async { self.scanner.finish(nil) } }
    OnDestroy { [scanner] in DispatchQueue.main.async { scanner.finish(nil) } }
  }
}
