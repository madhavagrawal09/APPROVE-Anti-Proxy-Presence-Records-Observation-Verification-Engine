import React, {useEffect, useRef, useState} from 'react';
import {AppState, Platform, Pressable, StyleSheet, Text, View} from 'react-native';
import {studentApi, SignInRequired, type Auth} from './api';
import {evidenceBridge} from './evidenceBridge';

type Props = {base: string; auth: Auth; session?: string; onPresent?: () => void; expire: (message: string) => void};
type Action = 'room' | 'device' | 'key';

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
  panel: {gap: 10}, button: {paddingVertical: 12, paddingHorizontal: 14, borderColor: '#719486', borderWidth: 1, borderRadius: 8},
  label: {fontWeight: '600', color: '#143E35'}, key: {fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace'},
});
