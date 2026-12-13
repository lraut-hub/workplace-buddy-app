Build Architecture: Reality Clarity + Buddy Support
Build spec for an agentic AI. One initiative, one loop: the app makes the job clear before and at joining, and a real buddy supports the worker through the first payday.
1. Scope and Principles
Target user: Amar, a non-referred solo hire, often relocating, on a basic or company-issued budget Android, low English literacy.
Problem solved: expectation shock (shifts, room, mess, deductions, take-home pay) plus no early peer anchor.
Primary metric: 90-day retention, especially exits in the 14 days after first payday.
Build rules (non-negotiable):
1.	Offline-first: every screen works without data; writes go to a local queue and sync later.
2.	Multi-language with audio: launch with 3 languages (pick from workforce data, for example Hindi, Marathi, Bhojpuri). Every core screen has icons plus an audio button.
3.	Zero floor-supervisor tasks: supervisors never see buddy matching, forms, or pulses.
4.	Deployment never waits: buddy matching is asynchronous.
5.	No hardcoded take-home figure in the Guide: Guide shows only the standard layout (`Earnings - Deductions = Take-home`) with icons and no amounts; exact net pay and expected first-pay alert appear only when an `Offer` exists.
6.	Identity is the person, not the phone: phone number plus OTP, then a 4-digit PIN.
7.	Do not use login or app-usage frequency as a success or risk signal.
Device, Identity and Offline Rules
Three rules the builder applies everywhere, with no guessing.
Rule 1: Carry the profile forward by phone number.
•	The phone number is the only identity key. WorkerProfile, Acknowledgement, BuddyPairing, intake drafts and queued pulses all attach to the worker_id tied to that number, never to a device.
•	When a worker signs in on the Day-1 company phone (OTP, then PIN), the app downloads their WorkerProfile and latest Acknowledgement from the server and resumes where they left off. No re-entry of intake data.
•	Teach-back is not repeated if the stored Acknowledgement.guide_version equals the current guide version for the site and language. It is repeated only when the version has changed.
•	Records the old device had queued still sync once, because every write carries an idempotency key. last_device_id is updated for debugging only.
•	A candidate created by a recruiter before joining is the same record the worker sees on Day 1, found by phone number.
Rule 2: Reset session state on shared desk devices.
•	A desk device is any device logged in with a recruiter account. A candidate session ends when the candidate taps Done, the recruiter starts a new candidate, or 3 minutes pass with no touch.
•	At session end the app first tries to sync the candidate's queued writes. It then clears the auth token, the PIN cache, the in-memory profile, form values, selected language and the buddy banner state.
•	If the device is offline at that moment, queued writes stay on the device, encrypted and keyed by worker_id. They are never shown in any screen and sync automatically when connectivity returns.
•	Only non-personal data stays cached: guide packages, audio files, translations and config.
•	The next candidate always starts at the language screen with every field empty. Recruiter login is separate from the candidate session and is never reused as one.
Rule 3: Every core service works offline.
•	Reads come from the local store first and writes go to the local store first. No screen waits on the network, and every screen shows its sync status.
•	Must work with no connection: language switch, Site & Joining Guide (cards, audio, pay band, deduction rules), teach-back and Acknowledgement capture, intake form and drafts, pulse check-ins, cached profile, pay card and payday date, PIN login for a returning user, and the buddy call button (it opens the phone dialer).
•	Needs a connection, and the UI says so plainly: first-time OTP verification, offer lock, the buddy matching run, and SMS fallback delivery.
•	Guide packages and audio are pre-downloaded at the joining desk on Wi-Fi, so a first-time candidate is never blocked by a missing guide.
•	Acceptance test: put the device in airplane mode, then complete the guide, teach-back, intake and one pulse. Reconnect and confirm each action produced exactly one server record.
Rule 4: First login on a new device needs one connection.
•	SMS OTP needs cell signal; downloading profile, latest Acknowledgement, Offer (if any), SiteGuidePackage (with living_photos), and audio needs data once at the joining desk on Wi-Fi.
•	Local `provisioned` flag is set only after profile, guide, photos, and audio finish downloading. PIN login is enabled only after `provisioned` is true.
•	If opened unprovisioned with no connection, show a bundled setup screen with icon, audio, and Try again button: "Connect to the internet once to finish setup." Never show a blank screen.
Stack guidance (agent may adjust): React Native or Flutter app, local SQLite store, REST API with a relational database, SMS provider for OTP and fallback notifications, push notifications as best-effort only.
2. Roles
Role	Uses	Notes
Worker (recruit)	Mobile app	Amar
Buddy	Same mobile app, buddy tab	Tenured worker on the same site
Recruiter / desk staff	Same app in assisted mode, or a simple web view	Runs pre-offer guide and intake with the candidate
Central HR / Ops	Minimal web console	Locks offers, sees help list, manages buddy pool. Never a floor supervisor
3. Data Model
WorkerProfile: id, name, phone (unique, login ID), pin_hash, preferred_language, site_id, role_type, experience_band, is_first_time_migrant, referral_type (solo or referred), home_state, home_district, needs_accommodation, night_shift_ok, tenure_start_date, is_buddy_eligible, onboarding_status, last_device_id (debug and sync only, not identity).
SiteGuidePackage: site_id, language, version, last_verified_at, verified_by, living_space_details, living_photos (url, caption per language, taken_at), shift_details, pay_formula_lines (icons and names only, no amounts), deduction_rules, first_month_checklist (gentle timeline per language), audio_assets.
StatutoryConfig: id, pf_rate, pf_wage_ceiling, esic_rate, esic_ceiling, esic_daily_wage_exempt, professional_tax_slabs_json, effective_date, verified_at, verified_by.
Offer: offer_id, worker_id, experience_band, gross_pay, allowances_json, net_pay, expected_first_pay, deduction_breakdown, first_payday_date, locked_by, locked_at. Net pay is shown to the worker only when this record exists.
Acknowledgement: ack_id, worker_id, guide_version, language, audio_completed, teach_back_passed, timestamp.
BuddyPairing: pairing_id, recruit_worker_id, buddy_worker_id, site_id, language, status (pending_match, assigned, active, unresponsive, reassigned, completed), assigned_at, first_contact_at, reassigned_from_pairing_id.
PulseCheckIn: pulse_id, pairing_id, author_role (recruit or buddy), milestone (day_7 [Pulse 1], payday_minus_3 [Pulse 2], payday_plus_3 [Pulse 3], day_30 [Pulse 4]), opens_at (due_date minus 1 day), due_date, status_flag (ok or needs_help), issue_category (pay, room, mess, shift, treatment, other), note_text, audio_ref, audio_seconds, delivered_to (buddy_and_hr or hr_only), idempotency_key, sync_status (queued_offline or synced). Status (Upcoming, Due now, Done) is derived, never stored.
HelpRequest: request_id, worker_id, pulse_id (nullable), category, status (open, in_progress, resolved), owner, created_at, resolved_at, resolution_note.
Config (file or table, not hardcoded): buddy_capacity_cap, buddy_min_tenure_days, match_weights, reassign_after_hours (default 48), pulse_offsets, supported_languages.
4. State Flow
Phone verified (OTP, PIN set) → Language selected → Site & Joining Guide viewed (audio plus pay band) → Teach-back passed (Acknowledgement logged) → Intake form submitted (offline-safe) → Buddy: pending_match → assigned → active → Offer locked (exact net pay unlocked) → Pulse: Day 7 → Pulse: payday minus 3 (estimated payslip preview) → Pulse: payday plus 3 → HelpRequest if needs_help.
Buddy exception path: assigned with no first_contact_at after 48 hours → unresponsive → reassigned (new pairing created).
5. Phase-Wise Build Plan (Core First)
Phase 0: Foundation
Goal: the platform every later screen depends on.
Build:
•	Auth: phone number, OTP verification, PIN creation, PIN login. Profile follows the phone number across devices.
•	i18n layer: language context, string files for 3 languages, language persisted locally and synced to profile.
•	Offline layer: local SQLite store, sync queue with idempotency keys, retry with backoff, last-write timestamps, sync status indicator.
•	Seed data: sample SiteGuidePackage (per site, language, experience band), sample WorkerProfiles including eligible buddies, sample config.
•	Audio asset pipeline: pre-download guide audio when on Wi-Fi; recorded human audio files referenced by audio_assets.
Acceptance: a user can verify by OTP, set a PIN, switch language, go offline, and the app still opens with seeded data. Two sync retries of the same write create one record.
Phase 1: Reality Clarity (the Site & Joining Guide)
Goal: what was unclear before is clear before the worker commits.
Screens:
1.	Language and first-run screen: collapsible dropdown-tile language selector on login (defaults to English, supports Android Per-App Language BCP-47 tags) that expands on click and collapses once a language is chosen. Separate from the home greeting.
2.	Home: no frozen top strip; scrolls naturally. Top-to-bottom: greeting row ("Good morning, <Name>") with sync globe icon and avatar menu (top row: account holder's name + red "Sign out" text button; below: plain-text "Select Language"; no "HR Helpdesk" row; debug offline/role via long-press only), Employee ID & site line, Alerts card (with Speak Outloud button), tiles (Attendance, My Salary, Leave, My Documents as frozen muted cards; active Onboarding, Pulse with subtitle "Share how it's going" and "Due" badge when a pulse is open, plus "My recruit" for buddies; no Ask HR tile), and "Need help? HR Helpdesk" card ("Contact HR."). No "On duty" badge in the greeting row, and no capability pills ("Offline ready").
3.	Site & Joining Guide: grid/list view toggle beside "Site & work conditions" (saved locally; list uses single-open accordion, grid opens bottom sheet), buddy banner, four simple cards (~6-word lines):
o	Living Space & Mess ("Your room and food"): real site photos (compressed WebP, or "Photo coming soon" + HR missing-media flag), "Last updated" & "Verified by", amber 90-day stale warning if >90 days old
o	Work & Daily Shifts ("Your work hours"): hours, overtime, tasks, "Last updated"
o	In-Hand Pay & Deductions ("How your pay works"): standard layout icons `Earnings - Deductions = Take-home` (no amounts in guide; tap details explain PF, ESIC, PT, Mess, Room, Uniform + calm employer-share line); after Offer exists show exact net pay, expected first pay alert, and payday date
o	First Month Checklist ("Your first 30 days"): gentle vertical timeline (Around Day 1, Around Day 7, A few days before payday, Payday, A few days after payday, Around Day 30) with status and Listen button
4.	Teach-back gate: 2 picture/icon questions after audio Listen. On pass, write Acknowledgement and slide up Complete Onboarding as a bottom sheet over the Guide (65% partial height -> draggable/expandable full screen, autosaves draft on close).
5.	Recruiter-assisted mode: the same Guide screens run on the desk device, with the recruiter entering the candidate's phone number. Add 3 comfort questions (night shifts, room, deductions understood). A "not comfortable" answer flags the candidate to the recruiter only.
Buddy banner states: hidden before intake; "Finding your buddy, you will get a call within 24 hours" while pending_match; buddy name and call button once assigned.
Acceptance: guide renders fully offline in each language with audio; no net pay figure appears without an Offer; teach-back failure keeps the form locked and replays the relevant section; an Acknowledgement row exists for every pass.
Phase 2: Intake Form and Asynchronous Buddy Engine
Goal: capture matching data and give every solo hire a reachable human, without delaying deployment.
Screen: Complete Onboarding (step 2 of 2):
•	Joining details: full name, mobile number, work type, experience level.
•	Buddy matching and hometown: home state, home district, first time outside home state, referral status (solo or friend/relative).
•	Living and work setup: need company room and mess, night shift comfort.
•	Offline draft autosave and progress bar. Submit queues locally if offline.
•	Confirmation text: "Finding your buddy" until status = assigned, then "Your buddy, <name>, will call you." Do not name a buddy at submit time.
Buddy matching service:
•	Eligible buddy: same site, tenure at or above buddy_min_tenure_days (default 90), under buddy_capacity_cap, not currently flagged needs_help.
•	Ranking: (1) same site, (2) same shift or accommodation block, (3) same language, (4) same home state or district, (5) lowest current load. Weights read from config.
•	Priority: solo hires matched first; referred hires optional.
•	Output: BuddyPairing with pending_match then assigned. If no eligible buddy exists, stay pending_match and surface it on the HR help list (no virtual buddy in this phase).
Notifications: best-effort push to buddy and recruit; if undelivered after a short window, send SMS. Buddy sees recruit name, language, home region, and a one-tap call.
Reassignment rule: a scheduled job checks pairings with no first_contact_at after reassign_after_hours. It marks them unresponsive, creates a new pairing with the next best buddy, and marks the old one reassigned. first_contact_at is set when the buddy taps call or either side logs a contact.
Acceptance: intake submitted offline syncs once connected and creates exactly one pairing; deployment/onboarding status completes without a buddy; a pairing with no contact for 48 hours is reassigned automatically; supervisors have no screen or notification in this flow.
Phase 3: Offer Lock and Payday-Anchored Pulses
Goal: replace estimates with exact pay and catch problems before the post-payday exit window.
Offer lock (HR console): HR sets experience_band, net_pay, deduction_breakdown, first_payday_date and locks the Offer. The worker's pay card and My Salary view update on next sync with exact net pay, deductions, and payday date. Keep this to one form and one table.
Pulse scheduler: generates 4 pulses — Pulse 1 (Day 7), Pulse 2 (payday minus 3), Pulse 3 (payday plus 3), and Pulse 4 (Day 30) — each with opens_at = due_date minus 1 day. If no first_payday_date exists yet, create only Pulse 1 and Pulse 4, and add/recalculate Pulse 2 and Pulse 3 when Offer sets first_payday_date. Reminders fire 1 day before due date, on due date, and 2 days after if unanswered, then stop.
Pulse screens (recruit and buddy):
•	Automatic selection: shows only the earliest open, unanswered pulse (no milestone or category dropdowns, no amount box, no table); if none open, shows "All done for now. Next: Pulse X · <date>."
•	Questions: Pulse 1 ("How do your room, food and shift seem?"), Pulse 2 (payslip preview + "Does your pay estimate look clear?"), Pulse 3 ("Did your pay come as you expected?"), Pulse 4 ("How has your first month been?").
•	Two big buttons: "All good" (to HR only) and "Talk to Buddy" (shows buddy name + Call + optional category icons, or "HR will call you within 1 day" if no buddy; internal value stays `needs_help` and creates a HelpRequest). Skippable follow-up: "Do people at the site treat you with respect?" (Yes / Not always).
•	Optional note row ("Add a note (optional)") with pencil (text <=300 chars) and mic (voice <=60s mono compressed; mic permission only on tap), plus "Your buddy and HR can read or hear this."
•	Timeline below shows only worker's own rows ("Pulse 1 · 18 Dec · Done", derived Upcoming/Due now/Done, plain "Payday" marker). Buddy's "My recruit" tile shows recruit's timeline and asks "How is <name> doing?" ("All good" / "Let HR know") stored separately.
HR console (minimal):
•	Help list: open HelpRequests created from needs_help pulses and Ask HR messages, with category, site, owner, status, and resolution note.
•	Buddy pool: current pairings, unresponsive or unmatched recruits.
•	Pulse completion tracker per cohort.
Acceptance: locking an offer changes the worker's pay card to exact net pay; pulse dates move when first_payday_date changes; a needs_help pulse creates a HelpRequest visible only to central HR; offline pulses sync without duplicates.
Phase 4: Metrics Instrumentation (minimal, needed to prove the initiative)
Log events only, no dashboards beyond a simple query or export:
•	Funnel: guide viewed, teach-back passed, intake submitted, buddy assigned, first contact made.
•	Pulse completion rate per milestone for recruit and buddy.
•	30, 60, 90-day retention by cohort and by site; exits within 14 days after first payday.
•	Compare against a holdout (sites or cohorts not yet on the app flow) where possible.
6. Deferred Backlog (build only after Phases 0 to 4 ship)
These are lower priority and must not be started while the core is incomplete.
1.	Buddy incentive: a config flag and manual HR payout at Day 90, cross-checked with the recruit's pulse and attendance (avoid paying on the buddy's own "OK" alone).
2.	Early-warning flags from attendance gaps, late arrivals, missed pulses, leave requests, and salary or deduction queries. Never from login frequency.
3.	Structured exit capture by central HR (reason codes: room, mess, deductions, shift, respect, distance, pay) and separate tracking of no-shows versus formal exits.
4.	Escalation SLA engine with named site-ops owners.
5.	Virtual buddy caller when no eligible buddy exists.
6.	Content management console for guides with per-site and per-language versioning.
7.	Extra languages, WhatsApp or link-based pre-offer page, IVR audio channel.
8.	Attribution and experiment dashboard.
7. Agent Build Order
1.	Phase 0: auth, i18n, offline store and sync queue, seed data and config.
2.	Phase 1: language screen, home, Site & Joining Guide with pay band logic, teach-back gate and acknowledgement, recruiter-assisted mode.
3.	Phase 2: intake form with offline drafts, matching service, notifications with SMS fallback, 48-hour reassignment job.
4.	Phase 3: offer lock form, pay card unlock, pulse scheduler and screens, HR help list.
5.	Phase 4: event logging and retention queries.
6.	Deferred backlog in the order listed, only if time remains.
After each step, test the offline path first (airplane mode), then the language switch, then the role view (worker, buddy, recruiter, HR).

## 8. Architecture Hardening & Edge-Case Specifications
1. **Auth & Offline PIN Security**:
   - Store `pin_hash` using a salted slow KDF (`scrypt` or `PBKDF2`, never plain SHA-256).
   - Enforce local brute-force protection: 5 consecutive failed PIN attempts lock local PIN login for 15 minutes or require online OTP reset.
   - Shared desk devices (Rule 2) encrypt queued offline payloads by `worker_id` and purge all in-memory auth tokens, PIN cache, and form state on session end (Done / new candidate / 3-minute idle timeout).
2. **Offline Sync & Conflict Resolution**:
   - Every offline mutation is written to a local `SyncQueue` (`idempotency_key`, `worker_id`, `entity_type`, `payload`, `created_at`, `retry_count`, `next_retry_at`, `status`).
   - Server enforces `UNIQUE(idempotency_key)` so retries never duplicate records.
   - Merge rules by entity:
     - `Offer`: Server/HR-authoritative (client read-only).
     - `Acknowledgement`: Append-only keyed by `(worker_id, site_id, guide_version, language)`.
     - `PulseCheckIn`: Append-only keyed by `(pairing_id, author_role, milestone)`.
     - `WorkerProfile`: Server-authoritative for HR/ops fields (`site_id`, `tenure_start_date`, `is_buddy_eligible`); client-authoritative with timestamped LWW for worker-editable fields (`preferred_language`, `needs_accommodation`, `night_shift_ok`).
3. **Buddy Matching Concurrency & Reassignment Guards**:
   - Buddy capacity (`active` + `assigned` pairings < `buddy_capacity_cap`) is checked and claimed inside an atomic database transaction to prevent concurrent over-allocation.
   - Reassignment excludes buddies already marked `unresponsive` for the same recruit and caps automatic reassignments (e.g., max 3) before escalating to an HR `HelpRequest` (`unmatched_recruit`).
   - If a buddy is flagged `needs_help` or leaves while assigned, active/assigned pairings for that buddy are queued for reassignment.
4. **Budget Device Storage & Audio Resilience**:
   - Audio assets are compressed (Opus/MP3 32-48 kbps), checksummed, and cached per active `(site_id, preferred_language)` with automatic eviction of unused site packs.
   - If audio is unavailable offline (e.g., pre-download interrupted), the Guide falls back to icon cards + visual transcript so the worker is never deadlocked at Teach-Back.
5. **Payday Rescheduling & Privacy Enforcement**:
   - Updating `Offer.first_payday_date` reschedules only *unsubmitted* future `PulseCheckIn` due dates; completed pulses remain immutable.
   - The "treatment and respect" pulse metric is exposed to HR only via an anonymized site-level aggregation endpoint with a minimum cohort threshold (`k >= 5` responses) and zero `worker_id` attribution.
6. **Observability & Auditability**:
   - Phase 4 event logs capture `(event_id, event_type, worker_id, site_id, role, metadata, created_at)` with idempotent batch upload so offline funnel events are not lost.

## 9. UI/UX Simplification Changelog & Removed Elements (Read-Only Reference)
> [!NOTE]
> **Read-only archive**: The items below were intentionally removed or replaced during incremental UI/UX simplification. Do not re-implement or take action on these items unless explicitly requested.

1. **Persistent Bottom Navigation Bar (`bottom-nav`) — Removed**:
   - Replaced the fixed bottom tab bar (`Home / Guide / Onboarding / Pulse / Buddy`) with Home screen tiles and back (`‹`) buttons inside sub-screens to maximize vertical screen space on budget Android displays.
2. **Alerts-to-Pulse Coupling — Removed**:
   - Removed the link routing the Home `Alerts` banner directly into the `Pulse Check-in` screen. `Pulse` now lives solely in its own dedicated Home tile, while `Alerts` is dedicated to short HR notifications, onboarding reminders, and tile-update notices with a Speak Outloud button.
3. **Duplicate `Complete Onboarding` Home Tile — Removed**:
   - Removed the extra `Complete Onboarding` tile from the Home screen so only one `Onboarding` tile appears. Step 2 (`Complete Onboarding`) is reached cleanly after completing the Site & Joining Guide Teach-Back gate.
4. **Expanded 14-Card Login Language Grid — Replaced**:
   - Replaced the always-expanded 14-card language grid on the login screen with a single collapsible dropdown tile (`🌐 Language`) that opens on click and collapses automatically upon selection.
5. **Frozen Top Utility Strip, Role Dropdown & Header "On Duty" Pill — Removed**:
   - Removed the sticky top utility strip (`roleSelect`, `langQuickSelect`, `Online`, `Logout`, status pills) and the greeting `"On duty"` badge per Home Header and Status UI Rules; replaced with a scrollable greeting row containing globe, cloud status icon, and avatar menu, while moving duty status inside the `Attendance` tile.

## Changes made
- Removed the `Ask HR` Home tile and the `HR Helpdesk` Account menu row; updated the Home HR Helpdesk card subtitle to `"Contact HR."`
- Removed `"Offline ready"` capability pills and capability-explaining strings from the Site & Joining Guide and Complete Onboarding sheet.
- Updated the Home Pulse tile subtitle to `"Share how it's going"` with a `"Due"` badge while any pulse is open.
- Replaced manual pulse selectors, `day_15`, and pulse tables with automatic Pulse 1–4 scheduling (`opens_at = due_date - 1`), 1-day-early/due/+2-day plain alerts, `"All good"` / `"Talk to Buddy"`, optional text + 60s voice note (`note_text`, `audio_ref`, `audio_seconds`, `delivered_to`), skippable respect follow-up, short-date timeline, and Buddy's separate `"My recruit"` check-in.
- Updated the Account menu to show the holder's name + `"Sign out"` on top and `"Select Language"` below (plain text only, no icons/emoji).
