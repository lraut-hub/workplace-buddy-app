import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, setConfig } from './db.mjs';
import { hashPin } from './auth.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function seedDatabase(db) {
  const now = new Date().toISOString();
  const daysAgo = (d) => new Date(Date.now() - d * 86400 * 1000).toISOString().slice(0, 10);

  // Config (not hardcoded)
  setConfig(db, 'buddy_capacity_cap', 2);
  setConfig(db, 'buddy_min_tenure_days', 90);
  setConfig(db, 'reassign_after_hours', 48);
  setConfig(db, 'supported_languages', ['en', 'hi', 'mr', 'bho', 'ta', 'te', 'bn', 'kn', 'gu', 'ml', 'or', 'pa', 'ur', 'as']);
  setConfig(db, 'match_weights', {
    same_site: 100,
    same_shift_or_block: 30,
    same_language: 40,
    same_home_state: 20,
    same_home_district: 15,
    low_load_bonus: 10
  });
  setConfig(db, 'pulse_offsets', {
    day_7: 7,
    payday_minus_3: -3,
    payday_plus_3: 3,
    day_30: 30
  });

  // SiteGuidePackages (2 sites x languages including default English)
  const guidePackages = [
    {
      id: 'sg_mum_en_v1',
      site_id: 'SITE_MUM_01',
      site_name: 'Warehouse A',
      language: 'en',
      version: 1,
      living_space_details: JSON.stringify({
        room_type: 'Shared rooms · ₹2,500/mo for meals',
        mess_terms: 'Optional mess deducted from salary',
        commute: '10 min walk from camp to site'
      }),
      shift_details: JSON.stringify({
        hours: '8-hour shifts + overtime',
        overtime: 'Standard hourly overtime when required',
        tasks: 'Gate entry register, bag check, night patrol'
      }),
      pay_bands_json: JSON.stringify({
        fresher: { min: 13500, max: 15000, note: 'First month may be pro-rata based on joining date' },
        '1_3_yrs': { min: 15500, max: 17500, note: 'Confirmed after experience check' },
        '3_plus_yrs': { min: 18000, max: 20500, note: 'Senior grade' }
      }),
      deduction_rules_json: JSON.stringify([
        { code: 'PF', label: 'PF (Provident Fund)', rule: '12% of basic pay' },
        { code: 'ESIC', label: 'ESIC (Health Insurance)', rule: '0.75% of gross pay' },
        { code: 'MESS', label: 'Mess / Meals', rule: '₹2,500/month (if opted)' },
        { code: 'UNIFORM', label: 'Uniform Deposit', rule: '₹500 x first 2 months (refundable)' }
      ]),
      first_month_checklist_json: JSON.stringify([
        'Day 1: Document check, room & buddy call',
        'Day 7: First check-in (room, mess & shift)',
        'Payday -3: Estimated payslip preview',
        'Payday +3: Verify bank credit & net pay'
      ]),
      audio_assets_json: JSON.stringify({
        guide_intro: '/audio/mum_en_intro.mp3',
        pay_rules: '/audio/mum_en_pay.mp3'
      })
    },
    // Mumbai Site (Hindi)
    {
      id: 'sg_mum_hi_v1',
      site_id: 'SITE_MUM_01',
      site_name: 'Andheri Logistics & Security Hub (Mumbai)',
      language: 'hi',
      version: 1,
      living_space_details: JSON.stringify({
        room_type: '6-बेड साझा कमरा (लॉकर और पंखा)',
        mess_terms: 'मेस उपलब्ध: ₹2,200/माह वेतन से कटौती (दोपहर + रात का खाना)',
        commute: 'कैंप से साइट 10 मिनट पैदल दूरी पर'
      }),
      shift_details: JSON.stringify({
        hours: '8 घंटे शिफ्ट + 1 घंटे ब्रेक (रोटेशनल)',
        overtime: 'ओवरटाइम साइट ज़रूरत पर, डबल दर नहीं (सामान्य प्रति घंटा दर)',
        tasks: 'गेट एंट्री रजिस्टर, बैग जांच, रात्रि गश्त'
      }),
      pay_bands_json: JSON.stringify({
        fresher: { min: 13500, max: 15000, note: 'पहले महीने में प्रो-राटा व ट्रेनिंग के कारण कम हो सकता है' },
        '1_3_yrs': { min: 15500, max: 17500, note: 'अनुभव प्रमाण के बाद तय होगा' },
        '3_plus_yrs': { min: 18000, max: 20500, note: 'वरिष्ठ गार्ड ग्रेड' }
      }),
      deduction_rules_json: JSON.stringify([
        { code: 'PF', label: 'PF (भविष्य निधि)', rule: 'मूल वेतन का 12%' },
        { code: 'ESIC', label: 'ESIC (स्वास्थ्य बीमा)', rule: 'सकल वेतन का 0.75%' },
        { code: 'MESS', label: 'मेस / खाना', rule: '₹2,200/माह (यदि चुना गया)' },
        { code: 'UNIFORM', label: 'यूनिफॉर्म सिक्योरिटी', rule: '₹500 x पहले 2 महीने (वापसी योग्य)' }
      ]),
      first_month_checklist_json: JSON.stringify([
        'दिन 1: दस्तावेज़ जांच, कमरा आवंटन और बडी कॉल',
        'दिन 7: पहला चेक-इन (कमरा, खाना और शिफ्ट जांच)',
        'सैलरी से 3 दिन पहले: अनुमानित सैलरी स्लिप देखें',
        'सैलरी के 3 दिन बाद: खाते में आए वेतन का मिलान करें'
      ]),
      audio_assets_json: JSON.stringify({
        guide_intro: '/audio/mum_hi_intro.mp3',
        pay_rules: '/audio/mum_hi_pay.mp3'
      })
    },
    {
      id: 'sg_mum_mr_v1',
      site_id: 'SITE_MUM_01',
      site_name: 'अंधेरी लॉजिस्टिक्स आणि सिक्युरिटी हब (मुंबई)',
      language: 'mr',
      version: 1,
      living_space_details: JSON.stringify({
        room_type: '६-बेड शेअर्ड खोली (लॉकर आणि पंखा)',
        mess_terms: 'मेस उपलब्ध: ₹२,२००/महिना पगारातून कपात (दुपार + रात्रीचे जेवण)',
        commute: 'खोलीपासून साइट १० मिनिटे चालत'
      }),
      shift_details: JSON.stringify({
        hours: '८ तास शिफ्ट + १ तास ब्रेक',
        overtime: 'गरजेनुसार ओव्हरटाइम, सामान्य तासाच्या दराने',
        tasks: 'गेट नोंदणी, बॅग तपासणी, रात्र गस्त'
      }),
      pay_bands_json: JSON.stringify({
        fresher: { min: 13500, max: 15000, note: 'पहिल्या महिन्यात दिवसांनुसार पगार कमी असू शकतो' },
        '1_3_yrs': { min: 15500, max: 17500, note: 'अनुभवानुसार निश्चित होईल' },
        '3_plus_yrs': { min: 18000, max: 20500, note: 'वरिष्ठ सुरक्षा रक्षक' }
      }),
      deduction_rules_json: JSON.stringify([
        { code: 'PF', label: 'PF कपात', rule: 'मूळ पगाराच्या १२%' },
        { code: 'ESIC', label: 'ESIC आरोग्य विमा', rule: 'एकूण पगाराच्या ०.७५%' },
        { code: 'MESS', label: 'मेस / जेवण', rule: '₹२,२००/महिना (ऐच्छिक)' },
        { code: 'UNIFORM', label: 'गणवेश ठेव', rule: '₹५०० x पहिले २ महिने' }
      ]),
      first_month_checklist_json: JSON.stringify([
        'दिवस १: कागदपत्रे, खोली आणि बडी कॉल',
        'दिवस ७: पहिली तपासणी (खोली, जेवण, शिफ्ट)',
        'पगाराच्या ३ दिवस आधी: अंदाजे पगार स्लिप पहा',
        'पगाराच्या ३ दिवसांनंतर: बँक खात्यात पगार तपासा'
      ]),
      audio_assets_json: JSON.stringify({
        guide_intro: '/audio/mum_mr_intro.mp3',
        pay_rules: '/audio/mum_mr_pay.mp3'
      })
    },
    {
      id: 'sg_mum_bho_v1',
      site_id: 'SITE_MUM_01',
      site_name: 'अंधेरी लॉजिस्टिक्स आ सिक्योरिटी हब (मुंबई)',
      language: 'bho',
      version: 1,
      living_space_details: JSON.stringify({
        room_type: '6-बेड वाला साझा कमरा (लॉकर आ पंखा बा)',
        mess_terms: 'मेस के सुविधा: ₹2,200/महीना तनखाह से कटी (दुपहरिया + रात के खाना)',
        commute: 'कमरा से काम के जगह 10 मिनट पैदल'
      }),
      shift_details: JSON.stringify({
        hours: '8 घंटा ड्यूटी + 1 घंटा आराम',
        overtime: 'जरूरत पर ओवरटाइम, सामान्य घंटा के हिसाब से पैसा',
        tasks: 'गेट पर एंट्री लिखल, झोला जांच, रात में गश्त'
      }),
      pay_bands_json: JSON.stringify({
        fresher: { min: 13500, max: 15000, note: 'पहिलका महीना में कम दिन भइला से तनखाह कम हो सकेला' },
        '1_3_yrs': { min: 15500, max: 17500, note: 'अनुभव देख के पक्का होई' },
        '3_plus_yrs': { min: 18000, max: 20500, note: 'सीनियर गार्ड ग्रेड' }
      }),
      deduction_rules_json: JSON.stringify([
        { code: 'PF', label: 'PF कटौती', rule: 'मूल तनखाह के 12%' },
        { code: 'ESIC', label: 'ESIC बीमा', rule: 'कुल तनखाह के 0.75%' },
        { code: 'MESS', label: 'मेस / खाना', rule: '₹2,200/महीना (अगर लीं त)' },
        { code: 'UNIFORM', label: 'वर्दी जमा', rule: '₹500 x पहिलका 2 महीना' }
      ]),
      first_month_checklist_json: JSON.stringify([
        'दिन 1: कागज जांच, कमरा आ बडी से बात',
        'दिन 7: पहिलका हाल-चाल (कमरा, खाना, ड्यूटी)',
        'तनखाह से 3 दिन पहिले: अनुमानित स्लिप देखीं',
        'तनखाह के 3 दिन बाद: खाता में आइल पैसा मिलाईं'
      ]),
      audio_assets_json: JSON.stringify({
        guide_intro: '/audio/mum_bho_intro.mp3',
        pay_rules: '/audio/mum_bho_pay.mp3'
      })
    },
    // Bengaluru Site
    {
      id: 'sg_blr_hi_v1',
      site_id: 'SITE_BLR_02',
      site_name: 'Whitefield E-Com Warehouse (Bengaluru)',
      language: 'hi',
      version: 1,
      living_space_details: JSON.stringify({
        room_type: '4-बेड हॉस्टल रूम (गीज़र और वाई-फाई)',
        mess_terms: 'कैंटीन: ₹2,500/माह (नाश्ता + रात का खाना)',
        commute: 'कंपनी बस पिकअप (15 मिनट)'
      }),
      shift_details: JSON.stringify({
        hours: '9 घंटे शिफ्ट (1 घंटे लंच)',
        overtime: 'पीक सेल के दिनों में उपलब्ध',
        tasks: 'पार्सल स्कैनिंग, रैक स्टैकिंग, पैकिंग'
      }),
      pay_bands_json: JSON.stringify({
        fresher: { min: 14500, max: 16000, note: 'पहले महीने प्रो-राटा लागू' },
        '1_3_yrs': { min: 16500, max: 18500, note: 'स्कैनर अनुभव पर' },
        '3_plus_yrs': { min: 19000, max: 21500, note: 'टीम लीड सहायक' }
      }),
      deduction_rules_json: JSON.stringify([
        { code: 'PF', label: 'PF', rule: '12% मूल वेतन' },
        { code: 'ESIC', label: 'ESIC', rule: '0.75% सकल वेतन' },
        { code: 'MESS', label: 'कैंटीन', rule: '₹2,500/माह' }
      ]),
      first_month_checklist_json: JSON.stringify([
        'दिन 1: सेफ्टी शूज, हॉस्टल और बडी कॉल',
        'दिन 7: शिफ्ट व कैंटीन फीडबैक',
        'सैलरी -3 दिन: अनुमानित स्लिप',
        'सैलरी +3 दिन: वेतन पुष्टि'
      ]),
      audio_assets_json: JSON.stringify({
        guide_intro: '/audio/blr_hi_intro.mp3',
        pay_rules: '/audio/blr_hi_pay.mp3'
      })
    }
  ];

  const defaultPayFormulaLines = JSON.stringify([
    { code: 'BASIC_DA', group: 'earnings', icon: '💼', label: 'Basic + DA', desc: 'Fixed monthly base. PF is worked out on it' },
    { code: 'ALLOWANCES', group: 'earnings', icon: '🏷️', label: 'Allowances', desc: 'Housing, conveyance, or special allowance set in offer' },
    { code: 'OVERTIME', group: 'earnings', icon: '⏱️', label: 'Overtime', desc: 'Hours beyond the shift, at the overtime rate' },
    { code: 'INCENTIVE', group: 'earnings', icon: '⭐', label: 'Attendance incentive', desc: 'Only if included in your offer' },
    { code: 'PF', group: 'deductions', icon: '🏦', label: 'Employee PF', desc: '12% of PF wages (wage ceiling ₹25,000/month)' },
    { code: 'ESIC', group: 'deductions', icon: '🏥', label: 'Employee ESIC', desc: '0.75% of gross wages (if gross ₹21,000 or less)' },
    { code: 'PT', group: 'deductions', icon: '🏛️', label: 'Professional tax', desc: 'State tax rule where applicable' },
    { code: 'MESS', group: 'deductions', icon: '🍛', label: 'Food (mess)', desc: 'Only if you take the company mess' },
    { code: 'ROOM', group: 'deductions', icon: '🛏️', label: 'Room charge', desc: 'Only if the site charges for the company room' },
    { code: 'RECOVERY', group: 'deductions', icon: '🪪', label: 'Uniform, ID or advance', desc: 'Only if issued, shown as a recovery' }
  ]);

  db.prepare(`
    INSERT INTO StatutoryConfig (
      id, pf_rate, pf_wage_ceiling, esic_rate, esic_ceiling, esic_daily_wage_exempt,
      professional_tax_slabs_json, effective_date, verified_at, verified_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      pf_rate = excluded.pf_rate,
      pf_wage_ceiling = excluded.pf_wage_ceiling,
      esic_rate = excluded.esic_rate,
      esic_ceiling = excluded.esic_ceiling,
      esic_daily_wage_exempt = excluded.esic_daily_wage_exempt,
      professional_tax_slabs_json = excluded.professional_tax_slabs_json,
      verified_at = excluded.verified_at,
      verified_by = excluded.verified_by
  `).run(
    'stat_dec_2026',
    0.12,
    25000,
    0.0075,
    21000,
    176,
    JSON.stringify({
      Maharashtra: { men: [{ min: 7501, max: 10000, tax: 175 }, { min: 10001, max: 999999, tax: 200, feb_tax: 300 }], women_exempt_upto: 25000 },
      Karnataka: { flat: 200, min_gross: 25000 },
      Bihar: { flat: 0 }
    }),
    '2026-09-17',
    '2026-12-12',
    'Central Payroll Team'
  );

  const insertGuide = db.prepare(`
    INSERT INTO SiteGuidePackage (
      id, site_id, site_name, language, version, last_verified_at, verified_by,
      living_space_details, living_photos_json, shift_details, pay_bands_json,
      pay_formula_lines_json, deduction_rules_json, first_month_checklist_json, audio_assets_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(site_id, language, version) DO UPDATE SET
      site_name = excluded.site_name,
      verified_by = excluded.verified_by,
      living_space_details = excluded.living_space_details,
      living_photos_json = excluded.living_photos_json,
      shift_details = excluded.shift_details,
      pay_bands_json = excluded.pay_bands_json,
      pay_formula_lines_json = excluded.pay_formula_lines_json,
      deduction_rules_json = excluded.deduction_rules_json,
      first_month_checklist_json = excluded.first_month_checklist_json
  `);

  for (const g of guidePackages) {
    insertGuide.run(
      g.id,
      g.site_id,
      g.site_name,
      g.language,
      g.version,
      now,
      'Central Ops · Site Admin',
      g.living_space_details,
      '[]',
      g.shift_details,
      g.pay_bands_json,
      defaultPayFormulaLines,
      g.deduction_rules_json,
      g.first_month_checklist_json,
      g.audio_assets_json
    );
  }

  // Seed Workers (Amar, Eligible Buddies, Recruiter, Central HR)
  const workers = [
    {
      id: 'wrk_amar_01',
      name: 'Amar Kumar',
      phone: '9876543210',
      pin: '1234',
      preferred_language: 'en',
      site_id: 'SITE_MUM_01',
      role_type: 'security_guard',
      experience_band: 'fresher',
      is_first_time_migrant: 1,
      referral_type: 'solo',
      home_state: 'Bihar',
      home_district: 'Siwan',
      needs_accommodation: 1,
      night_shift_ok: 1,
      shift_block: 'day',
      accommodation_block: 'block_a',
      tenure_start_date: daysAgo(1),
      is_buddy_eligible: 0,
      onboarding_status: 'pre_offer',
      user_role: 'worker'
    },
    {
      id: 'wrk_buddy_ramesh',
      name: 'Ramesh Yadav',
      phone: '9876500001',
      pin: '1111',
      preferred_language: 'bho',
      site_id: 'SITE_MUM_01',
      role_type: 'security_guard',
      experience_band: '1_3_yrs',
      is_first_time_migrant: 0,
      referral_type: 'referred',
      home_state: 'Bihar',
      home_district: 'Gopalganj',
      needs_accommodation: 1,
      night_shift_ok: 1,
      shift_block: 'day',
      accommodation_block: 'block_a',
      tenure_start_date: daysAgo(180),
      is_buddy_eligible: 1,
      onboarding_status: 'active',
      user_role: 'buddy'
    },
    {
      id: 'wrk_buddy_suresh',
      name: 'Suresh Patil',
      phone: '9876500002',
      pin: '2222',
      preferred_language: 'mr',
      site_id: 'SITE_MUM_01',
      role_type: 'security_guard',
      experience_band: '3_plus_yrs',
      is_first_time_migrant: 0,
      referral_type: 'solo',
      home_state: 'Maharashtra',
      home_district: 'Satara',
      needs_accommodation: 1,
      night_shift_ok: 1,
      shift_block: 'night',
      accommodation_block: 'block_b',
      tenure_start_date: daysAgo(240),
      is_buddy_eligible: 1,
      onboarding_status: 'active',
      user_role: 'buddy'
    },
    {
      id: 'wrk_buddy_vikas',
      name: 'Vikas Sharma',
      phone: '9876500003',
      pin: '3333',
      preferred_language: 'hi',
      site_id: 'SITE_BLR_02',
      role_type: 'warehouse_helper',
      experience_band: '1_3_yrs',
      is_first_time_migrant: 0,
      referral_type: 'referred',
      home_state: 'Uttar Pradesh',
      home_district: 'Varanasi',
      needs_accommodation: 1,
      night_shift_ok: 1,
      shift_block: 'day',
      accommodation_block: 'hostel_1',
      tenure_start_date: daysAgo(150),
      is_buddy_eligible: 1,
      onboarding_status: 'active',
      user_role: 'buddy'
    },
    {
      id: 'wrk_recruiter_01',
      name: 'Priya Desk Recruiter',
      phone: '9000000001',
      pin: '9999',
      preferred_language: 'hi',
      site_id: 'SITE_MUM_01',
      role_type: 'recruiter',
      experience_band: '3_plus_yrs',
      is_first_time_migrant: 0,
      referral_type: 'referred',
      home_state: 'Maharashtra',
      home_district: 'Mumbai',
      needs_accommodation: 0,
      night_shift_ok: 0,
      shift_block: 'day',
      accommodation_block: 'none',
      tenure_start_date: daysAgo(365),
      is_buddy_eligible: 0,
      onboarding_status: 'active',
      user_role: 'recruiter'
    },
    {
      id: 'wrk_hr_01',
      name: 'Central HR Ops',
      phone: '9000000002',
      pin: '0000',
      preferred_language: 'hi',
      site_id: 'SITE_MUM_01',
      role_type: 'central_hr',
      experience_band: '3_plus_yrs',
      is_first_time_migrant: 0,
      referral_type: 'referred',
      home_state: 'Maharashtra',
      home_district: 'Mumbai',
      needs_accommodation: 0,
      night_shift_ok: 0,
      shift_block: 'day',
      accommodation_block: 'none',
      tenure_start_date: daysAgo(400),
      is_buddy_eligible: 0,
      onboarding_status: 'active',
      user_role: 'hr'
    }
  ];

  const insertWorker = db.prepare(`
    INSERT OR IGNORE INTO WorkerProfile (
      id, name, phone, pin_hash, preferred_language, site_id, role_type,
      experience_band, is_first_time_migrant, referral_type, home_state,
      home_district, needs_accommodation, night_shift_ok, shift_block,
      accommodation_block, tenure_start_date, is_buddy_eligible,
      onboarding_status, user_role, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const w of workers) {
    insertWorker.run(
      w.id,
      w.name,
      w.phone,
      hashPin(w.pin),
      w.preferred_language,
      w.site_id,
      w.role_type,
      w.experience_band,
      w.is_first_time_migrant,
      w.referral_type,
      w.home_state,
      w.home_district,
      w.needs_accommodation,
      w.night_shift_ok,
      w.shift_block,
      w.accommodation_block,
      w.tenure_start_date,
      w.is_buddy_eligible,
      w.onboarding_status,
      w.user_role,
      now
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dataDir = path.join(__dirname, '..', 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const db = createDb();
  seedDatabase(db);
  console.log('Seed completed successfully.');
  db.close();
}
