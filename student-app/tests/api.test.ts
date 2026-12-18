import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign as ecdsaSign, verify as ecdsaVerify} from 'node:crypto';
import { parseScan, studentApi, validSession, SignInRequired, ConnectionUnconfirmed } from '../src/api.ts';

const proof = 'qr1.' + 'a'.repeat(64);
const auth = { username: 'synthetic', access: 'synthetic-access' };
const api = studentApi('http://127.0.0.1:8765/api/v1');
test('activation posts the one-time code and chosen password without a sign-in token', async t => {
  const code = 'A'.repeat(43), password = 'synthetic-password';
  let status = 200, calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, 'http://127.0.0.1:8765/api/v1/auth/activate');
    assert.equal(new Headers(init.headers).get('Authorization'), null);
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), {code, new_password: password});
    return Response.json({message:'Account activated; sign in'}, {status});
  });
  await assert.rejects(api.activate('not-a-code', password), /activation code/);
  await assert.rejects(api.activate(code, 'short'), /12 to 128/);
  assert.equal(calls, 0);
  await api.activate(code, password);
  status = 400; await assert.rejects(api.activate(code, password), /invalid, expired, or already used/);
  status = 429; await assert.rejects(api.activate(code, password), /Too many/);
});
test('scan format supports faculty envelope and existing raw classroom QR', () => {
  assert.deepEqual(parseScan('approve:check-in:v1:12:' + proof), { session: '12', proof });
  assert.deepEqual(parseScan(proof), { session: null, proof });
  for (const data of ['https://example.invalid/', proof + '\n', 'approve:check-in:v1:0:' + proof]) assert.equal(parseScan(data), null);
  assert.equal(validSession('2147483648'), false);
});
test('device enrollment submits only the public key and awaits admin approval', async t => {
  const key = '04' + 'a'.repeat(128);
  const fingerprint = 'b'.repeat(64);
  let reply = {status:'PENDING', fingerprint};
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(url.endsWith('/student/device-enrollment'));
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer synthetic-access');
    assert.deepEqual(JSON.parse(String(init.body)), {public_key_hex:key});
    return Response.json(reply);
  });
  assert.deepEqual(await api.requestDeviceEnrollment(auth, key), reply);
  reply = {status:'BOUND', fingerprint};
  assert.deepEqual(await api.requestDeviceEnrollment(auth, key), reply);
  reply = {status:'UNEXPECTED', fingerprint};
  await assert.rejects(api.requestDeviceEnrollment(auth, key), /could not be confirmed/);
});
test('a pending receipt requires the matching session and server QR evidence', async t => {
  let reply: object = { session_id: 12, status: 'PENDING_REVIEW', attempted_at: '2026-01-01T10:00:00Z', qr_verified_at: '2026-01-01T10:00:01Z' };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'http://127.0.0.1:8765/api/v1/student/sessions/12/check-in');
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer synthetic-access');
    assert.deepEqual(JSON.parse(String(init.body)), { qr_payload: proof }); return Response.json(reply);
  });
  assert.equal((await api.checkIn(auth, '12', proof)).kind, 'pending');
  reply = { ...reply, ble_verified_at: '2026-01-01T10:00:02Z', device_verified_at: '2026-01-01T10:00:03Z' };
  assert.equal((await api.checkIn(auth, '12', proof)).kind, 'pending'); // Historical evidence alone cannot decide attendance.
  reply = { ...reply, attendance_status: 'PRESENT' };
  assert.equal((await api.checkIn(auth, '12', proof)).kind, 'present');
  reply = { ...reply, session_id: 13 };
  await assert.rejects(api.checkIn(auth, '12', proof));
  reply = { session_id: 12, status: 'PENDING_REVIEW' };
  await assert.rejects(api.checkIn(auth, '12', proof));
});
test('expired QR, closed session and expired authentication are distinct', async t => {
  let status = 422;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ detail: 'Invalid or expired session QR; attempt pending review' }, { status }));
  assert.equal((await api.checkIn(auth, '12', proof)).kind, 'rescan');
  status = 409; assert.equal((await api.checkIn(auth, '12', proof)).kind, 'unavailable');
  status = 401; await assert.rejects(api.checkIn(auth, '12', proof), SignInRequired);
});
test('student sign-in confirms role through the API and releases a nonstudent refresh session', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = new URL(url).pathname; calls.push(path);
    if (path.endsWith('/ready')) return Response.json({status:'ready'});
    return Response.json(path.endsWith('/login') ? { access_token: 'synthetic', refresh_token: 'synthetic-refresh' }
      : path.endsWith('/me') ? { roles: ['faculty'], username: 'faculty-fixture' } : {});
  });
  await assert.rejects(api.signIn('faculty-fixture', 'fixture'), /student account/i);
  assert.deepEqual(calls, ['/api/v1/auth/ready', '/api/v1/auth/login', '/api/v1/auth/me', '/api/v1/auth/logout']);
});

test('room evidence requires a 16-byte token and server confirmation for the same pending session', async t => {
  const payload = 'ab'.repeat(16);
  let received = 0;
  let receipt: {session_id: number; status: string; ble_verified_at: string; attendance_status?: string} = {session_id: 12, status: 'PENDING_REVIEW', ble_verified_at: '2026-01-01T10:00:00Z'};
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    received++;
    assert.ok(url.endsWith('/student/sessions/12/check-in'));
    assert.deepEqual(JSON.parse(String(init.body)), {ble_payload:payload});
    return Response.json(receipt);
  });
  await assert.rejects(api.addRoom(auth, '12', 'not-a-room-frame'));
  assert.equal(received, 0);
  assert.equal(await api.addRoom(auth, '12', payload), 'pending');
  receipt = {...receipt, attendance_status: 'PRESENT'};
  assert.equal(await api.addRoom(auth, '12', payload), 'present');
  receipt = {...receipt, session_id: 13};
  await assert.rejects(api.addRoom(auth, '12', payload));
});

test('device signing uses the exact server challenge and requires a device receipt', async t => {
  const challenge = 'approve:check-in:v1:12:1:' + 'b'.repeat(64);
  const {privateKey, publicKey} = generateKeyPairSync('ec', {namedCurve:'prime256v1'});
  let current = challenge;
  let signatureRequests = 0;
  let verified = true;
  let attendance: string | undefined;
  const sign = async (value: string) => {
    signatureRequests++;
    assert.equal(value, challenge);
    return ecdsaSign('sha256', Buffer.from(value, 'ascii'), privateKey).toString('hex');
  };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/device-challenge')) return Response.json({challenge:current});
    const body = JSON.parse(String(init.body));
    assert.deepEqual(Object.keys(body), ['device_proof']);
    assert.equal(body.device_proof.challenge, challenge);
    assert.ok(ecdsaVerify('sha256', Buffer.from(challenge, 'ascii'), publicKey, Buffer.from(body.device_proof.signature_hex, 'hex')));
    return Response.json({session_id:12,status:'PENDING_REVIEW',attendance_status:attendance,device_verified_at:verified ? '2026-01-01T10:00:00Z' : null});
  });
  assert.equal(await api.addDevice(auth, '12', sign), 'pending');
  attendance = 'PRESENT';
  assert.equal(await api.addDevice(auth, '12', sign), 'present');
  current = challenge.replace(':12:', ':13:');
  await assert.rejects(api.addDevice(auth, '12', sign));
  assert.equal(signatureRequests, 2);
  current = challenge; verified = false;
  await assert.rejects(api.addDevice(auth, '12', sign));
});

test('unregistered devices and expired sign-in do not trigger local signing', async t => {
  let status = 409;
  t.mock.method(globalThis, 'fetch', async () => Response.json({}, {status}));
  let signed = false;
  const sign = async () => { signed = true; return ''; };
  await assert.rejects(api.addDevice(auth, '12', sign), /registration/);
  status = 401;
  await assert.rejects(api.addDevice(auth, '12', sign), SignInRequired);
  assert.equal(signed, false);
});

test('cold sign-in waits for ready, then submits credentials only once', async t => {
  let probes = 0, posts = 0, waiting = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/auth/ready')) {
      assert.equal(init.body, undefined);
      assert.equal(new Headers(init.headers).has('Authorization'), false);
      if (++probes === 1) return new Response('<html>Starting</html>', {status: 200});
      return Response.json({status:'ready'});
    }
    if (url.endsWith('/auth/login')) {
      assert.equal(probes, 2);
      posts++;
      return Response.json({access_token:'fixture'});
    }
    return Response.json({username:'student-fixture', roles:['student']});
  });
  assert.equal((await api.signIn('student-fixture','fixture', () => waiting++)).username, 'student-fixture');
  assert.equal(posts, 1);
  assert.equal(waiting, 1);
});

test('wrong password and rate limiting never resend credentials', async t => {
  let posts = 0, code = 401;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/auth/ready')) return Response.json({status:'ready'});
    assert.ok(url.endsWith('/auth/login'));
    posts++;
    return Response.json({}, {status:code});
  });
  await assert.rejects(api.signIn('student-fixture','wrong'), /username and password/);
  assert.equal(posts, 1);
  code = 429;
  await assert.rejects(api.signIn('student-fixture','wrong'), /Too many sign-in attempts/);
  assert.equal(posts, 2);
});

test('unavailable service reaches a deadline without sending credentials', async t => {
  let clock = 100_000, calls = 0;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls++;
    assert.ok(url.endsWith('/auth/ready'));
    assert.equal(init.body, undefined);
    clock += 91_000;
    return Response.json({status:'unavailable'}, {status:503});
  });
  await assert.rejects(api.signIn('student-fixture','fixture'), /still unavailable/);
  assert.equal(calls, 1);
});

test('a lost check-in response can be reconciled with a read-only request and no proof replay', async t => {
  let writes = 0, reads = 0;
  const receipt = {session_id: 12, status: 'PENDING_REVIEW', closed: false,
    attempted_at: '2026-01-01T10:00:00Z', qr_verified: true};
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/check-in')) {
      writes++;
      assert.equal(init.method, 'POST');
      throw new TypeError('Connection lost after request');
    }
    reads++;
    assert.ok(url.endsWith('/sessions/12/check-in-status'));
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    assert.equal(new Headers(init.headers).get('Authorization'), auth.access ? 'Bearer ' + auth.access : '');
    return Response.json(receipt);
  });
  await assert.rejects(api.checkIn(auth, '12', proof), ConnectionUnconfirmed);
  assert.deepEqual(await api.checkInStatus(auth, '12'), {
    status:'PENDING_REVIEW', closed:false, at:receipt.attempted_at, qrVerified:true,
  });
  receipt.session_id = 13;
  await assert.rejects(api.checkInStatus(auth, '12'), /could not be confirmed/);
  assert.equal(writes, 1);
  assert.equal(reads, 2);
});
