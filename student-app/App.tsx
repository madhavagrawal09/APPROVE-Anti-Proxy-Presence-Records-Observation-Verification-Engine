import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StatusBar,
  StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DeviceEnrollment, NativeEvidence } from './src/NativeEvidence';
import { Auth, ConnectionUnconfirmed, parseScan, type SavedCheckIn, SignInRequired, studentApi, validSession } from './src/api';
import { freshRetry, qrRetryWaitMs, type QrRetry } from './src/qrRetry';
import { AttendanceReport } from './src/AttendanceReport';
import { DemoPrivacyNotice } from './src/DemoPrivacyNotice';

const base = process.env.EXPO_PUBLIC_API_URL || (Platform.OS === 'android'
  ? 'http://10.0.2.2:8765/api/v1' : 'http://127.0.0.1:8765/api/v1');
const ink = '#16243B', brand = '#2955AE', accent = '#DCE8FF';
const message = (err: unknown) => err instanceof Error ? err.message : 'Please try again.';

function Button({ label, onPress, disabled = false, secondary = false }: {
  label: string; onPress: () => void; disabled?: boolean; secondary?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [s.button, secondary && s.secondaryButton,
      { opacity: disabled ? .56 : pressed ? .81 : 1 }]}>
    <Text style={[s.buttonText, secondary && s.secondaryText]}>{label}</Text>
    <Text accessible={false} style={[s.arrow, secondary && s.secondaryText]}>→</Text>
  </Pressable>;
}

function Activate({ done }: {done: (activated: boolean) => void}) {
  const [code, setCode] = useState(''), [password, setPassword] = useState(''), [confirm, setConfirm] = useState('');
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function submit() {
    if (lock.current) return;
    if (password !== confirm) { setError('The passwords don’t match.'); return; }
    lock.current = true; setBusy(true); setError('');
    try { await studentApi(base).activate(code.trim(), password); done(true); }
    catch (err) { setError(message(err)); }
    finally { lock.current = false; setBusy(false); }
  }
  return <>
    <Text accessibilityRole="header" style={s.heading}>Activate your account</Text>
    <Text style={s.intro}>Enter the one-time code from your administrator and choose a password.</Text>
    <View style={s.card}>
      <Text style={s.label}>Activation code</Text>
      <TextInput accessibilityLabel="Activation code" style={s.input} value={code} onChangeText={setCode}
        editable={!busy} autoCapitalize="none" autoCorrect={false} autoComplete="off" maxLength={128}/>
      <Text style={s.label}>New password (at least 12 characters)</Text>
      <TextInput accessibilityLabel="New password" style={s.input} value={password} onChangeText={setPassword}
        editable={!busy} secureTextEntry autoComplete="new-password"/>
      <Text style={s.label}>Confirm password</Text>
      <TextInput accessibilityLabel="Confirm password" style={s.input} value={confirm} onChangeText={setConfirm}
        editable={!busy} secureTextEntry autoComplete="new-password" onSubmitEditing={submit}/>
      {!!error && <Text accessibilityRole="alert" style={s.warning}>{error}</Text>}
      <Button label={busy ? 'Activating…' : 'Set password'} disabled={busy || !code.trim() || !password || !confirm} onPress={submit}/>
      <Button secondary label="Back to sign-in" disabled={busy} onPress={() => done(false)}/>
    </View>
  </>;
}

function SignIn({ onLogin, notice }: { onLogin: (auth: Auth) => void; notice: string }) {
  const [username, setUsername] = useState(''), [password, setPassword] = useState('');
  const [error, setError] = useState(notice), [busy, setBusy] = useState(false);
  const [warming, setWarming] = useState(false);
  const [activating, setActivating] = useState(false), [activated, setActivated] = useState(false);
  const lock = useRef(false);
  async function submit() {
    if (lock.current || !username.trim() || !password) return;
    lock.current = true; setBusy(true); setError(''); setActivated(false);
    try { onLogin(await studentApi(base).signIn(username.trim(), password, () => setWarming(true))); }
    catch (err) { setError(message(err)); } finally { lock.current = false; setWarming(false); setBusy(false); }
  }
  if (activating) return <Activate done={success => { setActivating(false); setActivated(success); }}/>;
  return <>
    <Text accessibilityRole="header" style={s.heading}>Student sign-in</Text>
    <Text style={s.intro}>Use your institution account to check in to class.</Text>
    {activated && <Text accessibilityLiveRegion="polite" style={s.copy}>Account activated. Sign in with your student username and new password.</Text>}
    <View style={s.card}>
      <Text style={s.label}>Username</Text>
      <TextInput accessibilityLabel="Username" style={s.input} value={username} editable={!busy} autoCapitalize="none"
        autoCorrect={false} autoComplete="username" placeholder="Your username" placeholderTextColor="#62756D" onChangeText={setUsername}/>
      <Text style={s.label}>Password</Text>
      <TextInput accessibilityLabel="Password" style={s.input} value={password} editable={!busy} secureTextEntry autoComplete="current-password"
        autoCapitalize="none" placeholder="Your password" placeholderTextColor="#62756D" onChangeText={setPassword} onSubmitEditing={submit}/>
      {!!error && <Text accessibilityRole="alert" style={s.warning}>{error}</Text>}
      {warming && <Text accessibilityLiveRegion="polite" style={s.copy}>Starting the attendance service. Your sign-in will continue automatically.</Text>}
      <Button label={busy ? 'Signing in…' : 'Sign in'} disabled={busy || !username.trim() || !password} onPress={submit}/>
    </View>
    <Button secondary label="Activate account" disabled={busy} onPress={() => {
      setPassword(''); setError(''); setActivated(false); setActivating(true);
    }}/>
  </>;
}

type Screen =
  | { kind: 'ready' | 'camera' | 'waiting' | 'report' }
  | { kind: 'camera-submit' }
  | { kind: 'camera-retry'; retry: QrRetry }
  | { kind: 'legacy'; proof: string }
  | { kind: 'pending' | 'present'; session: string; at: string }
  | { kind: 'rescan'; session: string }
  | { kind: 'recover'; session: string; status?: SavedCheckIn; message?: string; checking?: boolean }
  | { kind: 'error'; text: string };

function Attendance({ auth, expire }: { auth: Auth; expire: (text: string) => void }) {
  const [screen, set] = useState<Screen>({ kind: 'ready' });
  const [permission, ask] = useCameraPermissions();
  const [session, setSession] = useState('');
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  const gate = useRef(false), mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const sub = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => { mounted.current = false; sub.remove(); };
  }, []);
  async function start() {
    if (gate.current) return;
    gate.current = true;
    try {
      const granted = permission?.granted || (permission?.canAskAgain !== false && (await ask()).granted);
      if (mounted.current) set(granted ? { kind: 'camera' } :
        { kind: 'error', text: 'Allow camera access in your device or browser settings to scan a classroom code.' });
    } catch { if (mounted.current) set({ kind: 'error', text: 'Camera access is unavailable on this device.' }); }
    finally { gate.current = false; }
  }
  async function send(id: string, proof: string, camera?: 'first' | 'retry') {
    set({ kind: camera ? 'camera-submit' : 'waiting' });
    try {
      const result = await studentApi(base).checkIn(auth, id, proof);
      if (!mounted.current) return;
      if (result.kind === 'pending' || result.kind === 'present') set({ ...result, session: id });
      else if (result.kind === 'rescan') set(camera === 'first'
        ? { kind: 'camera-retry', retry: { session: id, proof } }
        : { kind: 'rescan', session: id });
      else set({ kind: 'error', text: result.message });
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof SignInRequired) expire(err.message);
      else if (err instanceof ConnectionUnconfirmed) set({ kind: 'recover', session: id });
      else set({ kind: 'error', text: message(err) });
    } finally { gate.current = false; }
  }
  async function recover(current: Extract<Screen, {kind: 'recover'}>) {
    if (gate.current || current.checking) return;
    gate.current = true;
    set({ ...current, checking: true, message: undefined });
    try {
      const status = await studentApi(base).checkInStatus(auth, current.session);
      if (!mounted.current) return;
      if (status.status === 'PRESENT' && status.at) {
        set({ kind: 'present', session: current.session, at: status.at });
      } else if (status.status === 'PENDING_REVIEW' && status.qrVerified && status.at && !status.closed) {
        set({ kind: 'pending', session: current.session, at: status.at });
      } else {
        set({ kind: 'recover', session: current.session, status });
      }
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof SignInRequired) expire(err.message);
      else set({ ...current, checking: false, message: 'Could not check yet. Reconnect and try again, or ask your faculty member for help.' });
    } finally { gate.current = false; }
  }
  function scanned(data: string) {
    if (gate.current || (screen.kind !== 'camera' && screen.kind !== 'camera-retry')) return;
    const scan = parseScan(data);
    if (screen.kind === 'camera-retry') {
      if (!freshRetry(screen.retry, scan)) return;
      gate.current = true;
      void send(screen.retry.session, scan.proof, 'retry');
      return;
    }
    gate.current = true;
    if (scan?.session) { void send(scan.session, scan.proof, 'first'); return; }
    set(scan ? { kind: 'legacy', proof: scan.proof } : { kind: 'error', text: 'Use the APPROVE classroom QR shown by your faculty member.' });
    setSession(''); // Keep duplicate camera events out until this camera unmounts.
  }
  // The web camera starts its scanner loop once. Forward its callback to the
  // current state without restarting the camera or accepting an older handler.
  const scanHandler = useRef(scanned);
  useLayoutEffect(() => { scanHandler.current = scanned; });
  useEffect(() => {
    if (screen.kind !== 'waiting' && screen.kind !== 'camera' && screen.kind !== 'camera-submit'
        && !(screen.kind === 'recover' && screen.checking)) gate.current = false;
    if (screen.kind !== 'camera-retry') return;
    const timer = setTimeout(() => {
      if (!gate.current) set({ kind: 'rescan', session: screen.retry.session });
    }, qrRetryWaitMs);
    return () => clearTimeout(timer);
  }, [screen]);
  const cameraActive = screen.kind === 'camera' || screen.kind === 'camera-submit' || screen.kind === 'camera-retry';
  const titles = { ready: 'Class check-in', camera: 'Scan classroom QR', 'camera-submit': 'Checking in…',
    'camera-retry': 'Scan classroom QR', waiting: 'Checking in…', report: 'My attendance report', legacy: 'Session number',
    present: 'Present', pending: 'Pending review', recover: 'Check-in not confirmed', rescan: 'Scan a fresh code', error: 'Request unavailable' };
  return <>
    <Text accessibilityRole="header" style={s.heading}>{screen.kind === 'recover' && screen.status?.status === 'PRESENT'
      ? 'Present' : titles[screen.kind]}</Text>
    {screen.kind === 'ready' && <View style={s.scanCard}>
      <View style={s.scanSymbol}><Text accessible={false} style={s.scanGlyph}>⌗</Text></View>
      <Text style={s.scanTitle}>Classroom scanner</Text>
      <Text style={s.supporting}>Point your camera at the rotating QR your faculty member displays.</Text>
      <Text style={s.supporting}>If your connection drops, reconnect and scan the current classroom code. Offline scans do not confirm attendance.</Text>
      <Button label="Open scanner" onPress={start}/>
    </View>}
    <DeviceEnrollment base={base} auth={auth} expire={expire} visible={screen.kind === 'ready'}/>
    {screen.kind === 'ready' && <View style={s.utility}>
      <Button secondary label="My attendance report" onPress={() => set({kind: 'report'})}/>
      <NativeEvidence base={base} auth={auth} expire={expire}/>
    </View>}
    {screen.kind === 'report' && <AttendanceReport base={base} auth={auth} expire={expire}
      onBack={() => set({kind: 'ready'})}/>}
    {cameraActive && <>
      <Text accessibilityLiveRegion="polite" style={s.intro}>{screen.kind === 'camera-retry'
        ? 'That code expired or was invalid. Keep pointing at the display for the next code.'
        : 'Keep the classroom code inside the frame.'}</Text>
      <View style={s.camera}>{foreground && <CameraView style={StyleSheet.absoluteFill} facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => scanHandler.current(data)}
        onMountError={() => { if (screen.kind === 'camera')
          set({ kind: 'error', text: 'The camera could not start. Check camera access and try again.' }); }}/>}
        <View pointerEvents="none" style={s.frame}/></View>
      {screen.kind === 'camera-submit' && <ActivityIndicator accessibilityLabel="Checking in…" color={ink}/>}
      <Button secondary label="Cancel scan" disabled={screen.kind === 'camera-submit'} onPress={() => {
        if (!gate.current) set(screen.kind === 'camera-retry'
          ? { kind: 'rescan', session: screen.retry.session } : { kind: 'ready' });
      }}/>
    </>}
    {screen.kind === 'waiting' && <ActivityIndicator accessibilityLabel={titles[screen.kind]} color={ink}/>}
    {screen.kind === 'legacy' && <View style={s.card}><Text style={s.copy}>This classroom code needs a session number. Ask your faculty member for it.</Text>
      <Text style={s.label}>Session number</Text><TextInput accessibilityLabel="Session number" style={s.input} value={session}
        keyboardType="number-pad" maxLength={10} onChangeText={setSession}/>
      <Button label="Check in" disabled={!validSession(session)} onPress={() => {
        if (!gate.current) { gate.current = true; void send(session, screen.proof); }
      }}/><Button secondary label="Scan another code" onPress={start}/></View>}
    {(screen.kind === 'pending' || screen.kind === 'present') && <View style={s.card}>
      <View style={[s.receiptBadge, screen.kind === 'present' ? s.presentBadge : s.pendingBadge]}>
        <Text accessible={false} style={[s.receiptMark, screen.kind === 'present' ? s.presentMark : s.pendingMark]}>
          {screen.kind === 'present' ? '✓' : '…'}
        </Text>
      </View>
      <Text style={s.copy}>{screen.kind === 'present' ? 'Your attendance was recorded as present.' : (Platform.OS === 'web'
        ? 'Your QR was accepted. Web check-in stays pending. Ask your faculty member to review this session after class.'
        : 'Your QR was accepted. Finish the Bluetooth and registered-device checks below, or ask your faculty member to review this session after class.')}</Text>
      <View style={s.row}><Text style={s.label}>Session</Text><Text style={s.value}>#{screen.session}</Text></View>
      <View style={s.row}><Text style={s.label}>Attempt recorded</Text><Text style={s.value}>{new Date(screen.at).toLocaleString()}</Text></View>
      {screen.kind === 'pending' && <NativeEvidence base={base} auth={auth} session={screen.session} expire={expire}
        onPresent={() => set({ ...screen, kind: 'present' })}/>}
      <Button label="Done" onPress={() => set({ kind: 'ready' })}/></View>}
    {screen.kind === 'recover' && <View style={s.card}>
      <Text style={s.copy} accessibilityLiveRegion="polite">{!screen.status
        ? 'The app didn’t receive confirmation. Your check-in may already be saved. No QR, Bluetooth, or device proof is queued.'
        : screen.status.status === 'PRESENT'
          ? 'The server already records you as Present for this class.'
          : screen.status.status === 'ABSENT'
            ? 'The server records you as Absent for this class. Contact your faculty member if you need a correction.'
            : screen.status.status === 'PENDING_REVIEW'
              ? screen.status.closed
                ? 'Your attempt is saved and pending faculty review. Ask your faculty member to check it.'
                : 'Your attempt is saved, but the QR has not been verified. Scan the current classroom code to continue.'
              : screen.status.closed
                ? 'The class has closed. Ask your faculty member for help.'
                : 'No attempt is recorded yet. Reconnect and scan the current classroom code.'}</Text>
      {screen.message && <Text accessibilityRole="alert" style={s.warning}>{screen.message}</Text>}
      {!screen.status && <Button label={screen.checking ? 'Checking saved status…' : 'Check saved status'}
        disabled={screen.checking} onPress={() => { void recover(screen); }}/>}
      {!screen.status?.closed && <Button secondary label="Scan a fresh classroom QR" disabled={screen.checking} onPress={start}/>}
      <Button secondary label="Back to check-in" disabled={screen.checking} onPress={() => set({kind:'ready'})}/>
    </View>}
    {screen.kind === 'rescan' && <View style={s.card}><Text style={s.copy}>This QR is expired or invalid for session #{screen.session}. Your attempt was saved for faculty review.</Text>
      <Button label="Rescan classroom QR" onPress={start}/></View>}
    {screen.kind === 'error' && <View style={s.card}><Text accessibilityRole="alert" style={s.copy}>{screen.text}</Text>
      {permission?.canAskAgain === false && Platform.OS !== 'web' &&
        <Button label="Open settings" onPress={() => { void Linking.openSettings().catch(() => {}); }}/>}
      <Button secondary label="Back to check-in" onPress={() => set({ kind: 'ready' })}/></View>}
  </>;
}

export default function App() {
  const [auth, setAuth] = useState<Auth | null>(null), [notice, setNotice] = useState('');
  function leave(text = '') {
    if (auth) void studentApi(base).signOut(auth).catch(() => {});
    setNotice(text); setAuth(null);
  }
  return <SafeAreaProvider><SafeAreaView style={s.safe}><StatusBar barStyle="dark-content"/>
    <KeyboardAvoidingView style={s.safe} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}><View style={s.shell}>
        <View style={s.nav}><View style={s.brand}><Image source={require('./assets/approve-logo.png')} style={s.brandLogo} resizeMode="contain" accessible={false}/><Text style={s.wordmark}>APPROVE</Text></View>
          {auth && <Pressable accessibilityRole="button" hitSlop={10} onPress={() => leave()}><Text style={s.link}>Sign out</Text></Pressable>}</View>
        <Text style={s.eyebrow}>Student workspace</Text>
        {auth ? <Attendance auth={auth} expire={leave}/> : <SignIn onLogin={setAuth} notice={notice}/>}
        <DemoPrivacyNotice key={auth ? 'signed-in' : 'signed-out'}/>
      </View></ScrollView>
    </KeyboardAvoidingView></SafeAreaView></SafeAreaProvider>;
}

const webTheme = Platform.OS === 'web';
const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: webTheme ? '#F1F5FD' : '#F3F6FB' },
  page: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 20, paddingBottom: 42 },
  shell: { width: '100%', maxWidth: 480 },
  nav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10,
    paddingVertical: webTheme ? 12 : 18, borderBottomWidth: 1,
    borderColor: webTheme ? '#334872' : '#D6DFEB', marginBottom: webTheme ? 14 : 28,
    ...(webTheme ? { marginTop: 10, paddingHorizontal: 14, backgroundColor: '#111D3C',
      borderRadius: 15, boxShadow: '0 5px 15px #263e6722' } : {}) },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandLogo: { width: 40, height: 40, borderRadius: 9 },
  wordmark: { fontSize: 17, color: webTheme ? '#FFFFFF' : ink, fontWeight: '800', letterSpacing: 1.9 },
  link: { color: webTheme ? '#E7ECFF' : '#20458F', textDecorationLine: 'underline', fontSize: 15, paddingVertical: 8 },
  eyebrow: { textTransform: 'uppercase', color: '#31588E', letterSpacing: 1.5, fontSize: 11, fontWeight: '700', marginBottom: 8 },
  heading: { fontSize: webTheme ? 30 : 38, fontWeight: '700', letterSpacing: webTheme ? -1 : -1.7, color: ink, marginBottom: 11 },
  intro: { color: '#465971', fontSize: 16, lineHeight: 24, marginBottom: 18 },
  card: { padding: 19, gap: 12, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D6DFEB',
    borderRadius: 16, marginBottom: 10 },
  label: { fontSize: 15, fontWeight: '600', color: ink },
  input: { backgroundColor: '#FBFCFF', borderColor: '#AEBED2', borderRadius: 9,
    borderWidth: 1, minHeight: 48, paddingHorizontal: 12, color: ink, fontSize: 16 },
  button: { backgroundColor: brand, borderRadius: 9, borderWidth: 1, borderColor: brand, paddingHorizontal: 14,
    paddingVertical: 10, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, gap: 10 },
  secondaryButton: { backgroundColor: '#FFF', borderColor: '#BDCCE0' },
  buttonText: { color: '#FFF', fontWeight: '600', fontSize: 16, flexShrink: 1 },
  secondaryText: { color: '#244575' }, arrow: { color: accent, fontSize: 21 },
  warning: { color: '#8C281F', fontSize: 15 }, copy: { fontSize: 16, lineHeight: 24, color: '#324B68' },
  value: { color: ink, fontSize: 16, fontWeight: '600', flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    borderTopWidth: 1, borderColor: '#D6DFEB', paddingTop: 12, gap: 12 },
  scanCard: { backgroundColor: webTheme ? '#182950' : '#E4EDFE',
    borderColor: webTheme ? '#485D9A' : '#CBDDF9', borderWidth: 1,
    padding: webTheme ? 15 : 19, borderRadius: webTheme ? 20 : 16, gap: 8, marginBottom: 12,
    ...(webTheme ? { boxShadow: '0 8px 18px #223b702d' } : {}) },
  scanTitle: { color: webTheme ? '#FFFFFF' : ink, fontSize: 23, fontWeight: '700', letterSpacing: -.5 },
  supporting: { color: webTheme ? '#E7ECFF' : '#354F73', fontSize: 15, lineHeight: 22 },
  scanSymbol: { backgroundColor: '#FFF', borderColor: '#BDCCE0', borderWidth: 1, borderRadius: 12,
    width: webTheme ? 39 : 46, height: webTheme ? 39 : 46, alignItems: 'center', justifyContent: 'center' },
  scanGlyph: { fontSize: webTheme ? 28 : 32, color: brand }, utility: { gap: 9, marginTop: 4 },
  camera: { aspectRatio: 1, width: '100%', backgroundColor: '#101F36', alignItems: 'center',
    justifyContent: 'center', borderRadius: 16, overflow: 'hidden', marginBottom: 10 },
  frame: { width: '68%', height: '68%', borderRadius: 14, borderColor: '#FFF', borderWidth: 3 },
  receiptBadge: { width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  presentBadge: { backgroundColor: '#E0F4EB' }, pendingBadge: { backgroundColor: '#FFF0D1' },
  receiptMark: { fontSize: 26, fontWeight: '700' },
  presentMark: { color: '#126047' }, pendingMark: { color: '#77450E' },
});
