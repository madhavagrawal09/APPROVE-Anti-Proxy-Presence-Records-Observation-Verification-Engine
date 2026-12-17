import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StatusBar,
  StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { DeviceEnrollment, NativeEvidence } from './src/NativeEvidence';
import { Auth, type AttendanceTotals, type SemesterReport, parseScan, SignInRequired, studentApi, validSession } from './src/api';

const base = process.env.EXPO_PUBLIC_API_URL || (Platform.OS === 'android'
  ? 'http://10.0.2.2:8765/api/v1' : 'http://127.0.0.1:8765/api/v1');
const ink = '#143E35', accent = '#C7E9A3';
const message = (err: unknown) => err instanceof Error ? err.message : 'Please try again.';

function Button({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [s.button, { opacity: disabled ? .55 : pressed ? .8 : 1 }]}>
    <Text style={s.buttonText}>{label}</Text><Text accessible={false} style={s.arrow}>→</Text>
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
      <Button label="Back to sign-in" disabled={busy} onPress={() => done(false)}/>
    </View>
  </>;
}

function SignIn({ onLogin, notice }: { onLogin: (auth: Auth) => void; notice: string }) {
  const [username, setUsername] = useState(''), [password, setPassword] = useState('');
  const [error, setError] = useState(notice), [busy, setBusy] = useState(false);
  const [activating, setActivating] = useState(false), [activated, setActivated] = useState(false);
  const lock = useRef(false);
  async function submit() {
    if (lock.current || !username.trim() || !password) return;
    lock.current = true; setBusy(true); setError(''); setActivated(false);
    try { onLogin(await studentApi(base).signIn(username.trim(), password)); }
    catch (err) { setError(message(err)); } finally { lock.current = false; setBusy(false); }
  }
  if (activating) return <Activate done={success => { setActivating(false); setActivated(success); }}/>;
  return <>
    <Text accessibilityRole="header" style={s.heading}>Student sign-in</Text>
    <Text style={s.intro}>Use your institution account to check in to class.</Text>
    {activated && <Text accessibilityLiveRegion="polite" style={s.copy}>Account activated. Sign in with your student username and new password.</Text>}
    <View style={s.card}>
      <Text style={s.label}>Username</Text>
      <TextInput accessibilityLabel="Username" style={s.input} value={username} autoCapitalize="none"
        autoCorrect={false} autoComplete="username" placeholder="Your username" placeholderTextColor="#62756D" onChangeText={setUsername}/>
      <Text style={s.label}>Password</Text>
      <TextInput accessibilityLabel="Password" style={s.input} value={password} secureTextEntry autoComplete="current-password"
        autoCapitalize="none" placeholder="Your password" placeholderTextColor="#62756D" onChangeText={setPassword} onSubmitEditing={submit}/>
      {!!error && <Text accessibilityRole="alert" style={s.warning}>{error}</Text>}
      <Button label={busy ? 'Signing in…' : 'Sign in'} disabled={busy || !username.trim() || !password} onPress={submit}/>
    </View>
    <Button label="Activate account" disabled={busy} onPress={() => {
      setPassword(''); setError(''); setActivated(false); setActivating(true);
    }}/>
  </>;
}

type Screen =
  | { kind: 'ready' | 'camera' | 'waiting' | 'loadingReport' }
  | { kind: 'report'; reports: SemesterReport[]; selected: number }
  | { kind: 'legacy'; proof: string }
  | { kind: 'pending' | 'present'; session: string; at: string }
  | { kind: 'rescan'; session: string }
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
  async function send(id: string, proof: string) {
    set({ kind: 'waiting' });
    try {
      const result = await studentApi(base).checkIn(auth, id, proof);
      if (!mounted.current) return;
      if (result.kind === 'pending' || result.kind === 'present') set({ ...result, session: id });
      else if (result.kind === 'rescan') set({ kind: 'rescan', session: id });
      else set({ kind: 'error', text: result.message });
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof SignInRequired) expire(err.message);
      else set({ kind: 'error', text: message(err) });
    } finally { gate.current = false; }
  }
  async function report() {
    if (gate.current) return;
    gate.current = true;
    set({kind: 'loadingReport'});
    try {
      const reports = await studentApi(base).attendanceReport(auth);
      if (mounted.current) set({kind: 'report', reports, selected: 0});
    } catch (err) {
      if (!mounted.current) return;
      if (err instanceof SignInRequired) expire(err.message);
      else set({kind: 'error', text: message(err)});
    } finally { gate.current = false; }
  }
  function scanned(data: string) {
    if (gate.current || screen.kind !== 'camera') return;
    gate.current = true;
    const scan = parseScan(data);
    if (scan?.session) { void send(scan.session, scan.proof); return; }
    set(scan ? { kind: 'legacy', proof: scan.proof } : { kind: 'error', text: 'Use the APPROVE classroom QR shown by your faculty member.' });
    setSession(''); // Keep duplicate camera events out until this camera unmounts.
  }
  useEffect(() => { if (screen.kind !== 'waiting' && screen.kind !== 'camera') gate.current = false; }, [screen]);
  const titles = { ready: 'Class check-in', camera: 'Scan classroom QR', waiting: 'Checking in…', loadingReport: 'Loading report…', report: 'My attendance report', legacy: 'Session number',
    present: 'Present', pending: 'Pending review', rescan: 'Scan a fresh code', error: 'Request unavailable' };
  const selected = screen.kind === 'report' ? screen.reports[screen.selected] : undefined;
  function figures(row: AttendanceTotals) {
    return <><Text style={s.value}>{row.percentage === null ? 'No decided sessions' : row.percentage + '% attendance'}</Text>
      <Text style={s.copy}>{row.present} present · {row.absent} absent · {row.pending} pending</Text></>;
  }
  return <>
    <Text accessibilityRole="header" style={s.heading}>{titles[screen.kind]}</Text>
    <DeviceEnrollment base={base} auth={auth} expire={expire} visible={screen.kind === 'ready'}/>
    {screen.kind === 'ready' && <>
      <Text style={s.intro}>Scan the rotating QR displayed by your faculty member.</Text>
      <View style={s.scanCard}><View style={s.scanSymbol}><Text style={s.scanGlyph}>⌗</Text></View>
        <Text style={s.scanTitle}>Classroom scanner</Text><Button label="Open scanner" onPress={start}/></View>
      <NativeEvidence base={base} auth={auth} expire={expire}/>
      <Button label="My attendance report" onPress={report}/>
    </>}
    {screen.kind === 'report' && <View style={s.card}>
      {screen.reports.length > 1 && screen.reports.map((term, i) =>
        <Button key={term.semester_id} label={term.academic_year + ' · Semester ' + term.semester}
          disabled={i === screen.selected} onPress={() => set({...screen, selected: i})}/>)}
      {selected ? <>
        <Text style={s.scanTitle}>{selected.academic_year} · Semester {selected.semester}</Text>
        {figures(selected)}
        <Text style={s.copy}>Percentages use present and absent decisions from closed sessions. Pending records are shown separately.</Text>
        {selected.subjects.map(subject => <View key={subject.subject_id} style={s.subject}>
          <Text style={s.label}>{subject.code} · {subject.subject}</Text>{figures(subject)}
        </View>)}
      </> : <Text style={s.copy}>You have no closed sessions on your attendance record yet.</Text>}
      <Button label="Back to check-in" onPress={() => set({kind: 'ready'})}/>
    </View>}
    {screen.kind === 'camera' && <>
      <Text style={s.intro}>Keep the classroom code inside the frame.</Text>
      <View style={s.camera}>{foreground && <CameraView style={StyleSheet.absoluteFill} facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={({ data }) => scanned(data)}
        onMountError={() => set({ kind: 'error', text: 'The camera could not start. Check camera access and try again.' })}/>}
        <View pointerEvents="none" style={s.frame}/></View>
      <Button label="Cancel scan" onPress={() => set({ kind: 'ready' })}/>
    </>}
    {(screen.kind === 'waiting' || screen.kind === 'loadingReport') && <ActivityIndicator accessibilityLabel={titles[screen.kind]} color={ink}/>}
    {screen.kind === 'legacy' && <View style={s.card}><Text style={s.copy}>This classroom code needs a session number. Ask your faculty member for it.</Text>
      <Text style={s.label}>Session number</Text><TextInput accessibilityLabel="Session number" style={s.input} value={session}
        keyboardType="number-pad" maxLength={10} onChangeText={setSession}/>
      <Button label="Check in" disabled={!validSession(session)} onPress={() => {
        if (!gate.current) { gate.current = true; void send(session, screen.proof); }
      }}/><Button label="Scan another code" onPress={start}/></View>}
    {(screen.kind === 'pending' || screen.kind === 'present') && <View style={s.card}><Text style={s.receiptMark}>✓</Text>
      <Text style={s.copy}>{screen.kind === 'present' ? 'Your attendance was recorded as present.' : 'Your QR was accepted. Your check-in is awaiting faculty review.'}</Text>
      <View style={s.row}><Text style={s.label}>Session</Text><Text style={s.value}>#{screen.session}</Text></View>
      <View style={s.row}><Text style={s.label}>Attempt recorded</Text><Text style={s.value}>{new Date(screen.at).toLocaleString()}</Text></View>
      {screen.kind === 'pending' && <NativeEvidence base={base} auth={auth} session={screen.session} expire={expire}
        onPresent={() => set({ ...screen, kind: 'present' })}/>}
      <Button label="Done" onPress={() => set({ kind: 'ready' })}/></View>}
    {screen.kind === 'rescan' && <View style={s.card}><Text style={s.copy}>This QR is expired or invalid for session #{screen.session}. Your attempt was saved for faculty review.</Text>
      <Button label="Rescan classroom QR" onPress={start}/></View>}
    {screen.kind === 'error' && <View style={s.card}><Text accessibilityRole="alert" style={s.copy}>{screen.text}</Text>
      {permission?.canAskAgain === false && Platform.OS !== 'web' &&
        <Button label="Open settings" onPress={() => { void Linking.openSettings().catch(() => {}); }}/>}
      <Button label="Back to check-in" onPress={() => set({ kind: 'ready' })}/></View>}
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
        <View style={s.nav}><View style={s.brand}><View style={s.brandMark}><Text style={s.tick}>✓</Text></View><Text style={s.wordmark}>APPROVE</Text></View>
          {auth && <Pressable accessibilityRole="button" hitSlop={10} onPress={() => leave()}><Text style={s.link}>Sign out</Text></Pressable>}</View>
        {auth ? <Attendance auth={auth} expire={leave}/> : <SignIn onLogin={setAuth} notice={notice}/>}
      </View></ScrollView>
    </KeyboardAvoidingView></SafeAreaView></SafeAreaProvider>;
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F4F6F1' }, page: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 22, paddingBottom: 44 },
  shell: { width: '100%', maxWidth: 480 }, nav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 24, borderBottomWidth: 1, borderColor: '#CDD8CE', marginBottom: 42 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 }, brandMark: { backgroundColor: ink, width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  tick: { color: accent, fontSize: 24, fontWeight: '700' }, wordmark: { fontSize: 18, color: ink, fontWeight: '800', letterSpacing: 2 },
  link: { color: ink, textDecorationLine: 'underline', fontSize: 15 }, heading: { fontSize: 38, fontWeight: '700', letterSpacing: -1.6, color: ink, marginBottom: 12 },
  intro: { color: '#485E54', fontSize: 17, lineHeight: 25, marginBottom: 26 }, card: { padding: 22, gap: 14, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D0DACF', borderRadius: 18 },
  label: { fontSize: 15, fontWeight: '600', color: ink }, input: { backgroundColor: '#F8FAF7', borderColor: '#A6B7A9', borderRadius: 8, borderWidth: 1, minHeight: 48, paddingHorizontal: 12, color: ink, fontSize: 16 },
  button: { backgroundColor: ink, borderRadius: 9, paddingHorizontal: 18, minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 },
  buttonText: { color: '#FFF', fontWeight: '600', fontSize: 16 }, arrow: { color: accent, fontSize: 21 },
  warning: { color: '#8E371B', fontSize: 15 }, copy: { fontSize: 17, lineHeight: 25, color: ink }, value: { color: ink, fontSize: 15, flexShrink: 1, textAlign: 'right' },
  subject: { borderTopWidth: 1, borderColor: "#D0DACF", paddingTop: 12, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderColor: '#D0DACF', paddingTop: 12, gap: 12 },
  scanCard: { backgroundColor: '#DAE8D4', padding: 24, borderRadius: 18, gap: 14 }, scanTitle: { color: ink, fontSize: 22, fontWeight: '600' },
  scanSymbol: { borderWidth: 2, borderColor: ink, borderRadius: 12, width: 54, height: 54, alignItems: 'center', justifyContent: 'center' },
  scanGlyph: { fontSize: 34, color: ink }, camera: { aspectRatio: 1, width: '100%', backgroundColor: '#162B24', alignItems: 'center', justifyContent: 'center', borderRadius: 18, overflow: 'hidden', marginBottom: 10 },
  frame: { width: '68%', height: '68%', borderRadius: 14, borderColor: accent, borderWidth: 3 }, receiptMark: { color: ink, fontSize: 28, fontWeight: '700' },
});
