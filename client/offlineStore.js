const KEYS = {
  GUIDES: 'wp_cached_guides',
  CONFIG: 'wp_cached_config',
  STATUTORY: 'wp_statutory_config',
  SESSION: 'wp_session',
  QUEUE: 'wp_sync_queue',
  DRAFTS: 'wp_intake_drafts',
  LOCAL_ACKS: 'wp_local_acks',
  LOCAL_PULSES: 'wp_local_pulses',
  PROVISIONED: 'wp_provisioned',
  GUIDE_VIEW_MODE: 'wp_guide_view_mode',
  LAST_SYNC_FAILED: 'wp_last_sync_failed',
  CACHED_ALERTS: 'wp_cached_alerts',
  OFFLINE_ACCOUNTS: 'wp_offline_accounts'
};

// Bundled offline fallback credentials for seeded demo registered accounts
const DEMO_OFFLINE_ACCOUNTS = {
  '9876543210': {
    pin: '1234',
    worker: {
      id: 'wrk_amar_01',
      name: 'Amar Kumar',
      phone: '9876543210',
      preferred_language: 'en',
      site_id: 'SITE_MUM_01',
      role_type: 'security_guard',
      experience_band: 'fresher',
      onboarding_status: 'intake_submitted',
      user_role: 'worker'
    }
  },
  '9876500001': {
    pin: '1111',
    worker: {
      id: 'wrk_buddy_ramesh',
      name: 'Ramesh Yadav',
      phone: '9876500001',
      preferred_language: 'bho',
      site_id: 'SITE_MUM_01',
      role_type: 'security_guard',
      experience_band: '1_3_yrs',
      onboarding_status: 'active',
      user_role: 'buddy'
    }
  },
  '9876500002': {
    pin: '2222',
    worker: {
      id: 'wrk_buddy_suresh',
      name: 'Suresh Patil',
      phone: '9876500002',
      preferred_language: 'mr',
      site_id: 'SITE_MUM_01',
      role_type: 'security_guard',
      experience_band: '3_plus_yrs',
      onboarding_status: 'active',
      user_role: 'buddy'
    }
  },
  '9000000001': {
    pin: '9999',
    worker: {
      id: 'wrk_recruiter_01',
      name: 'Priya Desk Recruiter',
      phone: '9000000001',
      preferred_language: 'hi',
      site_id: 'SITE_MUM_01',
      role_type: 'recruiter',
      onboarding_status: 'active',
      user_role: 'recruiter'
    }
  },
  '9000000002': {
    pin: '0000',
    worker: {
      id: 'wrk_hr_01',
      name: 'Central HR Ops',
      phone: '9000000002',
      preferred_language: 'hi',
      site_id: 'SITE_MUM_01',
      role_type: 'central_hr',
      onboarding_status: 'active',
      user_role: 'hr'
    }
  }
};

// Clear any legacy persistent forced-offline flag on startup so reload always uses real connectivity
try {
  localStorage.removeItem('wp_airplane_mode');
} catch {
  // ignore
}

// Debug-only forced offline override lives strictly in memory (never survives reload or logout)
let forcedOffline = false;

export const offlineStore = {
  isForcedOffline() {
    return forcedOffline;
  },

  isAirplaneMode() {
    return forcedOffline || !navigator.onLine;
  },

  setAirplaneMode(enabled) {
    forcedOffline = Boolean(enabled);
    try {
      localStorage.removeItem('wp_airplane_mode');
    } catch {
      // ignore
    }
  },

  isProvisioned() {
    return localStorage.getItem(KEYS.PROVISIONED) === 'true';
  },

  setProvisioned(val) {
    localStorage.setItem(KEYS.PROVISIONED, val ? 'true' : 'false');
  },

  getGuideViewMode() {
    return localStorage.getItem(KEYS.GUIDE_VIEW_MODE) === 'list' ? 'list' : 'grid';
  },

  setGuideViewMode(mode) {
    localStorage.setItem(KEYS.GUIDE_VIEW_MODE, mode === 'list' ? 'list' : 'grid');
  },

  getLastSyncFailed() {
    return localStorage.getItem(KEYS.LAST_SYNC_FAILED) === 'true';
  },

  getTodayDate() {
    return localStorage.getItem('wp_test_today') || new Date().toISOString().slice(0, 10);
  },

  setTestToday(dateStr) {
    if (!dateStr) localStorage.removeItem('wp_test_today');
    else localStorage.setItem('wp_test_today', dateStr);
  },

  getGuides() {
    try {
      return JSON.parse(localStorage.getItem(KEYS.GUIDES) || '[]');
    } catch {
      return [];
    }
  },

  getStatutoryConfig() {
    try {
      return JSON.parse(localStorage.getItem(KEYS.STATUTORY) || 'null');
    } catch {
      return null;
    }
  },

  saveBootstrap(guides, config, statutoryConfig = null) {
    localStorage.setItem(KEYS.GUIDES, JSON.stringify(guides || []));
    localStorage.setItem(KEYS.CONFIG, JSON.stringify(config || {}));
    if (statutoryConfig) {
      localStorage.setItem(KEYS.STATUTORY, JSON.stringify(statutoryConfig));
    }
  },

  getSession() {
    try {
      return JSON.parse(localStorage.getItem(KEYS.SESSION) || 'null');
    } catch {
      return null;
    }
  },

  saveSession(session) {
    localStorage.setItem(KEYS.SESSION, JSON.stringify(session));
  },

  /**
   * Rule 2: Reset session state on shared desk devices.
   * Keeps non-personal guide packages, translations, and queued offline writes (keyed by worker_id).
   */
  clearSessionState() {
    forcedOffline = false;
    localStorage.removeItem(KEYS.SESSION);
    try {
      localStorage.removeItem('wp_airplane_mode');
    } catch {
      // ignore
    }
  },

  getQueue() {
    try {
      return JSON.parse(localStorage.getItem(KEYS.QUEUE) || '[]');
    } catch {
      return [];
    }
  },

  enqueue(entity_type, payload, worker_id) {
    const queue = this.getQueue();
    const idempotency_key = `${entity_type}_${worker_id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const item = {
      idempotency_key,
      worker_id,
      entity_type,
      payload,
      created_at: new Date().toISOString(),
      retry_count: 0,
      status: 'queued_offline'
    };
    queue.push(item);
    localStorage.setItem(KEYS.QUEUE, JSON.stringify(queue));
    return item;
  },

  getPendingCount(workerId = null) {
    const q = this.getQueue();
    return workerId ? q.filter((i) => i.worker_id === workerId).length : q.length;
  },

  saveDraft(workerId, draft) {
    const all = JSON.parse(localStorage.getItem(KEYS.DRAFTS) || '{}');
    all[workerId] = draft;
    localStorage.setItem(KEYS.DRAFTS, JSON.stringify(all));
  },

  getDraft(workerId) {
    const all = JSON.parse(localStorage.getItem(KEYS.DRAFTS) || '{}');
    return all[workerId] || null;
  },

  saveLocalAck(ack) {
    const all = JSON.parse(localStorage.getItem(KEYS.LOCAL_ACKS) || '[]');
    all.push(ack);
    localStorage.setItem(KEYS.LOCAL_ACKS, JSON.stringify(all));
  },

  getLocalAcks(workerId) {
    const all = JSON.parse(localStorage.getItem(KEYS.LOCAL_ACKS) || '[]');
    return all.filter((a) => a.worker_id === workerId);
  },

  saveLocalPulse(pulse) {
    const all = JSON.parse(localStorage.getItem(KEYS.LOCAL_PULSES) || '[]');
    const filtered = all.filter(
      (p) => !(p.worker_id === pulse.worker_id && p.author_role === pulse.author_role && p.milestone === pulse.milestone)
    );
    filtered.push(pulse);
    localStorage.setItem(KEYS.LOCAL_PULSES, JSON.stringify(filtered));
  },

  getLocalPulses(workerId) {
    const all = JSON.parse(localStorage.getItem(KEYS.LOCAL_PULSES) || '[]');
    return all.filter((p) => p.worker_id === workerId);
  },

  getCachedAlerts(workerId) {
    try {
      const all = JSON.parse(localStorage.getItem(KEYS.CACHED_ALERTS) || '{}');
      return all[workerId] || [];
    } catch {
      return [];
    }
  },

  saveCachedAlerts(workerId, alerts) {
    const all = JSON.parse(localStorage.getItem(KEYS.CACHED_ALERTS) || '{}');
    all[workerId] = alerts || [];
    localStorage.setItem(KEYS.CACHED_ALERTS, JSON.stringify(all));
  },

  saveOfflineAccount(phone, pin, worker, token = null) {
    if (!phone || !worker) return;
    const all = JSON.parse(localStorage.getItem(KEYS.OFFLINE_ACCOUNTS) || '{}');
    const prev = all[phone] || {};
    all[phone] = {
      pin: pin || prev.pin || null,
      worker,
      token: token || prev.token || null
    };
    localStorage.setItem(KEYS.OFFLINE_ACCOUNTS, JSON.stringify(all));
  },

  verifyOfflinePin(phone, pin) {
    const cleanPhone = String(phone || '').trim();
    const cleanPin = String(pin || '').trim();
    const all = JSON.parse(localStorage.getItem(KEYS.OFFLINE_ACCOUNTS) || '{}');
    const record = all[cleanPhone] || DEMO_OFFLINE_ACCOUNTS[cleanPhone];
    if (!record) return { ok: false, error: 'Account not cached for offline login.' };
    if (record.pin && String(record.pin) !== cleanPin) {
      return { ok: false, error: 'Incorrect PIN' };
    }
    return {
      ok: true,
      worker: record.worker,
      token: record.token || `offline_${cleanPhone}`
    };
  },

  async flushQueue() {
    if (this.isAirplaneMode()) return { synced: 0, remaining: this.getQueue().length };
    const queue = this.getQueue();
    if (queue.length === 0) {
      localStorage.setItem(KEYS.LAST_SYNC_FAILED, 'false');
      return { synced: 0, remaining: 0 };
    }

    try {
      const resp = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: queue })
      });
      if (!resp.ok) throw new Error('Sync HTTP error');
      const data = await resp.json();
      const succeededKeys = new Set(
        (data.results || []).filter((r) => r.ok).map((r) => r.idempotency_key)
      );
      const remaining = queue.filter((q) => !succeededKeys.has(q.idempotency_key));
      localStorage.setItem(KEYS.QUEUE, JSON.stringify(remaining));
      // Delete local temporary pulse audio/note cache once server confirms sync
      for (const k of succeededKeys) {
        if (k.startsWith('pulse_')) {
          localStorage.removeItem(`wp_pulse_media_${k}`);
        }
      }
      localStorage.setItem(KEYS.LAST_SYNC_FAILED, 'false');
      return { synced: succeededKeys.size, remaining: remaining.length, results: data.results };
    } catch {
      localStorage.setItem(KEYS.LAST_SYNC_FAILED, 'true');
      return { synced: 0, remaining: queue.length, failed: true };
    }
  }
};
