import test from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from '../server/db.mjs';
import { seedDatabase } from '../server/seed.mjs';
import { requestOtp, verifyOtpAndGetWorker, setWorkerPin, loginWithPin } from '../server/auth.mjs';
import { processSyncBatch } from '../server/syncHandler.mjs';
import { matchBuddyForRecruit, reassignUnresponsivePairings } from '../server/buddyEngine.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { schedulePulsesForWorker, computePulseReminders, submitPulse, getAnonymizedRespectStats } from '../server/pulseScheduler.mjs';
import { createAppServer } from '../server/app.mjs';
import { STRINGS, SUPPORTED_LOCALES } from '../client/i18n.js';

function setupTestDb() {
  const db = createDb(':memory:');
  seedDatabase(db);
  return db;
}

test('Phase 0: OTP verification, salted scrypt PIN, 5-attempt lockout, and idempotent sync', () => {
  const db = setupTestDb();

  // New worker via OTP
  const otpReq = requestOtp(db, '9988776655');
  assert.equal(otpReq.ok, true);
  const ver = verifyOtpAndGetWorker(db, '9988776655', otpReq.dev_otp, 'dev_1');
  assert.equal(ver.ok, true);
  assert.equal(ver.has_pin, false);

  const pinSet = setWorkerPin(db, ver.worker.id, '4321');
  assert.equal(pinSet.ok, true);

  // 5 failed PIN attempts trigger lockout
  for (let i = 0; i < 4; i++) {
    const bad = loginWithPin(db, '9988776655', '0000');
    assert.equal(bad.ok, false);
    assert.equal(bad.locked, false);
  }
  const fifth = loginWithPin(db, '9988776655', '0000');
  assert.equal(fifth.ok, false);
  assert.equal(fifth.locked, true);

  // Idempotent sync: 2 retries with same key create 1 acknowledgement
  const key = 'ack_retry_test_1';
  const batch = [
    {
      idempotency_key: key,
      entity_type: 'acknowledgement',
      payload: {
        worker_id: ver.worker.id,
        site_id: 'SITE_MUM_01',
        guide_version: 1,
        language: 'hi',
        audio_completed: true,
        teach_back_passed: true
      }
    }
  ];
  const r1 = processSyncBatch(db, batch);
  const r2 = processSyncBatch(db, batch);
  assert.equal(r1[0].deduplicated, false);
  assert.equal(r2[0].deduplicated, true);

  const ackCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM Acknowledgement WHERE worker_id = ?')
    .get(ver.worker.id).cnt;
  assert.equal(ackCount, 1);
});

test('Phase 2: Atomic buddy matching, language ranking, and 48h reassignment', () => {
  const db = setupTestDb();

  // Amar (bho, SITE_MUM_01) should match Ramesh Yadav (bho, SITE_MUM_01) over Suresh Patil (mr)
  const res = matchBuddyForRecruit(db, 'wrk_amar_01');
  assert.equal(res.ok, true);
  assert.equal(res.matched, true);
  assert.equal(res.buddy.id, 'wrk_buddy_ramesh');

  // Simulate 49 hours passing without first_contact_at
  const oldAssignedAt = new Date(Date.now() - 49 * 3600 * 1000).toISOString();
  db.prepare('UPDATE BuddyPairing SET assigned_at = ? WHERE pairing_id = ?').run(
    oldAssignedAt,
    res.pairing.pairing_id
  );

  const reassigned = reassignUnresponsivePairings(db);
  assert.equal(reassigned.length, 1);
  assert.equal(reassigned[0].matched, true);
  // Should exclude Ramesh and pick Suresh Patil (next eligible buddy at SITE_MUM_01)
  assert.equal(reassigned[0].new_pairing.buddy_worker_id, 'wrk_buddy_suresh');
});

test('Phase 3 & 4: Offer lock reschedules unsubmitted pulses, needs_help creates HelpRequest, k>=5 anonymity', () => {
  const db = setupTestDb();

  // Before offer lock: ONLY day_7 (Pulse 1) & day_30 (Pulse 4), no day_15!
  const prePulses = schedulePulsesForWorker(db, 'wrk_amar_01', null);
  assert.deepEqual(
    prePulses.map((p) => p.milestone),
    ['day_7', 'day_30']
  );

  // Lock offer
  db.prepare(
    `INSERT INTO Offer (offer_id, worker_id, experience_band, gross_pay, net_pay, deduction_breakdown_json, first_payday_date, locked_by, locked_at)
     VALUES ('off_1', 'wrk_amar_01', 'fresher', 16500, 14200, '[]', '2026-12-30', 'central_hr', ?)`
  ).run(new Date().toISOString());

  const postPulses = schedulePulsesForWorker(db, 'wrk_amar_01', null);
  const milestones = postPulses.map((p) => p.milestone);
  assert.ok(milestones.includes('payday_minus_3'));
  assert.ok(milestones.includes('payday_plus_3'));

  // 1 day before Pulse 2's due date (2026-12-27 -> opens_at = 2026-12-26), reminder fires
  const rem = computePulseReminders(postPulses, '2026-12-26');
  assert.ok(rem.some((r) => r.custom_title.includes('Pulse 2 is ready')));

  // Submit needs_help pulse with text + voice note -> creates HelpRequest & populates new fields
  const pRes = submitPulse(db, {
    worker_id: 'wrk_amar_01',
    author_role: 'recruit',
    milestone: 'day_7',
    status_flag: 'needs_help',
    issue_category: 'mess',
    note_text: 'Food was cold',
    audio_ref: 'data:audio/webm;base64,AAA=',
    audio_seconds: 12,
    delivered_to: 'buddy_and_hr',
    idempotency_key: 'pulse_amar_d7'
  });
  assert.equal(pRes.ok, true);
  assert.equal(pRes.pulse.note_text, 'Food was cold');
  assert.equal(pRes.pulse.audio_seconds, 12);
  assert.equal(pRes.pulse.delivered_to, 'buddy_and_hr');

  const hrCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM HelpRequest WHERE worker_id = 'wrk_amar_01' AND category = 'mess'")
    .get().cnt;
  assert.equal(hrCount, 1);

  // Anonymized respect stats: follow-up respect update + k=1 < 5 must be suppressed
  db.prepare("UPDATE PulseCheckIn SET treatment_respect_ok = 0 WHERE pulse_id = ?").run(pRes.pulse.pulse_id);
  const stats = getAnonymizedRespectStats(db, 5);
  assert.equal(stats[0].site_id, 'SITE_MUM_01');
  assert.equal(stats[0].suppressed, true);
});

test('UI/UX Simplification: 14-language key parity (English default) & HR Alerts API', async () => {
  const enKeys = Object.keys(STRINGS.en);
  assert.equal(SUPPORTED_LOCALES.length, 14);
  for (const loc of SUPPORTED_LOCALES) {
    const missing = enKeys.filter((k) => !STRINGS[loc.tag] || !STRINGS[loc.tag][k]);
    assert.deepEqual(missing, [], `Missing keys for ${loc.tag}`);
  }

  const db = setupTestDb();
  const server = createAppServer(db);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  try {
    // Bootstrap returns StatutoryConfig + pay_formula_lines (no amounts)
    const bootRes = await fetch(`http://localhost:${port}/api/bootstrap`);
    const bootData = await bootRes.json();
    assert.equal(bootData.ok, true);
    assert.equal(bootData.statutory_config.pf_wage_ceiling, 25000);
    assert.equal(bootData.statutory_config.esic_ceiling, 21000);
    assert.ok(Array.isArray(bootData.guides[0].pay_formula_lines));
    assert.ok(bootData.guides[0].pay_formula_lines.length >= 8);

    // Worker endpoint returns alerts
    const res = await fetch(`http://localhost:${port}/api/worker/wrk_amar_01`);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.worker.preferred_language, 'en');
    assert.ok(Array.isArray(data.alerts) && data.alerts.length >= 1);
    assert.equal(data.alerts[0].tile_target, 'guide');

    // HR Lock Offer sets expected_first_pay and creates expected pay alert
    const lockRes = await fetch(`http://localhost:${port}/api/hr/lock-offer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        worker_id: 'wrk_amar_01',
        experience_band: 'fresher',
        gross_pay: 16500,
        net_pay: 14200,
        expected_first_pay: 14200,
        deduction_breakdown: [],
        first_payday_date: '2026-12-30'
      })
    });
    const lockData = await lockRes.json();
    assert.equal(lockData.ok, true);
    assert.equal(lockData.offer.expected_first_pay, 14200);

    // 1 day before Pulse 2 due date (2026-12-27 -> opens_at = 2026-12-26) shows Pulse 2 reminder Alert
    const remWorkerRes = await (await fetch(`http://localhost:${port}/api/worker/wrk_amar_01?today=2026-12-26`)).json();
    assert.ok(remWorkerRes.alerts.some((a) => a.custom_title === 'Pulse 2 is ready. It takes 1 minute.'));

    // Buddy check-in is stored separately and NEVER appears on recruit's pulses array
    await fetch(`http://localhost:${port}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [
          {
            idempotency_key: 'buddy_pls_amar_1',
            entity_type: 'pulse',
            payload: { worker_id: 'wrk_amar_01', author_role: 'buddy', milestone: 'day_7', status_flag: 'ok' }
          }
        ]
      })
    });
    const afterBuddyRes = await (await fetch(`http://localhost:${port}/api/worker/wrk_amar_01`)).json();
    assert.ok(afterBuddyRes.pulses.every((p) => p.author_role === 'recruit'));

    // Offline pulse retry + pulse_respect idempotency (Req 51)
    const retryPulseItem = {
      idempotency_key: 'offline_pls_amar_1',
      entity_type: 'pulse',
      payload: {
        worker_id: 'wrk_amar_01',
        author_role: 'recruit',
        milestone: 'day_7',
        status_flag: 'ok',
        note_text: 'Shift is going well',
        audio_ref: 'data:audio/webm;base64,ZmFrZWF1ZGlv',
        audio_seconds: 12
      }
    };
    const pSync1 = await (await fetch(`http://localhost:${port}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [retryPulseItem] })
    })).json();
    const pSync2 = await (await fetch(`http://localhost:${port}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [retryPulseItem] })
    })).json();
    assert.equal(pSync1.results[0].ok, true);
    assert.equal(pSync1.results[0].deduplicated, false);
    assert.equal(pSync2.results[0].deduplicated, true);
    const respectItem = {
      idempotency_key: 'offline_respect_amar_1',
      entity_type: 'pulse_respect',
      payload: { worker_id: 'wrk_amar_01', author_role: 'recruit', milestone: 'day_7', treatment_respect_ok: 1 }
    };
    const rSync1 = await (await fetch(`http://localhost:${port}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [respectItem] })
    })).json();
    const rSync2 = await (await fetch(`http://localhost:${port}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [respectItem] })
    })).json();
    assert.equal(rSync1.results[0].ok, true);
    assert.equal(rSync1.results[0].deduplicated, false);
    assert.equal(rSync2.results[0].deduplicated, true);
    const afterRespectWorker = await (await fetch(`http://localhost:${port}/api/worker/wrk_amar_01`)).json();
    const day7Pulses = afterRespectWorker.pulses.filter((p) => p.milestone === 'day_7');
    assert.equal(day7Pulses.length, 1);
    assert.equal(day7Pulses[0].note_text, 'Shift is going well');
    assert.equal(day7Pulses[0].audio_seconds, 12);
    assert.equal(day7Pulses[0].treatment_respect_ok, 1);

    // HR Overview lists sites missing real photos (Rule B)
    const hrRes = await fetch(`http://localhost:${port}/api/hr/overview`);
    const hrData = await hrRes.json();
    assert.equal(hrData.ok, true);
    assert.ok(Array.isArray(hrData.missing_media) && hrData.missing_media.length >= 1);

    // Path A -> Path B flow: new user verifies OTP -> pre_offer -> completes intake -> returning login skips pre_offer
    const otpRes = await (await fetch(`http://localhost:${port}/api/auth/request-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9123456789' })
    })).json();
    const verRes = await (await fetch(`http://localhost:${port}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9123456789', otp: otpRes.dev_otp, device_id: 'test_dev' })
    })).json();
    assert.equal(verRes.ok, true);
    assert.equal(verRes.worker.onboarding_status, 'pre_offer'); // Path A

    const setPinRes = await (await fetch(`http://localhost:${port}/api/auth/set-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${verRes.token}` },
      body: JSON.stringify({ worker_id: verRes.worker.id, pin: '5678' })
    })).json();
    assert.equal(setPinRes.ok, true);

    const syncRes = await (await fetch(`http://localhost:${port}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [
          {
            idempotency_key: 'path_a_ack_1',
            entity_type: 'acknowledgement',
            payload: { worker_id: verRes.worker.id, site_id: 'SITE_MUM_01', guide_version: 1, language: 'en', audio_completed: true, teach_back_passed: true }
          },
          {
            idempotency_key: 'path_a_intake_1',
            entity_type: 'intake',
            payload: { worker_id: verRes.worker.id, name: 'Ravi', home_state: 'Bihar', home_district: 'Siwan', referral_type: 'solo' }
          }
        ]
      })
    })).json();
    assert.equal(syncRes.ok, true);

    // Path B: returning user logs in via PIN -> onboarding_status is no longer pre_offer
    const loginRes = await (await fetch(`http://localhost:${port}/api/auth/login-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9123456789', pin: '5678', device_id: 'test_dev' })
    })).json();
    assert.equal(loginRes.ok, true);
    assert.notEqual(loginRes.worker.onboarding_status, 'pre_offer');

    // Path A direct "New Registration" via sync with tmp_ worker_id + phone (no pre-login OTP required)
    const newRegSync = await (await fetch(`http://localhost:${port}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [
          {
            idempotency_key: 'new_reg_ack_1',
            entity_type: 'acknowledgement',
            payload: { worker_id: 'tmp_123', phone: '9888777666', site_id: 'SITE_MUM_01', guide_version: 1, language: 'en', audio_completed: true, teach_back_passed: true }
          },
          {
            idempotency_key: 'new_reg_intake_1',
            entity_type: 'intake',
            payload: { worker_id: 'tmp_123', phone: '9888777666', name: 'Sohan', home_state: 'Bihar', home_district: 'Siwan', referral_type: 'solo' }
          }
        ]
      })
    })).json();
    assert.equal(newRegSync.ok, true);
    assert.equal(newRegSync.results[1].worker.name, 'Sohan');
    assert.equal(newRegSync.results[1].worker.phone, '9888777666');
    assert.ok(newRegSync.results[1].token);

    // UI Rules 1-5 & Entry Screen static contract assertions
    const appSource = fs.readFileSync(path.join(process.cwd(), 'client', 'app.js'), 'utf8');
    const storeSource = fs.readFileSync(path.join(process.cwd(), 'client', 'offlineStore.js'), 'utf8');
    assert.ok(appSource.includes("label: 'English'"));
    assert.ok(!appSource.includes('toggleIntakeExpandBtn'));
    assert.ok(!appSource.includes("key: 'ask_hr'"));
    assert.ok(appSource.includes('enabled: false'));
    assert.ok(appSource.includes('renderSyncGlobeButton'));
    assert.ok(appSource.includes('newRegBtn') && appSource.includes('toggleLoginBtn'));
    assert.ok(!appSource.includes('genericSalutation'));
    assert.ok(appSource.includes('auth-screen-center'));
    assert.ok(!appSource.includes('submitTeachBackBtn'));
    assert.ok(appSource.includes("intakeSheetEl')?.classList.add('expanded')"));
    assert.ok(storeSource.includes('let forcedOffline = false;'));
    assert.ok(storeSource.includes('verifyOfflinePin'));
    assert.ok(storeSource.includes('DEMO_OFFLINE_ACCOUNTS'));
    assert.ok(!appSource.includes('9000000002'));
    assert.ok(appSource.includes('otpRequiresNetwork'));
    assert.ok(appSource.includes('btn-selected') && appSource.includes('btn-neutral'));
    assert.equal(STRINGS.en.appTitle, 'WorkSpace');
    assert.equal(STRINGS.en.needHelpBtn, 'Talk to Buddy');
    assert.equal(STRINGS.en.needHelpSub, 'Contact HR.');
    assert.equal(STRINGS.en.tilePulseSub, "Share how it's going");
    assert.equal(STRINGS.en.logout, 'Sign out');
    assert.equal(STRINGS.en.offlineReady, undefined);
    assert.equal(STRINGS.en.offlineSaved, undefined);
    assert.ok(!appSource.includes('menuHelpBtn'));
    assert.ok(!appSource.includes('pulseMilestone'));
    assert.ok(!appSource.includes('scheduledPulses'));
  } finally {
    server.close();
  }
});
