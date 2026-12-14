Pod::Spec.new do |s|
  s.name = 'ApproveEvidence'
  s.version = '0.1.0'
  s.summary = 'Foreground room scan and student challenge signing'
  s.author = 'APPROVE'
  s.homepage = 'https://github.com/madhavagrawal09/APPROVE-Anti-Proxy-Presence-Records-Observation-Verification-Engine'
  s.license = 'Apache-2.0'
  s.source = { :git => s.homepage + '.git' }
  s.platform = :ios, '15.1'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'CoreBluetooth', 'Security', 'CryptoKit'
  s.source_files = '*.swift'
end
