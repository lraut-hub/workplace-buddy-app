import crypto from 'node:crypto';
import { getConfig } from './db.mjs';

export const PULSE_DISPLAY_NAMES = {
  day_7: 'Pulse 1',
  payday_minus_3: 'Pulse 2',
  payday_plus_3: 'Pulse 3',
  day_30: 'Pulse 4'
};

export function addDays(baseDateStr, offsetDays) {
  const d = new Date(`${String(baseDateStr).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Generates or reschedules unsubmitted PulseCheckIns for a worker & their buddy.
 * - Pulse 1 (day_7): start_date + 7
 * - Pulse 2 (payday_minus_3): first_payday_date - 3 (only if Offer exists)
 * - Pulse 3 (payday_plus_3): first_payday_date + 3 (only if Offer exists)
 * - Pulse 4 (day_30): start_date + 30
 * - opens_at = due_date - 1 day
 * - Never creates day_15; never deletes or alters already-submitted pulses.
 */
export function schedulePulsesForWorker(db, workerId, pairingId = null) {
  const worker = db.prepare('SELECT * FROM WorkerProfile WHERE id = ?').get(workerId);
  if (!worker) return [];

  const offer = db.prepare('SELECT * FROM Offer WHERE worker_id = ?').get(workerId);
  const offsets = getConfig(db, 'pulse_offsets', {
    day_7: 7,
    payday_minus_3: -3,
    payday_plus_3: 3,
    day_30: 30
  });

  const joinBase = worker.tenure_start_date || new Date().toISOString().slice(0, 10);

  const milestones = [
    { milestone: 'day_7', due_date: addDays(joinBase, offsets.day_7 ?? 7) }
  ];

  if (offer && offer.first_payday_date) {
    milestones.push({
      milestone: 'payday_minus_3',
      due_date: addDays(offer.first_payday_date, offsets.payday_minus_3 ?? -3)
    });
    milestones.push({
      milestone: 'payday_plus_3',
      due_date: addDays(offer.first_payday_date, offsets.payday_plus_3 ?? 3)
    });
  }

  milestones.push({
    milestone: 'day_30',
    due_date: addDays(joinBase, offsets.day_30 ?? 30)
  });

  const upsertPulse = db.prepare(`
    INSERT INTO PulseCheckIn (
      pulse_id, pairing_id, worker_id, author_role, milestone, opens_at, due_date, sync_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'synced')
    ON CONFLICT(worker_id, author_role, milestone) DO UPDATE SET
      opens_at = CASE WHEN PulseCheckIn.submitted_at IS NULL THEN excluded.opens_at ELSE PulseCheckIn.opens_at END,
      due_date = CASE WHEN PulseCheckIn.submitted_at IS NULL THEN excluded.due_date ELSE PulseCheckIn.due_date END,
      pairing_id = COALESCE(excluded.pairing_id, PulseCheckIn.pairing_id)
  `);

  const roles = pairingId ? ['recruit', 'buddy'] : ['recruit'];
  for (const m of milestones) {
    const opensAt = addDays(m.due_date, -1);
    for (const role of roles) {
      upsertPulse.run(
        `pls_${crypto.randomUUID().slice(0, 8)}`,
        pairingId,
        workerId,
        role,
        m.milestone,
        opensAt,
        m.due_date
      );
    }
  }

  return db
    .prepare('SELECT * FROM PulseCheckIn WHERE worker_id = ? ORDER BY due_date ASC')
    .all(workerId);
}

/**
 * Computes plain-text reminders for unanswered pulses:
 * 1 day before due date (opens_at), on due date, and 2 days after due date, then stops.
 */
export function computePulseReminders(pulses, todayStr) {
  const alerts = [];
  for (const p of pulses) {
    if (p.submitted_at) continue;
    const opensAt = p.opens_at || addDays(p.due_date, -1);
    const remindPlus2 = addDays(p.due_date, 2);
    if (todayStr === opensAt || todayStr === p.due_date || todayStr === remindPlus2) {
      const label = PULSE_DISPLAY_NAMES[p.milestone] || 'Pulse';
      alerts.push({
        id: `alt_pulse_${p.pulse_id}_${todayStr}`,
        kind: 'pulse_reminder',
        pulse_id: p.pulse_id,
        milestone: p.milestone,
        custom_title: `${label} is ready. It takes 1 minute.`,
        custom_body: 'Fill the feedback form.',
        updated_at: todayStr
      });
    }
  }
  return alerts;
}

/**
 * Submits a pulse check-in idempotently. If status_flag === 'needs_help', creates a HelpRequest for Central HR.
 */
export function submitPulse(db, payload) {
  const {
    worker_id,
    pairing_id = null,
    author_role = 'recruit',
    milestone,
    status_flag,
    issue_category = null,
    treatment_respect_ok = null,
    payslip_matched = null,
    note_text = null,
    audio_ref = null,
    audio_seconds = null,
    delivered_to = null,
    idempotency_key
  } = payload;

  if (idempotency_key) {
    const existingByKey = db
      .prepare('SELECT * FROM PulseCheckIn WHERE idempotency_key = ?')
      .get(idempotency_key);
    if (existingByKey) {
      return { ok: true, pulse: existingByKey, deduplicated: true };
    }
  }

  const now = new Date().toISOString();
  const dueDate = now.slice(0, 10);
  const opensAt = addDays(dueDate, -1);

  const pairing = pairing_id
    ? db.prepare('SELECT buddy_worker_id FROM BuddyPairing WHERE pairing_id = ?').get(pairing_id)
    : db
        .prepare("SELECT buddy_worker_id FROM BuddyPairing WHERE recruit_worker_id = ? AND status IN ('assigned', 'active') ORDER BY created_at DESC LIMIT 1")
        .get(worker_id);

  const resolvedDeliveredTo =
    delivered_to ||
    (status_flag === 'needs_help' && pairing && pairing.buddy_worker_id ? 'buddy_and_hr' : 'hr_only');

  const cleanNote = note_text ? String(note_text).slice(0, 300) : null;

  db.prepare(`
    INSERT INTO PulseCheckIn (
      pulse_id, pairing_id, worker_id, author_role, milestone, opens_at, due_date,
      status_flag, issue_category, treatment_respect_ok, payslip_matched,
      note_text, audio_ref, audio_seconds, delivered_to,
      idempotency_key, sync_status, submitted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', ?)
    ON CONFLICT(worker_id, author_role, milestone) DO UPDATE SET
      status_flag = excluded.status_flag,
      issue_category = excluded.issue_category,
      treatment_respect_ok = COALESCE(excluded.treatment_respect_ok, PulseCheckIn.treatment_respect_ok),
      payslip_matched = excluded.payslip_matched,
      note_text = excluded.note_text,
      audio_ref = excluded.audio_ref,
      audio_seconds = excluded.audio_seconds,
      delivered_to = excluded.delivered_to,
      idempotency_key = COALESCE(PulseCheckIn.idempotency_key, excluded.idempotency_key),
      sync_status = 'synced',
      submitted_at = excluded.submitted_at
  `).run(
    `pls_${crypto.randomUUID().slice(0, 8)}`,
    pairing_id,
    worker_id,
    author_role,
    milestone,
    opensAt,
    dueDate,
    status_flag,
    issue_category,
    treatment_respect_ok === null ? null : treatment_respect_ok ? 1 : 0,
    payslip_matched === null ? null : payslip_matched ? 1 : 0,
    cleanNote,
    audio_ref,
    audio_seconds !== null && audio_seconds !== undefined ? Number(audio_seconds) : null,
    resolvedDeliveredTo,
    idempotency_key || null,
    now
  );

  const pulse = db
    .prepare('SELECT * FROM PulseCheckIn WHERE worker_id = ? AND author_role = ? AND milestone = ?')
    .get(worker_id, author_role, milestone);

  if (status_flag === 'needs_help') {
    const worker = db.prepare('SELECT site_id FROM WorkerProfile WHERE id = ?').get(worker_id);
    const hrKey = idempotency_key ? `${idempotency_key}:hr` : null;
    const hrNote =
      cleanNote ||
      (audio_ref ? `Voice note (${audio_seconds || 0}s)` : `${PULSE_DISPLAY_NAMES[milestone] || milestone} (${author_role})`);
    db.prepare(`
      INSERT OR IGNORE INTO HelpRequest (
        request_id, worker_id, site_id, pulse_id, category, status, owner, note, created_at, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, 'open', 'central_hr', ?, ?, ?)
    `).run(
      `hr_${crypto.randomUUID().slice(0, 8)}`,
      worker_id,
      worker ? worker.site_id : 'SITE_MUM_01',
      pulse.pulse_id,
      issue_category || 'other',
      hrNote,
      now,
      hrKey
    );
  }

  return { ok: true, pulse };
}

export function updatePulseRespect(db, payload) {
  const { worker_id, author_role = 'recruit', milestone, treatment_respect_ok } = payload;
  db.prepare(
    'UPDATE PulseCheckIn SET treatment_respect_ok = ? WHERE worker_id = ? AND author_role = ? AND milestone = ?'
  ).run(treatment_respect_ok ? 1 : 0, worker_id, author_role, milestone);
  return { ok: true };
}

/**
 * Anonymized site-level aggregation for "treatment and respect".
 * Enforces k >= 5 minimum cohort threshold so HR cannot infer individual workers on small sites.
 */
export function getAnonymizedRespectStats(db, minCohort = 5) {
  const rows = db
    .prepare(
      `SELECT w.site_id,
              COUNT(*) AS total_responses,
              SUM(CASE WHEN p.treatment_respect_ok = 1 THEN 1 ELSE 0 END) AS ok_count
       FROM PulseCheckIn p
       JOIN WorkerProfile w ON w.id = p.worker_id
       WHERE p.treatment_respect_ok IS NOT NULL
       GROUP BY w.site_id`
    )
    .all();

  return rows.map((r) => {
    if (r.total_responses < minCohort) {
      return {
        site_id: r.site_id,
        suppressed: true,
        reason: `Minimum ${minCohort} responses required for anonymity`,
        total_responses: r.total_responses
      };
    }
    return {
      site_id: r.site_id,
      suppressed: false,
      total_responses: r.total_responses,
      respect_ok_pct: Math.round((r.ok_count / r.total_responses) * 100)
    };
  });
}
