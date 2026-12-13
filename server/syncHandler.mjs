import crypto from 'node:crypto';
import { matchBuddyForRecruit, logBuddyFirstContact } from './buddyEngine.mjs';
import { schedulePulsesForWorker, submitPulse, updatePulseRespect } from './pulseScheduler.mjs';
import { sanitizeWorker, signToken } from './auth.mjs';

function resolveWorkerId(db, payload, now) {
  const cleanPhone = String(payload.phone || '').trim();
  if (cleanPhone && /^\d{10}$/.test(cleanPhone)) {
    let existing = db.prepare('SELECT id FROM WorkerProfile WHERE phone = ?').get(cleanPhone);
    if (!existing) {
      const id = `wrk_${crypto.randomUUID().slice(0, 8)}`;
      db.prepare(
        `INSERT INTO WorkerProfile (id, name, phone, preferred_language, site_id, onboarding_status, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pre_offer', ?)`
      ).run(id, payload.name || '', cleanPhone, payload.preferred_language || 'en', payload.site_id || 'SITE_MUM_01', now);
      return id;
    }
    return existing.id;
  }
  return payload.worker_id;
}

/**
 * Processes a batch of offline-queued mutations idempotently.
 * Every item carries an idempotency_key so retries never create duplicate server records.
 */
export function processSyncBatch(db, items = []) {
  const results = [];
  const now = new Date().toISOString();

  for (const item of items) {
    const { idempotency_key, entity_type, payload } = item;
    if (!idempotency_key || !entity_type || !payload) {
      results.push({ idempotency_key, ok: false, error: 'Missing idempotency_key, entity_type, or payload' });
      continue;
    }

    const cached = db
      .prepare('SELECT result_json FROM SyncIdempotency WHERE idempotency_key = ?')
      .get(idempotency_key);
    if (cached) {
      results.push({ idempotency_key, deduplicated: true, ...JSON.parse(cached.result_json) });
      continue;
    }

    let outcome = { ok: false, error: 'Unknown entity_type' };

    if (entity_type === 'language_change') {
      db.prepare('UPDATE WorkerProfile SET preferred_language = ?, updated_at = ? WHERE id = ?').run(
        payload.preferred_language,
        now,
        payload.worker_id
      );
      outcome = { ok: true, entity_type };
    } else if (entity_type === 'acknowledgement') {
      const targetWorkerId = resolveWorkerId(db, payload, now);
      const existsWorker = db.prepare('SELECT id FROM WorkerProfile WHERE id = ?').get(targetWorkerId);
      if (!existsWorker) {
        results.push({ idempotency_key, ok: false, error: 'Worker not found yet' });
        continue;
      }
      const ackId = `ack_${crypto.randomUUID().slice(0, 8)}`;
      db.prepare(`
        INSERT INTO Acknowledgement (
          ack_id, worker_id, site_id, guide_version, language,
          audio_completed, teach_back_passed, recruiter_comfort_flags_json,
          idempotency_key, timestamp
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(worker_id, site_id, guide_version, language) DO UPDATE SET
          audio_completed = MAX(Acknowledgement.audio_completed, excluded.audio_completed),
          teach_back_passed = MAX(Acknowledgement.teach_back_passed, excluded.teach_back_passed),
          recruiter_comfort_flags_json = COALESCE(excluded.recruiter_comfort_flags_json, Acknowledgement.recruiter_comfort_flags_json),
          timestamp = excluded.timestamp
      `).run(
        ackId,
        targetWorkerId,
        payload.site_id,
        payload.guide_version || 1,
        payload.language,
        payload.audio_completed ? 1 : 0,
        payload.teach_back_passed ? 1 : 0,
        payload.recruiter_comfort_flags ? JSON.stringify(payload.recruiter_comfort_flags) : null,
        idempotency_key,
        payload.timestamp || now
      );
      const ack = db
        .prepare(
          'SELECT * FROM Acknowledgement WHERE worker_id = ? AND site_id = ? AND guide_version = ? AND language = ?'
        )
        .get(targetWorkerId, payload.site_id, payload.guide_version || 1, payload.language);
      outcome = { ok: true, entity_type, acknowledgement: ack };
    } else if (entity_type === 'intake') {
      const targetWorkerId = resolveWorkerId(db, payload, now);
      // Update worker profile (only worker-editable & intake fields, never overwrite HR-locked fields)
      db.prepare(`
        UPDATE WorkerProfile SET
          name = COALESCE(NULLIF(?, ''), name),
          role_type = COALESCE(?, role_type),
          experience_band = COALESCE(?, experience_band),
          preferred_language = COALESCE(?, preferred_language),
          home_state = COALESCE(?, home_state),
          home_district = COALESCE(?, home_district),
          is_first_time_migrant = COALESCE(?, is_first_time_migrant),
          referral_type = COALESCE(?, referral_type),
          needs_accommodation = COALESCE(?, needs_accommodation),
          night_shift_ok = COALESCE(?, night_shift_ok),
          onboarding_status = CASE WHEN onboarding_status = 'pre_offer' THEN 'intake_submitted' ELSE onboarding_status END,
          updated_at = ?
        WHERE id = ?
      `).run(
        payload.name || '',
        payload.role_type || null,
        payload.experience_band || null,
        payload.preferred_language || null,
        payload.home_state || null,
        payload.home_district || null,
        payload.is_first_time_migrant !== undefined ? (payload.is_first_time_migrant ? 1 : 0) : null,
        payload.referral_type || null,
        payload.needs_accommodation !== undefined ? (payload.needs_accommodation ? 1 : 0) : null,
        payload.night_shift_ok !== undefined ? (payload.night_shift_ok ? 1 : 0) : null,
        now,
        targetWorkerId
      );

      // Asynchronous buddy matching (deployment never waits)
      const matchRes = matchBuddyForRecruit(db, targetWorkerId);
      const pairingId = matchRes.pairing ? matchRes.pairing.pairing_id : null;
      const pulses = schedulePulsesForWorker(db, targetWorkerId, pairingId);
      const updatedWorker = db.prepare('SELECT * FROM WorkerProfile WHERE id = ?').get(targetWorkerId);

      outcome = {
        ok: true,
        entity_type,
        worker: sanitizeWorker(updatedWorker),
        token: updatedWorker ? signToken({ worker_id: updatedWorker.id, phone: updatedWorker.phone, user_role: updatedWorker.user_role }) : null,
        pairing: matchRes.pairing,
        matched: matchRes.matched,
        pulses_count: pulses.length
      };
    } else if (entity_type === 'pulse') {
      outcome = { entity_type, ...submitPulse(db, { ...payload, idempotency_key }) };
    } else if (entity_type === 'pulse_respect') {
      outcome = { entity_type, ...updatePulseRespect(db, payload) };
    } else if (entity_type === 'help_request') {
      const worker = db.prepare('SELECT site_id FROM WorkerProfile WHERE id = ?').get(payload.worker_id);
      const reqId = `hr_${crypto.randomUUID().slice(0, 8)}`;
      db.prepare(`
        INSERT INTO HelpRequest (
          request_id, worker_id, site_id, category, status, owner, note, created_at, idempotency_key
        ) VALUES (?, ?, ?, ?, 'open', 'central_hr', ?, ?, ?)
      `).run(
        reqId,
        payload.worker_id,
        payload.site_id || (worker ? worker.site_id : 'SITE_MUM_01'),
        payload.category || 'other',
        payload.note || '',
        now,
        idempotency_key
      );
      outcome = { ok: true, entity_type, request_id: reqId };
    } else if (entity_type === 'buddy_contact') {
      outcome = { entity_type, ...logBuddyFirstContact(db, payload.pairing_id) };
    } else if (entity_type === 'event_log') {
      const eventId = `evt_${crypto.randomUUID().slice(0, 8)}`;
      db.prepare(`
        INSERT OR IGNORE INTO EventLog (
          event_id, event_type, worker_id, site_id, role, metadata_json, idempotency_key, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        eventId,
        payload.event_type,
        payload.worker_id || null,
        payload.site_id || null,
        payload.role || null,
        JSON.stringify(payload.metadata || {}),
        idempotency_key,
        payload.created_at || now
      );
      outcome = { ok: true, entity_type, event_id: eventId };
    }

    db.prepare(
      'INSERT OR IGNORE INTO SyncIdempotency (idempotency_key, entity_type, result_json, created_at) VALUES (?, ?, ?, ?)'
    ).run(idempotency_key, entity_type, JSON.stringify(outcome), now);

    results.push({ idempotency_key, deduplicated: false, ...outcome });
  }

  return results;
}
