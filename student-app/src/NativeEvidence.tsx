import React, {useEffect, useRef, useState} from 'react';
import {AppState, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import {studentApi, SignInRequired, type Auth} from './api';
import {evidenceBridge} from './evidenceBridge';

type Props = {base: string; auth: Auth; session?: string; onPresent?: () => void; expire: (message: string) => void};
type Action = 'room' | 'device' | 'key';

export function DeviceEnrollment({base, auth, visible, expire}: {base: string; auth: Auth; visible: boolean; expire: Props['expire']}) {
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<{status: 'PENDING' | 'BOUND'; fingerprint: string} | null>(null);
  const [error, setError] = useState('');
  const mounted = useRef(false), lock = useRef(false);
  async function refresh() {
    if (!evidenceBridge || lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const key = await evidenceBridge.enrollmentKey(JSON.stringify([base.replace(/\/+$/, ''), auth.username]));
      if (!mounted.current) return;
      const result = await studentApi(base).requestDeviceEnrollment(auth, key);
      if (mounted.current) setReceipt(result);
    } catch (e) {
      if (mounted.current) {
        setReceipt(null);
        if (e instanceof SignInRequired) expire(e.message);
        else setError(e instanceof Error ? e.message : 'Device enrollment is unavailable.');
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    void refresh(); // Mounted once for this signed-in student, not each check-in screen.
    return () => { mounted.current = false; };
  }, [base, auth]);
  if (!evidenceBridge || !visible) return null;
  return <View style={styles.panel}>
    <Text style={styles.heading}>Device approval</Text>
    <Text style={styles.copy} accessibilityLiveRegion="polite">{busy ? 'Checking device binding…' : receipt?.status === 'BOUND' ?
      'This phone is bound.' : receipt?.status === 'PENDING' ? 'Device request sent. Ask your administrator to approve this phone.' : 'Device binding not confirmed.'}</Text>
    {receipt?.status === 'PENDING' && <Text selectable style={styles.key}>Fingerprint: {receipt.fingerprint}</Text>}
    {!!error && <Text accessibilityRole="alert">{error}</Text>}
    {receipt?.status !== 'BOUND' && <Pressable accessibilityRole="button" disabled={busy}
      accessibilityState={{disabled: busy}} onPress={() => void refresh()} style={styles.button}>
      <Text style={styles.label}>Check device approval</Text>
    </Pressable>}
  </View>;
}

export function NativeEvidence({base, auth, session, onPresent, expire}: Props) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [key, setKey] = useState('');
  const [verified, setVerified] = useState({room: false, device: false});
  const generation = useRef(0);
  const locked = useRef(false);
  useEffect(() => {
    const invalidate = () => {
      generation.current++;
      locked.current = false;
      void evidenceBridge?.stop().catch(() => {});
    };
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background') {
        invalidate(); setBusy(false); setKey(''); setNotice('');
      }
    });
    return () => { sub.remove(); invalidate(); };
  }, []);
  if (!evidenceBridge) return null;

  async function perform(action: Action) {
    if (!evidenceBridge || locked.current) return;
    locked.current = true;
    setBusy(true); setNotice('');
    const current = ++generation.current;
    const active = () => current === generation.current && AppState.currentState !== 'background';
    const scope = JSON.stringify([base.replace(/\/+$/, ''), auth.username]);
    const api = studentApi(base);
    try {
      if (action === 'key') {
        const publicKey = await evidenceBridge.enrollmentKey(scope);
        if (!/^04[0-9a-f]{128}$/.test(publicKey)) throw new Error();
        if (active()) setKey(publicKey);
      } else if (session) {
        let outcome: 'pending' | 'present';
        if (action === 'room') {
          const config = process.env.EXPO_PUBLIC_BLE_COMPANY_ID;
          if (!config || !/^[0-9a-fA-F]{4}$/.test(config)) {
            setNotice('Room scanning needs a configured anchor company ID.'); return;
          }
          const payload = await evidenceBridge.scan(parseInt(config, 16), active);
          if (!active()) return;
          outcome = await api.addRoom(auth, session, payload);
        } else {
          outcome = await api.addDevice(auth, session, async challenge => {
            if (!active()) throw new Error();
            const signature = await evidenceBridge!.sign(scope, challenge);
            if (!active()) throw new Error();
            return signature;
          });
        }
        if (active()) {
          if (outcome === 'present') onPresent?.();
          else setVerified(v => ({...v, [action]: true}));
        }
      }
    } catch (err) {
      if (active()) {
        if (err instanceof SignInRequired) expire(err.message);
        else setNotice(action === 'key' ? 'Device key unavailable. Contact your administrator.' :
          action === 'room' ? 'Room evidence unconfirmed. Check Bluetooth and scan permission, then retry.' :
          'Device evidence unconfirmed. Check administrator enrollment and retry while class is open.');
      }
    } finally { if (current === generation.current) { locked.current = false; setBusy(false); } }
  }
  function button(label: string, action: Action, disabled = false) {
    return <Pressable accessibilityRole="button" accessibilityState={{disabled: busy || disabled}}
      disabled={busy || disabled} onPress={() => void perform(action)} style={styles.button}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>;
  }
  return <View style={styles.panel}>
    {session ? <>
      <Text style={styles.heading}>Complete verification</Text>
      <Text style={styles.copy}>Verify the room and registered device while class is open.</Text>
      {button(verified.room ? 'Room evidence confirmed' : 'Scan room anchor', 'room', verified.room)}
      {button(verified.device ? 'Device evidence confirmed' : 'Sign device challenge', 'device', verified.device)}
    </> : <>
      {button('Show device enrollment key', 'key')}
      {!!key && <><Text>Give this public key to your administrator for identity verification and enrollment.</Text>
        <Text selectable style={styles.key}>{key}</Text></>}
    </>}
    {busy && <Text accessibilityLiveRegion="polite">Working…</Text>}
    {!!notice && <Text accessibilityRole="alert">{notice}</Text>}
  </View>;
}
const styles = StyleSheet.create({
  panel: {gap: 9, padding: 12, borderWidth: 1, borderColor: '#D6DFEB', borderRadius: 12, backgroundColor: '#FFF'},
  button: {paddingVertical: 10, paddingHorizontal: 12, minHeight: 44, justifyContent:'center',
    borderColor: '#BDCCE0', borderWidth: 1, borderRadius: 9, backgroundColor: '#F5F8FD'},
  heading: {fontSize:15, fontWeight: '700', color:'#16243B'},
  copy: {fontSize:14, lineHeight:20, color:'#465971'},
  label: {fontWeight: '600', color: '#244575'}, key: {fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace'},
});
