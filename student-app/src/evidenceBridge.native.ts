import { requireOptionalNativeModule } from 'expo';
import { PermissionsAndroid, Platform } from 'react-native';
import type { EvidenceBridge } from './evidenceBridge';

const native = requireOptionalNativeModule<Omit<EvidenceBridge, 'scan'> & {scan(company: number): Promise<string>}>('ApproveEvidence');
export const evidenceBridge: EvidenceBridge | null = native && {
  enrollmentKey: scope => native.enrollmentKey(scope),
  sign: (scope, challenge) => native.sign(scope, challenge),
  stop: () => native.stop(),
  async scan(company, stillActive) {
    if (Platform.OS === 'android') {
      const permissions = PermissionsAndroid.PERMISSIONS;
      const requested = [permissions.ACCESS_COARSE_LOCATION, permissions.ACCESS_FINE_LOCATION] as
        (typeof permissions[keyof typeof permissions])[];
      if (Number(Platform.Version) >= 31) requested.push(permissions.BLUETOOTH_SCAN);
      const result = await PermissionsAndroid.requestMultiple(requested);
      if (requested.some(permission => result[permission] !== PermissionsAndroid.RESULTS.GRANTED)) {
        throw new Error('Room scan permission was not granted.');
      }
    }
    if (!stillActive()) throw new Error('Scan cancelled.');
    return native.scan(company);
  },
};
