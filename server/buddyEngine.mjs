import crypto from 'node:crypto';
import { getConfig } from './db.mjs';

function daysBetween(dateStr, nowMs = Date.now()) {
  if (!dateStr) return 0;
  const ms = new Date(dateStr).getTime();
  return Math.floor((nowMs - ms) / 86400000);
}

/**
 * Finds and atomically assigns the best eligible buddy for a recruit.
 * Uses SQLite transaction to avoid race-condition over-allocation beyond buddy_capacity_cap.
 */
export function matchBuddyForRecruit(db, recruitWorkerId, options = {}) {
  const { excludeBuddyIds = [], reassignedFromPairingId = null, reassignmentCount = 0 } = options;

  const cap = getConfig(db, 'buddy_capacity_cap', 2);
  const minTenureDays = getConfig(db, 'buddy_min_tenure_days', 90);
  const weights = getConfig(db, 'match_weights', {
    same_site: 100,
    same_shift_or_block: 30,
    same_language: 40,
    same_home_state: 20,
    same_home_district: 15,
    low_load_bonus: 10
  });

  db.exec('BEGIN IMMEDIATE;');
  try {
    const recruit = db.prepare('SELECT * FROM WorkerProfile WHERE id = ?').get(recruitWorkerId);
    if (!recruit) {
      db.exec('ROLLBACK;');
      return { ok: false, error: 'Recruit not found' };
    }

    // Avoid duplicate active/assigned/pending_match pairing
    const existing = db
      .prepare(
        `SELECT * FROM BuddyPairing
         WHERE recruit_worker_id = ? AND status IN ('pending_match', 'assigned', 'active')`
      )
      .get(recruitWorkerId);
    if (existing && !reassignedFromPairingId) {
      db.exec('COMMIT;');
      return { ok: true, pairing: existing, already_exists: true };
    }

    // Eligible buddies: same site, tenure >= minTenureDays, not flagged needs_help, under cap
    const candidates = db
      .prepare(
        `SELECT w.*,
          (SELECT COUNT(*) FROM BuddyPairing bp
           WHERE bp.buddy_worker_id = w.id AND bp.status IN ('assigned', 'active')) AS active_load
         FROM WorkerProfile w
         WHERE w.site_id = ?
           AND w.id != ?
           AND w.is_buddy_eligible = 1
           AND NOT EXISTS (
             SELECT 1 FROM HelpRequest hr
             WHERE hr.worker_id = w.id AND hr.status IN ('open', 'in_progress')
           )`
      )
      .all(recruit.site_id, recruit.id);

    const eligible = candidates.filter((b) => {
      if (excludeBuddyIds.includes(b.id)) return false;
      if (b.active_load >= cap) return false;
      if (daysBetween(b.tenure_start_date) < minTenureDays) return false;
      return true;
    });

    const now = new Date().toISOString();
    const pairingId = `pair_${crypto.randomUUID().slice(0, 8)}`;

    if (eligible.length === 0) {
      db.prepare(
        `INSERT INTO BuddyPairing (
          pairing_id, recruit_worker_id, buddy_worker_id, site_id, language,
          status, reassigned_from_pairing_id, reassignment_count, created_at
        ) VALUES (?, ?, NULL, ?, ?, 'pending_match', ?, ?, ?)`
      ).run(
        pairingId,
        recruit.id,
        recruit.site_id,
        recruit.preferred_language,
        reassignedFromPairingId,
        reassignmentCount,
        now
      );

      // Surface unmatched recruit on HR help list
      db.prepare(
        `INSERT INTO HelpRequest (
          request_id, worker_id, site_id, category, status, owner, note, created_at
        ) VALUES (?, ?, ?, 'unmatched_recruit', 'open', 'central_hr', ?, ?)`
      ).run(
        `hr_${crypto.randomUUID().slice(0, 8)}`,
        recruit.id,
        recruit.site_id,
        `No eligible buddy available at ${recruit.site_id} for language ${recruit.preferred_language}`,
        now
      );

      const pairing = db.prepare('SELECT * FROM BuddyPairing WHERE pairing_id = ?').get(pairingId);
      db.exec('COMMIT;');
      return { ok: true, pairing, matched: false };
    }

    // Rank eligible buddies
    eligible.sort((a, b) => {
      const score = (buddy) => {
        let s = weights.same_site || 100;
        if (
          buddy.shift_block === recruit.shift_block ||
          buddy.accommodation_block === recruit.accommodation_block
        ) {
          s += weights.same_shift_or_block || 30;
        }
        if (buddy.preferred_language === recruit.preferred_language) {
          s += weights.same_language || 40;
        }
        if (recruit.home_state && buddy.home_state === recruit.home_state) {
          s += weights.same_home_state || 20;
        }
        if (recruit.home_district && buddy.home_district === recruit.home_district) {
          s += weights.same_home_district || 15;
        }
        s += (cap - buddy.active_load) * (weights.low_load_bonus || 10);
        // Prioritize solo hires implicitly by matching them first in queue; tie-break by load
        return s;
      };
      return score(b) - score(a);
    });

    const chosen = eligible[0];

    db.prepare(
      `INSERT INTO BuddyPairing (
        pairing_id, recruit_worker_id, buddy_worker_id, site_id, language,
        status, assigned_at, reassigned_from_pairing_id, reassignment_count, created_at
      ) VALUES (?, ?, ?, ?, ?, 'assigned', ?, ?, ?, ?)`
    ).run(
      pairingId,
      recruit.id,
      chosen.id,
      recruit.site_id,
      recruit.preferred_language,
      now,
      reassignedFromPairingId,
      reassignmentCount,
      now
    );

    const pairing = db.prepare('SELECT * FROM BuddyPairing WHERE pairing_id = ?').get(pairingId);
    db.exec('COMMIT;');
    return {
      ok: true,
      matched: true,
      pairing,
      buddy: { id: chosen.id, name: chosen.name, phone: chosen.phone, preferred_language: chosen.preferred_language }
    };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function logBuddyFirstContact(db, pairingId) {
  const now = new Date().toISOString();
  const pairing = db.prepare('SELECT * FROM BuddyPairing WHERE pairing_id = ?').get(pairingId);
  if (!pairing) return { ok: false, error: 'Pairing not found' };

  db.prepare(
    `UPDATE BuddyPairing
     SET first_contact_at = COALESCE(first_contact_at, ?),
         status = CASE WHEN status = 'assigned' THEN 'active' ELSE status END
     WHERE pairing_id = ?`
  ).run(now, pairingId);

  const updated = db.prepare('SELECT * FROM BuddyPairing WHERE pairing_id = ?').get(pairingId);
  return { ok: true, pairing: updated };
}

/**
 * Scheduled job: checks assigned pairings with no first_contact_at after reassign_after_hours (default 48h).
 * Marks old pairing 'reassigned', excludes previously unresponsive buddies, caps auto-reassignment at 3.
 */
export function reassignUnresponsivePairings(db, nowMs = Date.now()) {
  const hours = getConfig(db, 'reassign_after_hours', 48);
  const cutoffIso = new Date(nowMs - hours * 3600 * 1000).toISOString();

  const stalePairings = db
    .prepare(
      `SELECT * FROM BuddyPairing
       WHERE status = 'assigned'
         AND first_contact_at IS NULL
         AND assigned_at IS NOT NULL
         AND assigned_at <= ?`
    )
    .all(cutoffIso);

  const results = [];
  for (const stale of stalePairings) {
    // Collect all buddies who were already unresponsive for this recruit
    const priorUnresponsive = db
      .prepare(
        `SELECT buddy_worker_id FROM BuddyPairing
         WHERE recruit_worker_id = ? AND status IN ('unresponsive', 'reassigned') AND buddy_worker_id IS NOT NULL`
      )
      .all(stale.recruit_worker_id)
      .map((r) => r.buddy_worker_id);

    const excludeIds = Array.from(new Set([...priorUnresponsive, stale.buddy_worker_id].filter(Boolean)));
    const nextCount = (stale.reassignment_count || 0) + 1;

    // Mark stale as reassigned
    db.prepare(`UPDATE BuddyPairing SET status = 'reassigned' WHERE pairing_id = ?`).run(stale.pairing_id);

    if (nextCount > 3) {
      const now = new Date(nowMs).toISOString();
      db.prepare(
        `INSERT INTO HelpRequest (
          request_id, worker_id, site_id, category, status, owner, note, created_at
        ) VALUES (?, ?, ?, 'unmatched_recruit', 'open', 'central_hr', ?, ?)`
      ).run(
        `hr_${crypto.randomUUID().slice(0, 8)}`,
        stale.recruit_worker_id,
        stale.site_id,
        'Max buddy reassignment attempts (3) reached without contact',
        now
      );
      results.push({ old_pairing_id: stale.pairing_id, escalated_to_hr: true });
      continue;
    }

    const matchRes = matchBuddyForRecruit(db, stale.recruit_worker_id, {
      excludeBuddyIds: excludeIds,
      reassignedFromPairingId: stale.pairing_id,
      reassignmentCount: nextCount
    });
    results.push({ old_pairing_id: stale.pairing_id, new_pairing: matchRes.pairing, matched: matchRes.matched });
  }

  return results;
}
