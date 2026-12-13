import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  requestOtp,
  verifyOtpAndGetWorker,
  setWorkerPin,
  loginWithPin,
  verifyToken,
  sanitizeWorker
} from './auth.mjs';
import { processSyncBatch } from './syncHandler.mjs';
import { reassignUnresponsivePairings } from './buddyEngine.mjs';
import { schedulePulsesForWorker, computePulseReminders, getAnonymizedRespectStats } from './pulseScheduler.mjs';
import { getConfig } from './db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIR = path.join(__dirname, '..', 'client');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp'
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export function createAppServer(db) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    try {
      // --- Auth Endpoints ---
      if (req.method === 'POST' && pathname === '/api/auth/request-otp') {
        const body = await readBody(req);
        const result = requestOtp(db, body.phone);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/auth/verify-otp') {
        const body = await readBody(req);
        const result = verifyOtpAndGetWorker(db, body.phone, body.otp, body.device_id);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/auth/set-pin') {
        const body = await readBody(req);
        const authHeader = req.headers.authorization || '';
        const tokenPayload = verifyToken(authHeader.replace('Bearer ', ''));
        const workerId = tokenPayload?.worker_id || body.worker_id;
        if (!workerId) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        const result = setWorkerPin(db, workerId, body.pin);
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (req.method === 'POST' && pathname === '/api/auth/login-pin') {
        const body = await readBody(req);
        const result = loginWithPin(db, body.phone, body.pin, body.device_id);
        return sendJson(res, result.ok ? 200 : 401, result);
      }

      // --- Bootstrap / Offline Bundle ---
      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        const guides = db.prepare('SELECT * FROM SiteGuidePackage').all().map((g) => ({
          ...g,
          living_space_details: JSON.parse(g.living_space_details),
          living_photos: JSON.parse(g.living_photos_json || '[]'),
          shift_details: JSON.parse(g.shift_details),
          pay_bands: JSON.parse(g.pay_bands_json),
          pay_formula_lines: JSON.parse(g.pay_formula_lines_json || '[]'),
          deduction_rules: JSON.parse(g.deduction_rules_json),
          first_month_checklist: JSON.parse(g.first_month_checklist_json),
          audio_assets: JSON.parse(g.audio_assets_json)
        }));
        const statutoryRow = db.prepare('SELECT * FROM StatutoryConfig ORDER BY effective_date DESC LIMIT 1').get();
        const statutory_config = statutoryRow
          ? { ...statutoryRow, professional_tax_slabs: JSON.parse(statutoryRow.professional_tax_slabs_json) }
          : null;
        const config = {
          supported_languages: getConfig(db, 'supported_languages', ['en', 'hi', 'mr', 'bho']),
          buddy_capacity_cap: getConfig(db, 'buddy_capacity_cap', 2),
          reassign_after_hours: getConfig(db, 'reassign_after_hours', 48)
        };
        return sendJson(res, 200, { ok: true, guides, config, statutory_config });
      }

      // --- Worker State (Profile, Offer, Ack, Pairing, Pulses) ---
      if (req.method === 'GET' && pathname.startsWith('/api/worker/')) {
        const workerId = pathname.split('/').pop();
        const worker = db.prepare('SELECT * FROM WorkerProfile WHERE id = ?').get(workerId);
        if (!worker) return sendJson(res, 404, { ok: false, error: 'Worker not found' });

        const offerRow = db.prepare('SELECT * FROM Offer WHERE worker_id = ?').get(workerId);
        const offer = offerRow
          ? {
              ...offerRow,
              allowances: JSON.parse(offerRow.allowances_json || '[]'),
              deduction_breakdown: JSON.parse(offerRow.deduction_breakdown_json)
            }
          : null;

        const acknowledgements = db
          .prepare('SELECT * FROM Acknowledgement WHERE worker_id = ?')
          .all(workerId);

        const pairingRow = db
          .prepare(
            `SELECT bp.*, b.name AS buddy_name, b.phone AS buddy_phone, b.preferred_language AS buddy_language
             FROM BuddyPairing bp
             LEFT JOIN WorkerProfile b ON b.id = bp.buddy_worker_id
             WHERE bp.recruit_worker_id = ?
             ORDER BY bp.created_at DESC LIMIT 1`
          )
          .get(workerId);

        // Return ONLY recruit's own rows on the worker's Pulse screen (Buddy rows never appear on recruit's screen)
        const pulses = db
          .prepare("SELECT * FROM PulseCheckIn WHERE worker_id = ? AND author_role = 'recruit' ORDER BY due_date ASC")
          .all(workerId);

        const todayStr = url.searchParams.get('today') || new Date().toISOString().slice(0, 10);

        // If user is a buddy, also include assigned recruits + their recruit/buddy timelines
        const buddyAssignments = db
          .prepare(
            `SELECT bp.*, r.name AS recruit_name, r.phone AS recruit_phone,
                    r.preferred_language AS recruit_language, r.home_state, r.home_district
             FROM BuddyPairing bp
             JOIN WorkerProfile r ON r.id = bp.recruit_worker_id
             WHERE bp.buddy_worker_id = ? AND bp.status IN ('assigned', 'active')`
          )
          .all(workerId)
          .map((a) => {
            const recruitPulses = db
              .prepare("SELECT * FROM PulseCheckIn WHERE worker_id = ? AND author_role = 'recruit' ORDER BY due_date ASC")
              .all(a.recruit_worker_id);
            const buddyPulses = db
              .prepare("SELECT * FROM PulseCheckIn WHERE worker_id = ? AND author_role = 'buddy' ORDER BY due_date ASC")
              .all(a.recruit_worker_id);
            return { ...a, recruit_pulses: recruitPulses, buddy_pulses: buddyPulses };
          });

        const helpRequests = db
          .prepare('SELECT * FROM HelpRequest WHERE worker_id = ? ORDER BY created_at DESC LIMIT 5')
          .all(workerId);

        const alerts = [...computePulseReminders(pulses, todayStr)];
        for (const a of buddyAssignments) {
          alerts.push(...computePulseReminders(a.buddy_pulses || [], todayStr));
        }
        if (worker.onboarding_status === 'pre_offer') {
          alerts.push({
            id: 'alt_onboarding',
            kind: 'onboarding',
            tile_target: 'guide',
            title_key: 'alertOnboardingTitle',
            body_key: 'alertOnboardingBody',
            updated_at: worker.updated_at
          });
        }
        if (offer) {
          alerts.push({
            id: `alt_offer_${offer.offer_id}`,
            kind: 'salary',
            tile_target: 'guide',
            title_key: 'alertSalaryTitle',
            body_key: 'alertSalaryBody',
            meta: {
              net_pay: offer.net_pay,
              expected_first_pay: offer.expected_first_pay || offer.net_pay,
              payday: offer.first_payday_date
            },
            updated_at: offer.locked_at
          });
        }
        if (pairingRow && pairingRow.buddy_name) {
          alerts.push({
            id: `alt_buddy_${pairingRow.pairing_id}`,
            kind: 'buddy',
            tile_target: 'guide',
            title_key: 'alertBuddyTitle',
            body_key: 'alertBuddyBody',
            meta: { buddy_name: pairingRow.buddy_name },
            updated_at: pairingRow.assigned_at || pairingRow.created_at
          });
        }
        for (const hr of helpRequests) {
          alerts.push({
            id: `alt_hr_${hr.request_id}`,
            kind: 'hr',
            tile_target: 'help',
            custom_title: `HR Helpdesk: ${hr.category} (${hr.status})`,
            custom_body: hr.resolution_note || hr.note || 'Checked by Central HR',
            updated_at: hr.resolved_at || hr.created_at
          });
        }

        return sendJson(res, 200, {
          ok: true,
          worker: sanitizeWorker(worker),
          offer,
          acknowledgements,
          pairing: pairingRow || null,
          pulses,
          buddy_assignments: buddyAssignments,
          alerts
        });
      }

      // --- Offline Sync Batch ---
      if (req.method === 'POST' && pathname === '/api/sync') {
        const body = await readBody(req);
        const results = processSyncBatch(db, body.items || []);
        return sendJson(res, 200, { ok: true, results });
      }

      // --- Recruiter Lookup / Create Candidate by Phone ---
      if (req.method === 'POST' && pathname === '/api/recruiter/candidate') {
        const body = await readBody(req);
        const phone = String(body.phone || '').trim();
        if (!/^\d{10}$/.test(phone)) {
          return sendJson(res, 400, { ok: false, error: 'Valid 10-digit phone required' });
        }
        const now = new Date().toISOString();
        let worker = db.prepare('SELECT * FROM WorkerProfile WHERE phone = ?').get(phone);
        if (!worker) {
          const id = `wrk_${crypto.randomUUID().slice(0, 8)}`;
          db.prepare(
            `INSERT INTO WorkerProfile (id, name, phone, preferred_language, site_id, onboarding_status, updated_at)
             VALUES (?, ?, ?, ?, ?, 'pre_offer', ?)`
          ).run(id, body.name || '', phone, body.preferred_language || 'hi', body.site_id || 'SITE_MUM_01', now);
          worker = db.prepare('SELECT * FROM WorkerProfile WHERE id = ?').get(id);
        }
        return sendJson(res, 200, { ok: true, worker: sanitizeWorker(worker) });
      }

      // --- HR Console Endpoints ---
      if (req.method === 'GET' && pathname === '/api/hr/overview') {
        const workers = db
          .prepare("SELECT id, name, phone, site_id, experience_band, referral_type, onboarding_status, tenure_start_date FROM WorkerProfile WHERE user_role IN ('worker', 'buddy')")
          .all();
        const offers = db.prepare('SELECT * FROM Offer').all().map((o) => ({
          ...o,
          deduction_breakdown: JSON.parse(o.deduction_breakdown_json)
        }));
        const pairings = db
          .prepare(
            `SELECT bp.*, r.name AS recruit_name, b.name AS buddy_name
             FROM BuddyPairing bp
             LEFT JOIN WorkerProfile r ON r.id = bp.recruit_worker_id
             LEFT JOIN WorkerProfile b ON b.id = bp.buddy_worker_id
             ORDER BY bp.created_at DESC`
          )
          .all();
        const helpRequests = db
          .prepare(
            `SELECT hr.*, w.name AS worker_name, w.phone AS worker_phone
             FROM HelpRequest hr
             LEFT JOIN WorkerProfile w ON w.id = hr.worker_id
             ORDER BY hr.created_at DESC`
          )
          .all();
        const pulseStats = db
          .prepare(
            `SELECT milestone, author_role,
                    COUNT(*) AS total,
                    SUM(CASE WHEN submitted_at IS NOT NULL THEN 1 ELSE 0 END) AS completed,
                    SUM(CASE WHEN status_flag = 'needs_help' THEN 1 ELSE 0 END) AS needs_help_count
             FROM PulseCheckIn
             GROUP BY milestone, author_role`
          )
          .all();
        const respectStats = getAnonymizedRespectStats(db, 5);
        const missingMedia = db
          .prepare("SELECT DISTINCT site_id, site_name FROM SiteGuidePackage WHERE living_photos_json = '[]' OR living_photos_json IS NULL")
          .all();
        const statutoryRow = db.prepare('SELECT * FROM StatutoryConfig ORDER BY effective_date DESC LIMIT 1').get();
        const statutory_config = statutoryRow
          ? { ...statutoryRow, professional_tax_slabs: JSON.parse(statutoryRow.professional_tax_slabs_json) }
          : null;

        return sendJson(res, 200, {
          ok: true,
          workers,
          offers,
          pairings,
          help_requests: helpRequests,
          pulse_stats: pulseStats,
          respect_stats: respectStats,
          missing_media: missingMedia,
          statutory_config
        });
      }

      if (req.method === 'POST' && pathname === '/api/hr/lock-offer') {
        const body = await readBody(req);
        const {
          worker_id,
          experience_band,
          gross_pay,
          allowances = [],
          net_pay,
          expected_first_pay,
          deduction_breakdown,
          first_payday_date,
          locked_by = 'central_hr'
        } = body;

        if (!worker_id || !net_pay || !first_payday_date) {
          return sendJson(res, 400, { ok: false, error: 'worker_id, net_pay, and first_payday_date are required' });
        }

        const now = new Date().toISOString();
        const offerId = `off_${crypto.randomUUID().slice(0, 8)}`;

        db.prepare(`
          INSERT INTO Offer (
            offer_id, worker_id, experience_band, gross_pay, allowances_json, net_pay,
            expected_first_pay, deduction_breakdown_json, first_payday_date, locked_by, locked_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(worker_id) DO UPDATE SET
            experience_band = excluded.experience_band,
            gross_pay = excluded.gross_pay,
            allowances_json = excluded.allowances_json,
            net_pay = excluded.net_pay,
            expected_first_pay = excluded.expected_first_pay,
            deduction_breakdown_json = excluded.deduction_breakdown_json,
            first_payday_date = excluded.first_payday_date,
            locked_by = excluded.locked_by,
            locked_at = excluded.locked_at
        `).run(
          offerId,
          worker_id,
          experience_band || 'fresher',
          Number(gross_pay || net_pay),
          JSON.stringify(allowances || []),
          Number(net_pay),
          Number(expected_first_pay || net_pay),
          JSON.stringify(deduction_breakdown || []),
          first_payday_date,
          locked_by,
          now
        );

        db.prepare(
          `UPDATE WorkerProfile SET onboarding_status = 'offer_locked', experience_band = COALESCE(?, experience_band), updated_at = ? WHERE id = ?`
        ).run(experience_band || null, now, worker_id);

        const pairing = db
          .prepare('SELECT pairing_id FROM BuddyPairing WHERE recruit_worker_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(worker_id);
        const pulses = schedulePulsesForWorker(db, worker_id, pairing ? pairing.pairing_id : null);
        const offer = db.prepare('SELECT * FROM Offer WHERE worker_id = ?').get(worker_id);

        return sendJson(res, 200, {
          ok: true,
          offer: { ...offer, deduction_breakdown: JSON.parse(offer.deduction_breakdown_json) },
          pulses
        });
      }

      if (req.method === 'POST' && pathname === '/api/hr/help-request/resolve') {
        const body = await readBody(req);
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE HelpRequest SET status = ?, resolution_note = ?, resolved_at = ? WHERE request_id = ?`
        ).run(body.status || 'resolved', body.resolution_note || '', now, body.request_id);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && pathname === '/api/jobs/reassign-buddies') {
        const results = reassignUnresponsivePairings(db);
        return sendJson(res, 200, { ok: true, reassigned: results });
      }

      // --- Phase 4: Metrics & Funnel Query ---
      if (req.method === 'GET' && pathname === '/api/metrics/summary') {
        const funnel = db
          .prepare(
            `SELECT event_type, COUNT(DISTINCT worker_id) AS unique_workers, COUNT(*) AS total_events
             FROM EventLog GROUP BY event_type`
          )
          .all();
        const onboardingCounts = db
          .prepare('SELECT site_id, onboarding_status, COUNT(*) AS count FROM WorkerProfile GROUP BY site_id, onboarding_status')
          .all();
        return sendJson(res, 200, { ok: true, funnel, onboarding_counts: onboardingCounts });
      }

      // --- Static Client Files ---
      if (req.method === 'GET') {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const filePath = path.join(CLIENT_DIR, relPath);
        if (filePath.startsWith(CLIENT_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath);
          res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
          return fs.createReadStream(filePath).pipe(res);
        }
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      console.error('Server error:', err);
      sendJson(res, 500, { ok: false, error: err.message });
    }
  });
}
