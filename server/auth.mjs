import crypto from 'node:crypto';

const TOKEN_SECRET = process.env.WORKPLACE_TOKEN_SECRET || 'workplace-dev-secret-change-in-prod';
const MAX_PIN_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPinHash(pin, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, expectedHex] = storedHash.split(':');
  const actualBuf = crypto.scryptSync(String(pin), salt, 32);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function signToken(payload) {
  const data = Buffer.from(JSON.stringify({ ...payload, iat: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

export function requestOtp(db, phone) {
  const cleanPhone = String(phone).trim();
  if (!/^\d{10}$/.test(cleanPhone)) {
    return { ok: false, error: 'Phone number must be 10 digits' };
  }
  const otp = '1234'; // Deterministic dev OTP; in prod integrate SMS provider
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  db.prepare(
    'INSERT INTO OtpChallenge (phone, otp_code, expires_at) VALUES (?, ?, ?) ON CONFLICT(phone) DO UPDATE SET otp_code = excluded.otp_code, expires_at = excluded.expires_at'
  ).run(cleanPhone, otp, expiresAt);

  return { ok: true, phone: cleanPhone, dev_otp: otp, expires_at: expiresAt };
}

export function verifyOtpAndGetWorker(db, phone, otpCode, deviceId = null) {
  const cleanPhone = String(phone).trim();
  const challenge = db.prepare('SELECT * FROM OtpChallenge WHERE phone = ?').get(cleanPhone);
  if (!challenge) {
    return { ok: false, error: 'OTP not requested' };
  }
  if (new Date(challenge.expires_at).getTime() < Date.now()) {
    return { ok: false, error: 'OTP expired' };
  }
  if (String(otpCode).trim() !== challenge.otp_code) {
    return { ok: false, error: 'Invalid OTP' };
  }

  db.prepare('DELETE FROM OtpChallenge WHERE phone = ?').run(cleanPhone);

  const now = new Date().toISOString();
  let worker = db.prepare('SELECT * FROM WorkerProfile WHERE phone = ?').get(cleanPhone);
  if (!worker) {
    const id = `wrk_${crypto.randomUUID().slice(0, 8)}`;
    db.prepare(
      `INSERT INTO WorkerProfile (id, name, phone, preferred_language, site_id, onboarding_status, last_device_id, updated_at)
       VALUES (?, '', ?, 'en', 'SITE_MUM_01', 'pre_offer', ?, ?)`
    ).run(id, cleanPhone, deviceId, now);
    worker = db.prepare('SELECT * FROM WorkerProfile WHERE id = ?').get(id);
  } else if (deviceId) {
    db.prepare('UPDATE WorkerProfile SET last_device_id = ?, updated_at = ? WHERE id = ?').run(
      deviceId,
      now,
      worker.id
    );
    worker.last_device_id = deviceId;
  }

  const token = signToken({ worker_id: worker.id, phone: worker.phone, user_role: worker.user_role });
  return { ok: true, worker: sanitizeWorker(worker), has_pin: Boolean(worker.pin_hash), token };
}

export function setWorkerPin(db, workerId, pin) {
  if (!/^\d{4}$/.test(String(pin))) {
    return { ok: false, error: 'PIN must be 4 digits' };
  }
  const hash = hashPin(pin);
  const now = new Date().toISOString();
  db.prepare(
    'UPDATE WorkerProfile SET pin_hash = ?, pin_failed_attempts = 0, pin_locked_until = NULL, updated_at = ? WHERE id = ?'
  ).run(hash, now, workerId);
  return { ok: true };
}

export function loginWithPin(db, phone, pin, deviceId = null) {
  const cleanPhone = String(phone).trim();
  const worker = db.prepare('SELECT * FROM WorkerProfile WHERE phone = ?').get(cleanPhone);
  if (!worker) {
    return { ok: false, error: 'Worker not found' };
  }
  if (!worker.pin_hash) {
    return { ok: false, error: 'PIN not set. Please verify via OTP first.' };
  }
  if (worker.pin_locked_until && new Date(worker.pin_locked_until).getTime() > Date.now()) {
    return {
      ok: false,
      locked: true,
      locked_until: worker.pin_locked_until,
      error: 'Too many failed PIN attempts. Try again later or use OTP.'
    };
  }

  if (!verifyPinHash(pin, worker.pin_hash)) {
    const attempts = (worker.pin_failed_attempts || 0) + 1;
    const lockedUntil =
      attempts >= MAX_PIN_ATTEMPTS
        ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000).toISOString()
        : null;
    db.prepare('UPDATE WorkerProfile SET pin_failed_attempts = ?, pin_locked_until = ? WHERE id = ?').run(
      attempts,
      lockedUntil,
      worker.id
    );
    return {
      ok: false,
      locked: Boolean(lockedUntil),
      attempts_remaining: Math.max(0, MAX_PIN_ATTEMPTS - attempts),
      error: lockedUntil ? 'PIN locked for 15 minutes due to failed attempts.' : 'Incorrect PIN'
    };
  }

  const now = new Date().toISOString();
  db.prepare(
    'UPDATE WorkerProfile SET pin_failed_attempts = 0, pin_locked_until = NULL, last_device_id = COALESCE(?, last_device_id), updated_at = ? WHERE id = ?'
  ).run(deviceId, now, worker.id);

  const token = signToken({ worker_id: worker.id, phone: worker.phone, user_role: worker.user_role });
  const fresh = db.prepare('SELECT * FROM WorkerProfile WHERE id = ?').get(worker.id);
  return { ok: true, worker: sanitizeWorker(fresh), token };
}

export function sanitizeWorker(worker) {
  if (!worker) return null;
  const { pin_hash, ...safe } = worker;
  return { ...safe, has_pin: Boolean(pin_hash) };
}
