import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.join(__dirname, '..', 'data', 'workplace.db');

export function createDb(dbPath = DEFAULT_DB_PATH) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return db;
}

export function runMigrations(db) {
  const versionRow = db.prepare('PRAGMA user_version;').get();
  const currentVersion = versionRow ? versionRow.user_version : 0;

  if (currentVersion < 1) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS WorkerProfile (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL UNIQUE,
        pin_hash TEXT DEFAULT NULL,
        pin_failed_attempts INTEGER NOT NULL DEFAULT 0,
        pin_locked_until TEXT DEFAULT NULL,
        preferred_language TEXT NOT NULL DEFAULT 'en',
        site_id TEXT NOT NULL DEFAULT 'SITE_MUM_01',
        role_type TEXT NOT NULL DEFAULT 'security_guard',
        experience_band TEXT NOT NULL DEFAULT 'fresher',
        is_first_time_migrant INTEGER NOT NULL DEFAULT 0,
        referral_type TEXT NOT NULL DEFAULT 'solo',
        home_state TEXT NOT NULL DEFAULT '',
        home_district TEXT NOT NULL DEFAULT '',
        needs_accommodation INTEGER NOT NULL DEFAULT 1,
        night_shift_ok INTEGER NOT NULL DEFAULT 1,
        shift_block TEXT NOT NULL DEFAULT 'day',
        accommodation_block TEXT NOT NULL DEFAULT 'block_a',
        tenure_start_date TEXT DEFAULT NULL,
        is_buddy_eligible INTEGER NOT NULL DEFAULT 0,
        onboarding_status TEXT NOT NULL DEFAULT 'pre_offer',
        user_role TEXT NOT NULL DEFAULT 'worker',
        last_device_id TEXT DEFAULT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS SiteGuidePackage (
        id TEXT PRIMARY KEY,
        site_id TEXT NOT NULL,
        site_name TEXT NOT NULL,
        language TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        last_verified_at TEXT NOT NULL,
        verified_by TEXT NOT NULL DEFAULT 'Site Ops Team',
        living_space_details TEXT NOT NULL,
        living_photos_json TEXT NOT NULL DEFAULT '[]',
        shift_details TEXT NOT NULL,
        pay_bands_json TEXT NOT NULL,
        pay_formula_lines_json TEXT NOT NULL DEFAULT '[]',
        deduction_rules_json TEXT NOT NULL,
        first_month_checklist_json TEXT NOT NULL,
        audio_assets_json TEXT NOT NULL,
        UNIQUE(site_id, language, version)
      );

      CREATE TABLE IF NOT EXISTS Offer (
        offer_id TEXT PRIMARY KEY,
        worker_id TEXT NOT NULL UNIQUE,
        experience_band TEXT NOT NULL,
        gross_pay INTEGER NOT NULL,
        allowances_json TEXT NOT NULL DEFAULT '[]',
        net_pay INTEGER NOT NULL,
        expected_first_pay INTEGER DEFAULT NULL,
        deduction_breakdown_json TEXT NOT NULL,
        first_payday_date TEXT NOT NULL,
        locked_by TEXT NOT NULL,
        locked_at TEXT NOT NULL,
        FOREIGN KEY (worker_id) REFERENCES WorkerProfile(id)
      );

      CREATE TABLE IF NOT EXISTS Acknowledgement (
        ack_id TEXT PRIMARY KEY,
        worker_id TEXT NOT NULL,
        site_id TEXT NOT NULL,
        guide_version INTEGER NOT NULL,
        language TEXT NOT NULL,
        audio_completed INTEGER NOT NULL DEFAULT 0,
        teach_back_passed INTEGER NOT NULL DEFAULT 0,
        recruiter_comfort_flags_json TEXT DEFAULT NULL,
        idempotency_key TEXT UNIQUE,
        timestamp TEXT NOT NULL,
        UNIQUE(worker_id, site_id, guide_version, language),
        FOREIGN KEY (worker_id) REFERENCES WorkerProfile(id)
      );

      CREATE TABLE IF NOT EXISTS BuddyPairing (
        pairing_id TEXT PRIMARY KEY,
        recruit_worker_id TEXT NOT NULL,
        buddy_worker_id TEXT DEFAULT NULL,
        site_id TEXT NOT NULL,
        language TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_match',
        assigned_at TEXT DEFAULT NULL,
        first_contact_at TEXT DEFAULT NULL,
        reassigned_from_pairing_id TEXT DEFAULT NULL,
        reassignment_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (recruit_worker_id) REFERENCES WorkerProfile(id),
        FOREIGN KEY (buddy_worker_id) REFERENCES WorkerProfile(id)
      );

      CREATE TABLE IF NOT EXISTS PulseCheckIn (
        pulse_id TEXT PRIMARY KEY,
        pairing_id TEXT DEFAULT NULL,
        worker_id TEXT NOT NULL,
        author_role TEXT NOT NULL,
        milestone TEXT NOT NULL,
        opens_at TEXT DEFAULT NULL,
        due_date TEXT NOT NULL,
        status_flag TEXT DEFAULT NULL,
        issue_category TEXT DEFAULT NULL,
        treatment_respect_ok INTEGER DEFAULT NULL,
        payslip_matched INTEGER DEFAULT NULL,
        note_text TEXT DEFAULT NULL,
        audio_ref TEXT DEFAULT NULL,
        audio_seconds INTEGER DEFAULT NULL,
        delivered_to TEXT DEFAULT NULL,
        idempotency_key TEXT UNIQUE,
        sync_status TEXT NOT NULL DEFAULT 'synced',
        submitted_at TEXT DEFAULT NULL,
        UNIQUE(worker_id, author_role, milestone),
        FOREIGN KEY (worker_id) REFERENCES WorkerProfile(id)
      );

      CREATE TABLE IF NOT EXISTS HelpRequest (
        request_id TEXT PRIMARY KEY,
        worker_id TEXT NOT NULL,
        site_id TEXT NOT NULL,
        pulse_id TEXT DEFAULT NULL,
        category TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        owner TEXT DEFAULT 'central_hr',
        note TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        resolved_at TEXT DEFAULT NULL,
        resolution_note TEXT DEFAULT NULL,
        idempotency_key TEXT UNIQUE,
        FOREIGN KEY (worker_id) REFERENCES WorkerProfile(id)
      );

      CREATE TABLE IF NOT EXISTS Config (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS SyncIdempotency (
        idempotency_key TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        result_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS OtpChallenge (
        phone TEXT PRIMARY KEY,
        otp_code TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS EventLog (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        worker_id TEXT DEFAULT NULL,
        site_id TEXT DEFAULT NULL,
        role TEXT DEFAULT NULL,
        metadata_json TEXT DEFAULT '{}',
        idempotency_key TEXT UNIQUE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS StatutoryConfig (
        id TEXT PRIMARY KEY,
        pf_rate REAL NOT NULL,
        pf_wage_ceiling INTEGER NOT NULL,
        esic_rate REAL NOT NULL,
        esic_ceiling INTEGER NOT NULL,
        esic_daily_wage_exempt INTEGER NOT NULL,
        professional_tax_slabs_json TEXT NOT NULL,
        effective_date TEXT NOT NULL,
        verified_at TEXT NOT NULL,
        verified_by TEXT NOT NULL
      );

      PRAGMA user_version = 3;
    `);
  }

  const addColIfMissing = (table, col, def) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def};`);
    }
  };

  if (currentVersion === 1) {
    addColIfMissing('SiteGuidePackage', 'verified_by', "TEXT NOT NULL DEFAULT 'Site Ops Team'");
    addColIfMissing('SiteGuidePackage', 'living_photos_json', "TEXT NOT NULL DEFAULT '[]'");
    addColIfMissing('SiteGuidePackage', 'pay_formula_lines_json', "TEXT NOT NULL DEFAULT '[]'");
    addColIfMissing('Offer', 'allowances_json', "TEXT NOT NULL DEFAULT '[]'");
    addColIfMissing('Offer', 'expected_first_pay', 'INTEGER DEFAULT NULL');
    db.exec(`
      CREATE TABLE IF NOT EXISTS StatutoryConfig (
        id TEXT PRIMARY KEY,
        pf_rate REAL NOT NULL,
        pf_wage_ceiling INTEGER NOT NULL,
        esic_rate REAL NOT NULL,
        esic_ceiling INTEGER NOT NULL,
        esic_daily_wage_exempt INTEGER NOT NULL,
        professional_tax_slabs_json TEXT NOT NULL,
        effective_date TEXT NOT NULL,
        verified_at TEXT NOT NULL,
        verified_by TEXT NOT NULL
      );
    `);
  }

  if (currentVersion < 3 && currentVersion >= 1) {
    addColIfMissing('PulseCheckIn', 'opens_at', 'TEXT DEFAULT NULL');
    addColIfMissing('PulseCheckIn', 'note_text', 'TEXT DEFAULT NULL');
    addColIfMissing('PulseCheckIn', 'audio_ref', 'TEXT DEFAULT NULL');
    addColIfMissing('PulseCheckIn', 'audio_seconds', 'INTEGER DEFAULT NULL');
    addColIfMissing('PulseCheckIn', 'delivered_to', 'TEXT DEFAULT NULL');
    db.exec("DELETE FROM PulseCheckIn WHERE milestone = 'day_15' AND submitted_at IS NULL;");
    db.exec('PRAGMA user_version = 3;');
  }
}

export function getConfig(db, key, fallback = null) {
  const row = db.prepare('SELECT value_json FROM Config WHERE key = ?').get(key);
  return row ? JSON.parse(row.value_json) : fallback;
}

export function setConfig(db, key, value) {
  db.prepare(
    'INSERT INTO Config (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json'
  ).run(key, JSON.stringify(value));
}
