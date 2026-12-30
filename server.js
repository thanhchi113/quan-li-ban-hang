'use strict';

const http = require('node:http');
const tls = require('node:tls');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');
let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  // Optional on older Node runtimes
}
const {
  ACCOUNTS_SHEET_NAME,
  REFUNDS_SHEET_NAME,
  MATERIALS_SHEET_NAME,
  todayVN,
  parseSheetRows,
  buildBatchRowWrite,
  buildReminderPlans,
  sanitizeBrowserProfileLabel,
  extractValidOrderPhone,
  inferServiceFromLoginUrl,
  mergeDiscoveredAccounts,
  buildAccountsSheetOps,
  buildRefundsSheetOps,
  buildMaterialsSheetOps,
  mergeUnifiedService,
  mergeUnifiedTier,
  dedupeFamilyMemberLines,
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
} = require('./lib');

const SPREADSHEET_ID = '1t1WTrgrfVv_WbUG-Zl2ORwwjGWzgV0XodD9WnNvp8ZE';
const SHEET_RANGE = "'Trang tính1'!A1:P1000";
const OWNER_EMAIL = 'badaoqn132@gmail.com';
const DEFAULT_INITIAL_PASSWORD = process.env.INITIAL_PASSWORD || 'badao132';
const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '127.0.0.1';

const SYNC_FILE = path.join(__dirname, 'synced-reminders.json');
const AUTH_FILE = path.join(__dirname, 'auth-config.json');
const PUBLIC_URL_FILE = path.join(__dirname, 'public-url.txt');
const LOCAL_ACCOUNTS_VAULT_FILE = path.join(__dirname, 'kho-tai-khoan-2fa-local.json');
const INDEX_FILE = fs.existsSync(path.join(__dirname, 'index.html'))
  ? path.join(__dirname, 'index.html')
  : path.join(__dirname, 'public', 'index.html');

function resolveCliBinary(toolName) {
  const appData = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
  const binDir = path.join(appData, 'plugin_data', toolName, 'bin');
  if (fs.existsSync(binDir)) {
    const exes = fs
      .readdirSync(binDir)
      .filter((f) => f.startsWith(`${toolName}-`) && f.endsWith('.exe'))
      .sort()
      .reverse();
    if (exes.length > 0) return path.join(binDir, exes[0]);
  }
  return path.join(appData, 'bin', `${toolName}.cmd`);
}

const GSHEETS_BIN = resolveCliBinary('gsheets');
const GCALENDAR_BIN = resolveCliBinary('gcalendar');

function runCli(bin, args) {
  return new Promise((resolve, reject) => {
    const isCmd = bin.toLowerCase().endsWith('.cmd');
    execFile(
      bin,
      args,
      { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, shell: isCmd, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          return reject(new Error((stderr || stdout || err.message || 'CLI error').trim()));
        }
        resolve(stdout);
      }
    );
  });
}

function loadAuthConfig() {
  try {
    if (fs.existsSync(AUTH_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
      if (parsed && parsed.hash && parsed.salt && parsed.sessionSecret) return parsed;
    }
  } catch {
    // Recreate below if corrupted
  }
  const { salt, hash } = hashPassword(DEFAULT_INITIAL_PASSWORD);
  const initial = {
    ownerEmail: OWNER_EMAIL,
    salt,
    hash,
    sessionSecret: crypto.randomBytes(32).toString('hex'),
    gmailAppPassword: process.env.GMAIL_APP_PASSWORD || '',
    updatedAt: new Date().toISOString(),
  };
  saveAuthConfig(initial);
  return initial;
}

function saveAuthConfig(cfg) {
  const tmp = `${AUTH_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, AUTH_FILE);
}

const GZIP_MAGIC = Buffer.from([0x1f, 0x8b, 0x08]);
const FAMILY_CACHE_MARKER = Buffer.from('lh3.googleusercontent.com');
const CACHE_F_FILE_MAX_BYTES = 32 * 1024;
const CACHE_DATA_FILE_MAX_BYTES = 64 * 1024 * 1024;

function readFileShareSafe(filePath, maxBytes = CACHE_DATA_FILE_MAX_BYTES) {
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size <= 0 || st.size > maxBytes) return null;
    return fs.readFileSync(filePath);
  } catch {
    return null;
  }
}

function openSqliteReadOnlySafe(dbPath) {
  if (!DatabaseSync || !fs.existsSync(dbPath)) return null;
  const toUri = (p) => `file:${p.replace(/\\/g, '/')}?immutable=1`;
  try {
    const db = new DatabaseSync(toUri(dbPath), { readOnly: true });
    return { db, cleanup: () => { try { db.close(); } catch {} } };
  } catch {
    try {
      const buf = fs.readFileSync(dbPath);
      const tmp = path.join(os.tmpdir(), `qlbh_sqlite_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2)}.db`);
      fs.writeFileSync(tmp, buf);
      const db = new DatabaseSync(toUri(tmp), { readOnly: true });
      return {
        db,
        cleanup: () => {
          try { db.close(); } catch {}
          try { fs.unlinkSync(tmp); } catch {}
        },
      };
    } catch {
      return null;
    }
  }
}

function inflateGzipMemberAt(buf, pos) {
  if (pos + 10 >= buf.length) return null;
  const flg = buf[pos + 3];
  const xfl = buf[pos + 8];
  const osb = buf[pos + 9];
  if ((flg & 0xe0) !== 0) return null;
  if ((xfl !== 0 && xfl !== 2 && xfl !== 4) || (osb > 13 && osb !== 255)) return null;
  let off = pos + 10;
  if (flg & 0x04) {
    if (off + 2 > buf.length) return null;
    off += 2 + buf.readUInt16LE(off);
  }
  if (flg & 0x08) {
    while (off < buf.length && buf[off] !== 0) off += 1;
    off += 1;
  }
  if (flg & 0x10) {
    while (off < buf.length && buf[off] !== 0) off += 1;
    off += 1;
  }
  if (flg & 0x02) off += 2;
  if (off >= buf.length) return null;
  try {
    return zlib.inflateRawSync(buf.subarray(off, Math.min(buf.length, off + 98304)), {
      maxOutputLength: 524288,
      finishFlush: zlib.constants.Z_SYNC_FLUSH,
    });
  } catch {
    return null;
  }
}

function parseFamilyCacheProtobuf(payloadBuf) {
  const entries = [];
  const emailByteRe = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,10}$/;
  for (let i = 0; i < payloadBuf.length - 8; i++) {
    if (payloadBuf[i] !== 0x22) continue;
    const eLen = payloadBuf[i + 1];
    if (eLen < 5 || eLen > 0x45 || i + 2 + eLen + 2 >= payloadBuf.length) continue;
    if (payloadBuf[i + 2 + eLen] !== 0x2a) continue;
    const email = payloadBuf.subarray(i + 2, i + 2 + eLen).toString('utf8');
    if (!emailByteRe.test(email)) continue;

    let pos = i + 2 + eLen + 1;
    const lLen = payloadBuf[pos];
    pos += 1;
    if (lLen < 1 || lLen > 0x40 || pos + lLen > payloadBuf.length) continue;
    const lastName = payloadBuf.subarray(pos, pos + lLen).toString('utf8').trim();
    pos += lLen;

    let firstName = '';
    if (pos + 2 < payloadBuf.length && payloadBuf[pos] === 0x32) {
      const fLen = payloadBuf[pos + 1];
      if (fLen >= 1 && fLen <= 0x40 && pos + 2 + fLen <= payloadBuf.length) {
        firstName = payloadBuf.subarray(pos + 2, pos + 2 + fLen).toString('utf8').trim();
      }
    }
    const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
    const tail = payloadBuf.subarray(pos, Math.min(payloadBuf.length, pos + 200)).toString('utf8').toLowerCase();
    let role = 'MEMBER';
    if (tail.includes('quản lý gia đình') || tail.includes('family manager')) role = 'MANAGER';
    else if (tail.includes('lời mời') || tail.includes('invitation') || tail.includes('đang chờ') || tail.includes('pending')) {
      role = 'INVITED';
    }
    entries.push({ email: email.trim(), name: fullName, role });
  }
  return entries;
}

function scanProfileFamilyCache(profileDir) {
  const cacheDir = path.join(profileDir, 'Cache', 'Cache_Data');
  if (!fs.existsSync(cacheDir)) return [];
  let files = [];
  try {
    files = fs.readdirSync(cacheDir);
  } catch {
    return [];
  }

  const targets = [];
  for (const name of files) {
    let maxBytes = 0;
    if (name === 'data_1' || name === 'data_2' || name === 'data_3') {
      maxBytes = CACHE_DATA_FILE_MAX_BYTES;
    } else if (/^f_[0-9a-f]+$/i.test(name)) {
      maxBytes = CACHE_F_FILE_MAX_BYTES;
    } else {
      continue;
    }
    const filePath = path.join(cacheDir, name);
    try {
      const st = fs.statSync(filePath);
      if (!st.isFile() || st.size <= 0 || st.size > maxBytes) continue;
      targets.push({ filePath, maxBytes, mtimeMs: st.mtimeMs });
    } catch {
      // ignore stat errors
    }
  }

  targets.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const fallbackByEmail = new Map();
  const upsertEntry = (map, entry) => {
    const key = entry.email.toLowerCase();
    const prev = map.get(key);
    if (!prev || (prev.role === 'MEMBER' && entry.role !== 'MEMBER') || entry.name.length > prev.name.length) {
      map.set(key, entry);
    }
  };

  for (const { filePath, maxBytes } of targets) {
    const buf = readFileShareSafe(filePath, maxBytes);
    if (!buf) continue;
    let freshestCompleteInFile = null;
    let idx = 0;
    while (idx >= 0 && idx < buf.length - 10) {
      idx = buf.indexOf(GZIP_MAGIC, idx);
      if (idx === -1) break;
      const inflated = inflateGzipMemberAt(buf, idx);
      if (inflated && inflated.includes(FAMILY_CACHE_MARKER)) {
        const parsed = parseFamilyCacheProtobuf(inflated);
        if (parsed.length > 0) {
          const blockByEmail = new Map();
          for (const entry of parsed) {
            upsertEntry(blockByEmail, entry);
            upsertEntry(fallbackByEmail, entry);
          }
          const blockEntries = [...blockByEmail.values()];
          if (blockEntries.some((e) => e.role === 'MANAGER')) {
            freshestCompleteInFile = blockEntries;
          }
        }
      }
      idx += 3;
    }
    if (freshestCompleteInFile) {
      return freshestCompleteInFile;
    }
  }
  return [...fallbackByEmail.values()];
}

function extractHistoryFamilyAndHints(historyPath) {
  const res = {
    memberGaiaIds: [],
    removedGaiaIds: new Set(),
    hasGoogleOne: false,
    hasGemini: false,
    isFamilyManager: false,
    hasPasskeyUrl: false,
    tierHint: '',
  };
  const conn = openSqliteReadOnlySafe(historyPath);
  if (!conn) return res;
  try {
    const rows = conn.db
      .prepare(
        "SELECT url, title FROM urls WHERE url LIKE '%myaccount.google.com%' OR url LIKE '%one.google.com%' OR url LIKE '%gemini.google.com%' OR url LIKE '%accounts.google.com%challenge/pk%'"
      )
      .all();
    const memberSet = new Set();
    for (const r of rows) {
      const url = String(r.url || '');
      const title = String(r.title || '');
      const mMem = url.match(/family\/member\/g\/(\d+)/i);
      if (mMem) memberSet.add(mMem[1]);
      const mRem = url.match(/family\/remove\/g\/(\d+)/i);
      if (mRem) res.removedGaiaIds.add(mRem[1]);
      if (/family\/(create|invitemembers)/i.test(url)) res.isFamilyManager = true;
      if (/one\.google\.com/i.test(url)) res.hasGoogleOne = true;
      if (/gemini\.google\.com/i.test(url)) res.hasGemini = true;
      if (/signinoptions\/passkeys|challenge\/pk/i.test(url)) res.hasPasskeyUrl = true;
      if (/ultra/i.test(title) || /ultra/i.test(url)) res.tierHint = mergeUnifiedTier(res.tierHint, 'Google AI Ultra');
      else if (/5tb/i.test(title)) res.tierHint = mergeUnifiedTier(res.tierHint, 'Google AI Pro (5TB)');
      else if (/google ai pro|ai premium/i.test(title)) res.tierHint = mergeUnifiedTier(res.tierHint, 'Google AI Pro');
      else if (/google ai plus/i.test(title)) res.tierHint = mergeUnifiedTier(res.tierHint, 'Google AI Plus');
    }
    res.memberGaiaIds = [...memberSet].filter((id) => !res.removedGaiaIds.has(id));
  } catch {
    // ignore locked or malformed History
  } finally {
    conn.cleanup();
  }
  return res;
}

function formatFamilyMemberEntry(email, name = '', role = 'MEMBER') {
  const cleanEmail = String(email || '').trim();
  const cleanName = String(name || '').trim();
  const base = cleanName && cleanName.toLowerCase() !== cleanEmail.toLowerCase()
    ? `${cleanName} (${cleanEmail})`
    : cleanEmail;
  if (role === 'MANAGER') return `${base} (Quản lý)`;
  if (role === 'INVITED') return `${base} (Chờ lời mời)`;
  return base;
}

const VALID_EMAIL_RE = /^[a-zA-Z0-9._%+-]{2,64}@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,15}$/;
const RECOVERY_EMAIL_RE = /^[a-zA-Z0-9._%+-]{2,64}@(gmail\.com|yahoo\.[a-z.]+|outlook\.[a-z.]+|hotmail\.[a-z.]+|icloud\.com|live\.[a-z.]+|[a-z0-9.-]+\.edu\.vn)$/i;
const profileScanCache = new Map();

function buildProfileScanSignature(profileDir) {
  const relFiles = [
    'Preferences',
    'History',
    'Web Data',
    'Login Data',
    'Login Data For Account',
    'passkey_enclave_state',
    path.join('Cache', 'Cache_Data'),
    path.join('Cache', 'Cache_Data', 'data_1'),
    path.join('Cache', 'Cache_Data', 'data_2'),
    path.join('Cache', 'Cache_Data', 'data_3'),
  ];
  const parts = [];
  for (const rel of relFiles) {
    try {
      const st = fs.statSync(path.join(profileDir, rel));
      parts.push(`${st.size}:${Math.trunc(st.mtimeMs)}`);
    } catch {
      parts.push('0');
    }
  }
  return parts.join('|');
}

function extractProfileWebDataContacts(webDataPath, excludedEmailsLowerSet = new Set()) {
  const res = { phone: '', recoveryEmail: '' };
  const conn = openSqliteReadOnlySafe(webDataPath);
  if (!conn) return res;
  try {
    const queries = [
      "SELECT value FROM address_type_tokens WHERE trim(value) != ''",
      "SELECT value FROM autofill WHERE trim(value) != ''",
      "SELECT number AS value FROM autofill_profile_phones WHERE trim(number) != ''",
    ];
    for (const sql of queries) {
      let rows = [];
      try {
        rows = conn.db.prepare(sql).all();
      } catch {
        continue;
      }
      for (const r of rows) {
        const val = String(r?.value || '').trim();
        if (!val) continue;
        if (!res.phone) {
          const validPhone = extractValidOrderPhone(val);
          if (validPhone) res.phone = validPhone;
        }
        if (!res.recoveryEmail && RECOVERY_EMAIL_RE.test(val) && !excludedEmailsLowerSet.has(val.toLowerCase())) {
          res.recoveryEmail = val;
        }
        if (res.phone && res.recoveryEmail) break;
      }
      if (res.phone && res.recoveryEmail) break;
    }
  } finally {
    conn.cleanup();
  }
  return res;
}

function extractProfileSavedServiceLogins(profileDir) {
  const byEmail = new Map();
  for (const fileName of ['Login Data', 'Login Data For Account']) {
    const dbPath = path.join(profileDir, fileName);
    const conn = openSqliteReadOnlySafe(dbPath);
    if (!conn) continue;
    try {
      const rows = conn.db
        .prepare("SELECT origin_url, action_url, signon_realm, username_value FROM logins WHERE blacklisted_by_user = 0 AND trim(username_value) != ''")
        .all();
      for (const r of rows) {
        const username = String(r?.username_value || '').trim();
        if (!VALID_EMAIL_RE.test(username)) continue;
        const svc = inferServiceFromLoginUrl(r.origin_url || r.signon_realm || r.action_url);
        if (!svc) continue;
        const key = username.toLowerCase();
        const prev = byEmail.get(key);
        if (!prev) {
          byEmail.set(key, { email: username, service: svc });
        } else {
          prev.service = mergeUnifiedService(prev.service, svc);
        }
      }
    } catch {
      // ignore corrupted Login Data schema
    } finally {
      conn.cleanup();
    }
  }
  return [...byEmail.values()];
}

function extractSingleProfileRaw(browser, userDataDir, dir, info = {}) {
  const profileDir = path.join(userDataDir, dir);
  const sig = buildProfileScanSignature(profileDir);
  const cacheKey = `${browser}:${dir}`;
  const cached = profileScanCache.get(cacheKey);
  if (cached && cached.sig === sig) {
    return cached.data;
  }

  let primaryEmail = String(info.user_name || '').trim();
  let gaiaId = String(info.gaia_id || '').trim();
  const secondaryAccounts = [];
  const localGaiaEntries = [];

  try {
    const prefPath = path.join(profileDir, 'Preferences');
    if (fs.existsSync(prefPath)) {
      const prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8'));
      const accList = Array.isArray(prefs?.account_info) ? prefs.account_info : [];
      for (const accInfo of accList) {
        if (!accInfo || !accInfo.email) continue;
        const aEmail = String(accInfo.email).trim();
        const aGaia = String(accInfo.gaia || accInfo.gaia_id || '').trim();
        const aName = String(accInfo.full_name || accInfo.given_name || '').trim();
        if (aGaia && aEmail) localGaiaEntries.push({ gaiaId: aGaia, email: aEmail, name: aName });
        if (!primaryEmail && VALID_EMAIL_RE.test(aEmail)) primaryEmail = aEmail;
        if (!gaiaId && aGaia && primaryEmail && aEmail.toLowerCase() === primaryEmail.toLowerCase()) gaiaId = aGaia;
        if (VALID_EMAIL_RE.test(aEmail)) {
          secondaryAccounts.push({ email: aEmail, gaiaId: aGaia, name: aName });
        }
      }
    }
  } catch {
    // ignore corrupted Preferences
  }

  const gaiaName = String(info.gaia_name || info.shortcut_name || '').trim();
  if (gaiaId && primaryEmail) {
    localGaiaEntries.push({ gaiaId, email: primaryEmail, name: gaiaName });
  }
  const profileLabel = sanitizeBrowserProfileLabel(dir, info.name || '', gaiaName, primaryEmail, browser);

  let passkey = '';
  try {
    const pkPath = path.join(profileDir, 'passkey_enclave_state');
    if (fs.existsSync(pkPath) && fs.statSync(pkPath).size > 200) {
      passkey = 'Đã bật Passkey (Chrome Enclave)';
    }
  } catch {
    // ignore stat errors
  }

  const historyHints = extractHistoryFamilyAndHints(path.join(profileDir, 'History'));
  if (!passkey && historyHints.hasPasskeyUrl) {
    passkey = 'Đã thiết lập Passkey Google';
  }
  const cacheEntries = scanProfileFamilyCache(profileDir);
  const excludedEmails = new Set([
    ...(primaryEmail ? [primaryEmail.toLowerCase()] : []),
    ...secondaryAccounts.map((a) => a.email.toLowerCase()),
  ]);
  const contacts = extractProfileWebDataContacts(path.join(profileDir, 'Web Data'), excludedEmails);
  const savedLogins = extractProfileSavedServiceLogins(profileDir);

  const data = {
    browser,
    dir,
    primaryEmail,
    gaiaId,
    gaiaName,
    profileLabel,
    secondaryAccounts,
    localGaiaEntries,
    passkey,
    historyHints,
    cacheEntries,
    phone: contacts.phone,
    recoveryEmail: contacts.recoveryEmail,
    savedLogins,
  };
  profileScanCache.set(cacheKey, { sig, data });
  return data;
}

function formatExternalManagerLabel(email, name = '') {
  const cleanEmail = String(email || '').trim();
  const cleanName = String(name || '').trim();
  return cleanName && cleanName.toLowerCase() !== cleanEmail.toLowerCase()
    ? `${cleanEmail} (${cleanName})`
    : cleanEmail;
}

function scanLocalCockpitAccounts(cockpitDir = path.join(os.homedir(), '.cockpit_tools')) {
  const byEmail = new Map();
  const upsert = (rawEmail, rawName) => {
    const email = String(rawEmail || '').trim();
    if (!VALID_EMAIL_RE.test(email)) return;
    const name = String(rawName || '').trim();
    const key = email.toLowerCase();
    const prev = byEmail.get(key);
    if (!prev || (!prev.name && name) || name.length > prev.name.length) {
      byEmail.set(key, { email: prev?.email || email, name: name || prev?.name || '' });
    }
  };

  if (!cockpitDir || !fs.existsSync(cockpitDir)) return [];

  const sqlitePath = path.join(cockpitDir, 'antigravity_accounts.sqlite');
  const conn = openSqliteReadOnlySafe(sqlitePath);
  if (conn) {
    try {
      const rows = conn.db.prepare('SELECT email, name FROM summaries').all();
      for (const r of rows) {
        upsert(r?.email, r?.name);
      }
    } catch {
      // ignore missing/malformed summaries table
    } finally {
      conn.cleanup();
    }
  }

  const jsonPath = path.join(cockpitDir, 'accounts.json');
  if (fs.existsSync(jsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      const list = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.accounts) ? parsed.accounts : []);
      for (const item of list) {
        upsert(item?.email, item?.name);
      }
    } catch {
      // ignore corrupted accounts.json
    }
  }

  return [...byEmail.values()];
}

function assembleScannedProfiles(rawProfiles, globalGaiaMap = new Map(), cockpitAccounts = []) {
  const managerByMemberEmail = new Map();
  const externalManagersByEmail = new Map();
  const ownManagerCacheEmails = new Set();
  const allOutputProfiles = [];
  const primaryProfileByEmail = new Map();

  for (const p of rawProfiles || []) {
    const savedLogins = Array.isArray(p.savedLogins) ? p.savedLogins : [];
    const secondaryAccounts = Array.isArray(p.secondaryAccounts) ? p.secondaryAccounts : [];
    const cacheEntries = Array.isArray(p.cacheEntries) ? p.cacheEntries : [];
    const historyHints = p.historyHints || {};
    const removedGaiaIds = historyHints.removedGaiaIds || new Set();
    const memberGaiaIds = Array.isArray(historyHints.memberGaiaIds) ? historyHints.memberGaiaIds : [];

    const savedSvcByEmail = new Map(savedLogins.map((l) => [l.email.toLowerCase(), l]));
    const ownLow = String(p.primaryEmail || '').trim().toLowerCase();
    const removedEmails = new Set();
    for (const rGaia of removedGaiaIds) {
      const resolved = globalGaiaMap.get(rGaia);
      if (resolved && resolved.email) removedEmails.add(resolved.email.toLowerCase());
    }

    const externalMgrEntry = cacheEntries.find(
      (entry) => entry && entry.role === 'MANAGER' && entry.email && entry.email.toLowerCase() !== ownLow
    );
    const selfIsCacheManager = Boolean(
      ownLow && cacheEntries.some((entry) => entry && entry.role === 'MANAGER' && entry.email.toLowerCase() === ownLow)
    );
    if (selfIsCacheManager) ownManagerCacheEmails.add(ownLow);

    const isManager = selfIsCacheManager
      ? true
      : externalMgrEntry
        ? false
        : Boolean(historyHints.isFamilyManager);

    const memberLines = [];
    const seenEmails = new Set();

    for (const entry of cacheEntries) {
      if (!entry || !entry.email) continue;
      const eLow = entry.email.toLowerCase();
      if (entry.role !== 'MANAGER' && removedEmails.has(eLow)) continue;
      if (eLow === ownLow) continue;
      seenEmails.add(eLow);
      if (entry.role === 'MANAGER') {
        const mgrVal = formatExternalManagerLabel(entry.email, entry.name);
        memberLines.unshift(`Chủ nhóm: ${mgrVal}`);
        if (ownLow) managerByMemberEmail.set(ownLow, mgrVal);
      } else {
        memberLines.push(formatFamilyMemberEntry(entry.email, entry.name, entry.role));
      }
    }

    if (externalMgrEntry) {
      const mgrEmail = String(externalMgrEntry.email).trim();
      const mgrLow = mgrEmail.toLowerCase();
      const mgrName = String(externalMgrEntry.name || '').trim();
      const mgrVal = formatExternalManagerLabel(mgrEmail, mgrName);

      if (!externalManagersByEmail.has(mgrLow)) {
        externalManagersByEmail.set(mgrLow, { email: mgrEmail, name: mgrName, memberLines: [] });
      }
      const extMgr = externalManagersByEmail.get(mgrLow);
      if (mgrName.length > extMgr.name.length) extMgr.name = mgrName;

      const selfCacheEntry = ownLow
        ? cacheEntries.find((e) => e && e.email && e.email.toLowerCase() === ownLow)
        : null;
      if (p.primaryEmail && ownLow !== mgrLow) {
        extMgr.memberLines.push(
          formatFamilyMemberEntry(p.primaryEmail, selfCacheEntry?.name || p.gaiaName || '', 'MEMBER')
        );
      }
      for (const entry of cacheEntries) {
        if (!entry || !entry.email) continue;
        const eLow = entry.email.toLowerCase();
        if (eLow === mgrLow || eLow === ownLow) continue;
        extMgr.memberLines.push(formatFamilyMemberEntry(entry.email, entry.name, entry.role));
        if (!managerByMemberEmail.has(eLow)) {
          managerByMemberEmail.set(eLow, mgrVal);
        }
      }
    }

    const hasCompleteCacheSnapshot = selfIsCacheManager || Boolean(externalMgrEntry);
    if (!hasCompleteCacheSnapshot) {
      for (const mGaia of memberGaiaIds) {
        const resolved = globalGaiaMap.get(mGaia);
        if (!resolved || !resolved.email) continue;
        const eLow = resolved.email.toLowerCase();
        if (eLow === ownLow || removedEmails.has(eLow) || seenEmails.has(eLow)) continue;
        seenEmails.add(eLow);
        memberLines.push(formatFamilyMemberEntry(resolved.email, resolved.name, 'MEMBER'));
      }
    }

    if (isManager && p.primaryEmail) {
      for (const eLow of seenEmails) {
        if (!managerByMemberEmail.has(eLow)) {
          managerByMemberEmail.set(eLow, formatExternalManagerLabel(p.primaryEmail, p.gaiaName));
        }
      }
    }

    const emittedProfileEmails = new Set();
    if (p.primaryEmail) {
      emittedProfileEmails.add(ownLow);
      const savedPrimary = savedSvcByEmail.get(ownLow);
      let primarySvc = mergeUnifiedService('Gmail', historyHints.hasGemini ? 'Gemini' : '');
      if (savedPrimary) primarySvc = mergeUnifiedService(primarySvc, savedPrimary.service);
      const primaryProf = {
        browser: p.browser || '',
        dir: p.dir || '',
        email: p.primaryEmail,
        gaiaName: p.gaiaName || '',
        profileLabel: p.profileLabel || '',
        service: primarySvc,
        tier: historyHints.tierHint || '',
        passkey: p.passkey || '',
        phone: p.phone || '',
        recoveryEmail: p.recoveryEmail || '',
        isFamilyManager: isManager,
        familyMembers: dedupeFamilyMemberLines(memberLines).join('\n'),
      };
      allOutputProfiles.push(primaryProf);
      if (!primaryProfileByEmail.has(ownLow)) primaryProfileByEmail.set(ownLow, primaryProf);
    }

    for (const sec of secondaryAccounts) {
      const sLow = sec.email.toLowerCase();
      if (emittedProfileEmails.has(sLow)) continue;
      emittedProfileEmails.add(sLow);
      const savedSec = savedSvcByEmail.get(sLow);
      allOutputProfiles.push({
        browser: p.browser || '',
        dir: p.dir || '',
        email: sec.email,
        gaiaName: sec.name || p.gaiaName || '',
        profileLabel: p.profileLabel || '',
        service: savedSec ? mergeUnifiedService('Google / Gmail', savedSec.service) : 'Google / Gmail',
        tier: '',
        passkey: '',
        phone: p.phone || '',
        recoveryEmail: '',
        isFamilyManager: false,
        familyMembers: '',
      });
    }

    for (const saved of savedLogins) {
      const lLow = saved.email.toLowerCase();
      if (emittedProfileEmails.has(lLow)) continue;
      emittedProfileEmails.add(lLow);
      allOutputProfiles.push({
        browser: p.browser || '',
        dir: p.dir || '',
        email: saved.email,
        gaiaName: '',
        profileLabel: p.profileLabel || '',
        service: saved.service,
        tier: '',
        passkey: '',
        phone: '',
        recoveryEmail: '',
        isFamilyManager: false,
        familyMembers: '',
      });
    }
  }

  const profileByEmail = new Map(primaryProfileByEmail);
  for (const prof of allOutputProfiles) {
    const low = String(prof.email || '').trim().toLowerCase();
    if (low && !profileByEmail.has(low)) profileByEmail.set(low, prof);
  }

  for (const [mgrLow, mgr] of externalManagersByEmail.entries()) {
    const mgrMembers = dedupeFamilyMemberLines(mgr.memberLines).filter((line) => {
      const m = line.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
      return !m || m[1].toLowerCase() !== mgrLow;
    });
    const mgrNote = mgr.name
      ? `Chủ nhóm Family (${mgr.name} · từ cache trình duyệt)`
      : 'Chủ nhóm Family (từ cache trình duyệt)';
    const existing = profileByEmail.get(mgrLow);
    if (existing) {
      existing.service = mergeUnifiedService(existing.service || 'Google / Gmail', 'Google / Gmail');
      existing.tier = mergeUnifiedTier(existing.tier, 'Google AI Pro (Family)');
      existing.isFamilyManager = true;
      if (!existing.gaiaName && mgr.name) existing.gaiaName = mgr.name;
      if (!ownManagerCacheEmails.has(mgrLow)) {
        const curLines = existing.familyMembers ? existing.familyMembers.split('\n') : [];
        existing.familyMembers = dedupeFamilyMemberLines([...curLines, ...mgrMembers]).join('\n');
      }
      if (!existing.note && !existing.profileLabel) existing.note = mgrNote;
    } else {
      const newProf = {
        browser: '',
        dir: '',
        email: mgr.email,
        gaiaName: mgr.name || '',
        profileLabel: '',
        service: 'Google / Gmail',
        tier: 'Google AI Pro (Family)',
        passkey: '',
        phone: '',
        recoveryEmail: '',
        isFamilyManager: true,
        familyMembers: mgrMembers.join('\n'),
        note: mgrNote,
      };
      allOutputProfiles.push(newProf);
      profileByEmail.set(mgrLow, newProf);
    }
  }

  for (const ck of cockpitAccounts || []) {
    if (!ck || !ck.email) continue;
    const ckEmail = String(ck.email).trim();
    const ckLow = ckEmail.toLowerCase();
    if (!VALID_EMAIL_RE.test(ckEmail) || profileByEmail.has(ckLow)) continue;
    const ckName = String(ck.name || '').trim();
    const newProf = {
      browser: 'Cockpit',
      dir: '',
      email: ckEmail,
      gaiaName: ckName,
      profileLabel: '',
      service: 'Google / Gmail',
      tier: '',
      passkey: '',
      phone: '',
      recoveryEmail: '',
      isFamilyManager: false,
      familyMembers: '',
      note: ckName ? `Cockpit Tools (${ckName})` : 'Cockpit Tools',
    };
    allOutputProfiles.push(newProf);
    profileByEmail.set(ckLow, newProf);
  }

  for (const prof of allOutputProfiles) {
    const ownLow = prof.email.toLowerCase();
    const mgrLabel = managerByMemberEmail.get(ownLow);
    const mgrEmailMatch = mgrLabel ? mgrLabel.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/) : null;
    const mgrEmailLow = mgrEmailMatch ? mgrEmailMatch[1].toLowerCase() : '';
    if (mgrLabel && mgrEmailLow !== ownLow && !ownManagerCacheEmails.has(ownLow) && !externalManagersByEmail.has(ownLow)) {
      prof.isFamilyManager = false;
    }
    if (mgrLabel && !prof.isFamilyManager && mgrEmailLow !== ownLow) {
      const existing = prof.familyMembers ? prof.familyMembers.split('\n') : [];
      prof.familyMembers = dedupeFamilyMemberLines([`Chủ nhóm: ${mgrLabel}`, ...existing]).join('\n');
    }
  }

  return allOutputProfiles;
}

function buildBrowserRecordsForRetrieve(profiles) {
  return (Array.isArray(profiles) ? profiles : [])
    .filter((p) => p && p.email)
    .map((p) => ({
      profile: p.profileLabel || '',
      service: p.service || 'Google / Gmail',
      tier: p.tier || '',
      username: p.email,
      passkey: p.passkey || '',
      phone: p.phone || '',
      recoveryEmail: p.recoveryEmail || '',
      familyMembers: p.familyMembers || '',
      isFamilyManager: Boolean(p.isFamilyManager),
      isFamilyGroup: Boolean(p.isFamilyManager),
      note: p.note || (p.browser ? `Hồ sơ ${p.browser}` : ''),
    }));
}

function scanLocalBrowserProfiles() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const roots = [
    { browser: 'Chrome', userDataDir: path.join(localAppData, 'Google', 'Chrome', 'User Data') },
    { browser: 'Edge', userDataDir: path.join(localAppData, 'Microsoft', 'Edge', 'User Data') },
  ];
  const rawProfiles = [];
  const globalGaiaMap = new Map();

  for (const { browser, userDataDir } of roots) {
    if (!fs.existsSync(userDataDir)) continue;
    let infoCache = {};
    const localStatePath = path.join(userDataDir, 'Local State');
    if (fs.existsSync(localStatePath)) {
      try {
        const localState = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
        infoCache = localState?.profile?.info_cache || {};
      } catch {
        infoCache = {};
      }
    }

    let diskDirs = [];
    try {
      diskDirs = fs.readdirSync(userDataDir).filter((d) => d === 'Default' || /^Profile \d+$/i.test(d));
    } catch {
      diskDirs = [];
    }
    const allDirs = new Set([...Object.keys(infoCache), ...diskDirs]);

    for (const dir of allDirs) {
      const info = infoCache[dir] && typeof infoCache[dir] === 'object' ? infoCache[dir] : {};
      const extracted = extractSingleProfileRaw(browser, userDataDir, dir, info);
      for (const g of extracted.localGaiaEntries) {
        if (g.gaiaId && g.email && !globalGaiaMap.has(g.gaiaId)) {
          globalGaiaMap.set(g.gaiaId, { email: g.email, name: g.name });
        }
      }
      rawProfiles.push(extracted);
    }
  }

  const cockpitAccounts = scanLocalCockpitAccounts();
  return assembleScannedProfiles(rawProfiles, globalGaiaMap, cockpitAccounts);
}

function getPublicUrl() {
  try {
    if (fs.existsSync(PUBLIC_URL_FILE)) {
      return fs.readFileSync(PUBLIC_URL_FILE, 'utf8').trim();
    }
  } catch {
    // ignore
  }
  return '';
}

// In-memory rate limiting & OTP state
const loginAttempts = new Map();
let activeResetOtp = null; // { codeHash, salt, expiresAt, attempts, lastSentAt }

function checkLoginRateLimit(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || rec.resetAt <= now) return true;
  return rec.count < 8;
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || rec.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
  } else {
    rec.count += 1;
  }
}

function clearLoginAttempts(ip) {
  loginAttempts.delete(ip);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function getSessionFromReq(req) {
  const cfg = loadAuthConfig();
  const cookies = parseCookies(req.headers.cookie || '');
  const headerToken = req.headers['x-auth-token'] || '';
  const token = headerToken || cookies.ql_session || '';
  const verified = verifySessionToken(String(token), cfg.sessionSecret);
  if (verified) return verified;

  const ownerPass = String(req.headers['x-owner-pass'] || '').trim();
  if (ownerPass && verifyPassword(ownerPass, cfg.hash, cfg.salt)) {
    return { email: OWNER_EMAIL };
  }
  return null;
}

// Built-in zero-dependency Gmail TLS SMTP sender (used when gmailAppPassword is set)
function sendGmailSmtp(appPassword, subject, textBody) {
  return new Promise((resolve, reject) => {
    const cleanPass = String(appPassword || '').replace(/\s+/g, '');
    if (!cleanPass) return reject(new Error('No Gmail App Password'));
    const socket = tls.connect(465, 'smtp.gmail.com', { servername: 'smtp.gmail.com' });
    let step = 0;
    let buffer = '';
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error('SMTP timeout'));
    }, 12000);

    const sendLine = (line) => socket.write(`${line}\r\n`);

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!/^\d{3}\s/.test(line)) continue;
        const code = Number(line.slice(0, 3));
        if (code >= 400) {
          clearTimeout(timeout);
          socket.destroy();
          return reject(new Error(`SMTP error: ${line}`));
        }
        if (step === 0 && code === 220) {
          step = 1;
          sendLine('EHLO localhost');
        } else if (step === 1 && code === 250) {
          step = 2;
          sendLine('AUTH LOGIN');
        } else if (step === 2 && code === 334) {
          step = 3;
          sendLine(Buffer.from(OWNER_EMAIL).toString('base64'));
        } else if (step === 3 && code === 334) {
          step = 4;
          sendLine(Buffer.from(cleanPass).toString('base64'));
        } else if (step === 4 && code === 235) {
          step = 5;
          sendLine(`MAIL FROM:<${OWNER_EMAIL}>`);
        } else if (step === 5 && code === 250) {
          step = 6;
          sendLine(`RCPT TO:<${OWNER_EMAIL}>`);
        } else if (step === 6 && code === 250) {
          step = 7;
          sendLine('DATA');
        } else if (step === 7 && code === 354) {
          step = 8;
          const encodedSubject = `=?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`;
          const msg = [
            `From: "Quan li Don hang" <${OWNER_EMAIL}>`,
            `To: <${OWNER_EMAIL}>`,
            `Subject: ${encodedSubject}`,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            '',
            textBody,
            '.',
          ].join('\r\n');
          sendLine(msg);
        } else if (step === 8 && code === 250) {
          step = 9;
          sendLine('QUIT');
          clearTimeout(timeout);
          socket.end();
          resolve(true);
        }
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });
}

async function dispatchResetOtpToOwner(otpCode) {
  const cfg = loadAuthConfig();
  const channels = [];

  // 1. If Gmail App Password is configured, send direct email to badaoqn132@gmail.com
  if (cfg.gmailAppPassword) {
    try {
      await sendGmailSmtp(
        cfg.gmailAppPassword,
        `[Mã OTP: ${otpCode}] Khôi phục mật khẩu Web Quản lí đơn hàng`,
        `Xin chào,\n\nMã OTP khôi phục mật khẩu Web Quản lí đơn hàng của bạn là: ${otpCode}\nMã có hiệu lực trong 15 phút.\n\nTài khoản: ${OWNER_EMAIL}`
      );
      channels.push('Email Gmail trực tiếp (badaoqn132@gmail.com)');
    } catch {
      // Fallback to Google Calendar alert below
    }
  }

  // 2. Always push an immediate Google Calendar / Gmail notification to badaoqn132@gmail.com
  const startMs = Date.now() + 30 * 60 * 1000 + 25 * 1000;
  const endMs = startMs + 15 * 60 * 1000;
  const fmt = (ms) => {
    const vn = new Date(ms + 7 * 3600 * 1000);
    return vn.toISOString().slice(0, 19) + '+07:00';
  };
  await runCli(GCALENDAR_BIN, [
    'mutate',
    'create',
    '--summary',
    `[MÃ OTP: ${otpCode}] Khôi phục mật khẩu Web Quản lí (${OWNER_EMAIL})`,
    '--description',
    `Mã OTP khôi phục mật khẩu của bạn là: ${otpCode}\nHiệu lực: 15 phút.\nNhập mã này trên màn hình Quên mật khẩu để đặt lại mật khẩu mới cho tài khoản ${OWNER_EMAIL}.`,
    '--start',
    fmt(startMs),
    '--end',
    fmt(endMs),
    '--attendee',
    OWNER_EMAIL,
    '--send-updates',
    'all',
    '--color',
    '11',
    '--transparency',
    'transparent',
    '--json',
  ]);
  channels.push('Thông báo Google Calendar & Điện thoại (badaoqn132@gmail.com)');
  return channels;
}

function loadSyncedMap() {
  try {
    if (!fs.existsSync(SYNC_FILE)) return {};
    return JSON.parse(fs.readFileSync(SYNC_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveSyncedMap(map) {
  const tmp = `${SYNC_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
  fs.renameSync(tmp, SYNC_FILE);
}

// Serialize sheet writes & calendar syncs to prevent row/event race conditions
let writeQueue = Promise.resolve();
function withLock(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

async function fetchSheetState() {
  const raw = await runCli(GSHEETS_BIN, ['readonly', 'read', SPREADSHEET_ID, SHEET_RANGE, '--json']);
  const rows = JSON.parse(raw || '[]') || [];
  const syncedMap = loadSyncedMap();
  return { rows, syncedMap, ...parseSheetRows(rows, todayVN(), syncedMap) };
}

async function executeBatchOps(ops) {
  const tmpBatch = path.join(os.tmpdir(), `gsheets-batch-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  try {
    fs.writeFileSync(tmpBatch, JSON.stringify(ops), 'utf8');
    await runCli(GSHEETS_BIN, ['mutate', 'batch', SPREADSHEET_ID, '-f', tmpBatch]);
  } finally {
    if (fs.existsSync(tmpBatch)) fs.unlinkSync(tmpBatch);
  }
}

function parseCreatedEventOutput(out) {
  const trimmed = (out || '').trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && (parsed.id || parsed.htmlLink)) {
      return { eventId: parsed.id || '', htmlLink: parsed.htmlLink || '' };
    }
  } catch {
    // Fallback to text output parsing
  }
  const linkMatch = trimmed.match(/Link:\s*(\S+)/i);
  const idMatch = trimmed.match(/ID:\s*(\S+)/i);
  return {
    eventId: idMatch ? idMatch[1] : '',
    htmlLink: linkMatch ? linkMatch[1] : '',
  };
}

async function syncOrderReminders(ordersToSync, { forceUpdateRow = false, notifyAttendee = true } = {}) {
  const syncedMap = loadSyncedMap();
  const today = todayVN();
  const dayEventsCache = new Map();
  const created = [];
  const updated = [];
  const skipped = [];
  const sendUpdatesMode = notifyAttendee ? 'all' : 'none';

  for (const order of ordersToSync) {
    if (order.renewedByRow && !forceUpdateRow) continue;
    const plans = buildReminderPlans(order, today, { forceSingle: forceUpdateRow });

    for (const plan of plans) {
      const prevKey = Object.keys(syncedMap).find(
        (k) => k.startsWith(`${order.rowNumber}:`) && k.endsWith(`:${plan.offsetDays}`)
      );
      const prevRecord = prevKey ? syncedMap[prevKey] : null;

      if (prevRecord && prevKey === plan.syncKey && !forceUpdateRow) {
        skipped.push({ syncKey: plan.syncKey, reason: 'already_synced', ...prevRecord });
        continue;
      }

      if (prevRecord && prevRecord.eventId) {
        try {
          await runCli(GCALENDAR_BIN, [
            'mutate',
            'update',
            prevRecord.eventId,
            '--summary',
            plan.summary,
            '--description',
            plan.description,
            '--start',
            plan.startRFC3339,
            '--end',
            plan.endRFC3339,
            '--attendee',
            OWNER_EMAIL,
            '--color',
            plan.color,
            '--send-updates',
            sendUpdatesMode,
          ]);
          if (prevKey !== plan.syncKey) delete syncedMap[prevKey];
          const record = {
            eventId: prevRecord.eventId,
            htmlLink: prevRecord.htmlLink || '',
            targetDate: plan.targetDate,
            summary: plan.summary,
            syncedAt: new Date().toISOString(),
          };
          syncedMap[plan.syncKey] = record;
          saveSyncedMap(syncedMap);
          updated.push({ rowNumber: order.rowNumber, customerName: order.customerName, ...record });
          continue;
        } catch {
          // If old event was deleted on Google Calendar, fall through and recreate it
        }
      }

      if (!dayEventsCache.has(plan.targetDate)) {
        const dayOut = await runCli(GCALENDAR_BIN, [
          'readonly',
          'events',
          '--date',
          plan.targetDate,
          '--max',
          '50',
          '--json',
        ]);
        dayEventsCache.set(plan.targetDate, JSON.parse(dayOut || '[]') || []);
      }

      const existing = dayEventsCache
        .get(plan.targetDate)
        .find((ev) => ev && ev.summary === plan.summary && ev.status !== 'cancelled');

      if (existing && !forceUpdateRow) {
        const record = {
          eventId: existing.id || '',
          htmlLink: existing.htmlLink || '',
          targetDate: plan.targetDate,
          summary: plan.summary,
          syncedAt: new Date().toISOString(),
        };
        syncedMap[plan.syncKey] = record;
        saveSyncedMap(syncedMap);
        skipped.push({ syncKey: plan.syncKey, reason: 'matched_existing', ...record });
        continue;
      }

      const createOut = await runCli(GCALENDAR_BIN, [
        'mutate',
        'create',
        '--summary',
        plan.summary,
        '--description',
        plan.description,
        '--start',
        plan.startRFC3339,
        '--end',
        plan.endRFC3339,
        '--attendee',
        OWNER_EMAIL,
        '--transparency',
        'transparent',
        '--color',
        plan.color,
        '--send-updates',
        sendUpdatesMode,
        '--json',
      ]);

      const info = parseCreatedEventOutput(createOut);
      const record = {
        eventId: info.eventId,
        htmlLink: info.htmlLink,
        targetDate: plan.targetDate,
        summary: plan.summary,
        syncedAt: new Date().toISOString(),
      };
      syncedMap[plan.syncKey] = record;
      saveSyncedMap(syncedMap);
      dayEventsCache.get(plan.targetDate).push({ id: record.eventId, htmlLink: record.htmlLink, summary: plan.summary });
      created.push({ rowNumber: order.rowNumber, customerName: order.customerName, ...record });
    }
  }

  return { created, updated, skipped };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1024 * 1024) {
        req.destroy();
        reject(new Error('Dữ liệu gửi lên quá lớn'));
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('JSON không hợp lệ'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, x-auth-token, x-owner-pass',
    'Access-Control-Allow-Private-Network': 'true',
    ...extraHeaders,
  });
  res.end(body);
}

// Ensure initial auth-config.json is created on startup
loadAuthConfig();

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, x-auth-token, x-owner-pass',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Max-Age': '86400',
      });
      return res.end();
    }

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'local').split(',')[0].trim();

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const isLocalLoopback =
        !req.headers['cf-connecting-ip'] &&
        !req.headers['x-forwarded-for'] &&
        (req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1');
      const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
      if (isLocalLoopback && url.searchParams.get('autologin') === '1') {
        const cfg = loadAuthConfig();
        const token = createSessionToken(cfg.sessionSecret, OWNER_EMAIL);
        headers['Set-Cookie'] = `ql_session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${7 * 86400}; SameSite=Lax`;
      }
      const html = fs.readFileSync(INDEX_FILE, 'utf8');
      res.writeHead(200, headers);
      return res.end(html);
    }

    const STATIC_FILES = {
      '/manifest.webmanifest': 'application/manifest+json; charset=utf-8',
      '/sw.js': 'text/javascript; charset=utf-8',
      '/icon.svg': 'image/svg+xml',
      '/icon-192.png': 'image/png',
      '/icon-512.png': 'image/png',
    };
    if (req.method === 'GET' && Object.hasOwn(STATIC_FILES, url.pathname)) {
      res.writeHead(200, { 'Content-Type': STATIC_FILES[url.pathname], 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(__dirname, url.pathname.slice(1))));
    }

    // --- AUTHENTICATION ENDPOINTS ---
    if (req.method === 'GET' && url.pathname === '/api/auth/session') {
      const session = getSessionFromReq(req);
      const cfg = loadAuthConfig();
      return sendJson(res, 200, {
        ok: true,
        authenticated: Boolean(session),
        ownerEmail: OWNER_EMAIL,
        publicUrl: getPublicUrl(),
        hasSmtp: Boolean(cfg.gmailAppPassword),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/login') {
      if (!checkLoginRateLimit(clientIp)) {
        return sendJson(res, 429, {
          ok: false,
          error: 'Bạn đã nhập sai quá nhiều lần. Vui lòng đợi 5 phút hoặc bấm "Quên mật khẩu".',
        });
      }
      const body = await readJsonBody(req);
      const emailInput = String(body.email || OWNER_EMAIL).trim().toLowerCase();
      if (emailInput !== OWNER_EMAIL) {
        recordFailedLogin(clientIp);
        return sendJson(res, 401, {
          ok: false,
          error: `Chỉ tài khoản chủ sở hữu (${OWNER_EMAIL}) mới được phép truy cập hệ thống này.`,
        });
      }
      const cfg = loadAuthConfig();
      if (!verifyPassword(String(body.password || ''), cfg.hash, cfg.salt)) {
        recordFailedLogin(clientIp);
        return sendJson(res, 401, { ok: false, error: 'Mật khẩu không chính xác.' });
      }
      clearLoginAttempts(clientIp);
      const token = createSessionToken(cfg.sessionSecret, OWNER_EMAIL);
      const cookie = `ql_session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${7 * 86400}; SameSite=Lax`;
      return sendJson(
        res,
        200,
        { ok: true, token, ownerEmail: OWNER_EMAIL, publicUrl: getPublicUrl() },
        { 'Set-Cookie': cookie }
      );
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
      const cookie = 'ql_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax';
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/forgot-password') {
      const now = Date.now();
      if (activeResetOtp && now - activeResetOtp.lastSentAt < 45 * 1000) {
        return sendJson(res, 429, {
          ok: false,
          error: 'Mã khôi phục vừa được gửi. Vui lòng đợi 45 giây trước khi yêu cầu gửi lại.',
        });
      }
      const otpCode = String(crypto.randomInt(100000, 999999));
      const { salt, hash } = hashPassword(otpCode);
      activeResetOtp = {
        codeHash: hash,
        salt,
        expiresAt: now + 15 * 60 * 1000,
        attempts: 0,
        lastSentAt: now,
      };
      const channels = await dispatchResetOtpToOwner(otpCode);
      return sendJson(res, 200, {
        ok: true,
        ownerEmail: OWNER_EMAIL,
        channels,
        message: `Đã gửi mã OTP 6 số về ${OWNER_EMAIL} qua ${channels.join(' & ')}.`,
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/reset-password') {
      const body = await readJsonBody(req);
      const otpInput = String(body.otp || '').trim();
      const newPassword = String(body.newPassword || '').trim();

      if (!activeResetOtp || activeResetOtp.expiresAt <= Date.now()) {
        return sendJson(res, 400, { ok: false, error: 'Mã OTP đã hết hạn hoặc chưa được yêu cầu. Vui lòng bấm gửi lại mã.' });
      }
      if (activeResetOtp.attempts >= 5) {
        activeResetOtp = null;
        return sendJson(res, 400, { ok: false, error: 'Đã nhập sai OTP quá 5 lần. Vui lòng yêu cầu mã mới.' });
      }
      if (!verifyPassword(otpInput, activeResetOtp.codeHash, activeResetOtp.salt)) {
        activeResetOtp.attempts += 1;
        return sendJson(res, 400, { ok: false, error: `Mã OTP không đúng (còn ${5 - activeResetOtp.attempts} lần thử).` });
      }
      if (newPassword.length < 6) {
        return sendJson(res, 400, { ok: false, error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
      }

      const cfg = loadAuthConfig();
      const { salt, hash } = hashPassword(newPassword);
      cfg.salt = salt;
      cfg.hash = hash;
      cfg.sessionSecret = crypto.randomBytes(32).toString('hex');
      cfg.updatedAt = new Date().toISOString();
      saveAuthConfig(cfg);
      activeResetOtp = null;
      clearLoginAttempts(clientIp);

      const token = createSessionToken(cfg.sessionSecret, OWNER_EMAIL);
      const cookie = `ql_session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${7 * 86400}; SameSite=Lax`;
      return sendJson(
        res,
        200,
        { ok: true, token, ownerEmail: OWNER_EMAIL, message: 'Đặt lại mật khẩu thành công!' },
        { 'Set-Cookie': cookie }
      );
    }

    // --- PROTECTED API GATE ---
    const session = getSessionFromReq(req);
    if (!session) {
      return sendJson(res, 401, {
        ok: false,
        authRequired: true,
        error: `Vui lòng đăng nhập tài khoản ${OWNER_EMAIL} để tiếp tục.`,
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/change-password') {
      const body = await readJsonBody(req);
      const cfg = loadAuthConfig();
      if (!verifyPassword(String(body.currentPassword || ''), cfg.hash, cfg.salt)) {
        return sendJson(res, 400, { ok: false, error: 'Mật khẩu hiện tại không đúng.' });
      }
      const newPassword = String(body.newPassword || '').trim();
      if (newPassword.length < 6) {
        return sendJson(res, 400, { ok: false, error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
      }
      const { salt, hash } = hashPassword(newPassword);
      cfg.salt = salt;
      cfg.hash = hash;
      if (typeof body.gmailAppPassword === 'string') {
        cfg.gmailAppPassword = body.gmailAppPassword.trim();
      }
      cfg.sessionSecret = crypto.randomBytes(32).toString('hex');
      cfg.updatedAt = new Date().toISOString();
      saveAuthConfig(cfg);

      const token = createSessionToken(cfg.sessionSecret, OWNER_EMAIL);
      const cookie = `ql_session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${7 * 86400}; SameSite=Lax`;
      return sendJson(
        res,
        200,
        { ok: true, token, message: 'Đã cập nhật mật khẩu bảo mật thành công!' },
        { 'Set-Cookie': cookie }
      );
    }

    if (req.method === 'GET' && url.pathname === '/api/orders') {
      const state = await fetchSheetState();
      return sendJson(res, 200, {
        ok: true,
        spreadsheetId: SPREADSHEET_ID,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`,
        publicUrl: getPublicUrl(),
        ownerEmail: OWNER_EMAIL,
        today: todayVN(),
        syncedAt: new Date().toISOString(),
        dataHash: state.dataHash,
        kpis: state.kpis,
        nextEmptyRow: state.nextEmptyRow,
        orders: state.orders,
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/orders') {
      const body = await readJsonBody(req);
      const result = await withLock(async () => {
        const stateBefore = await fetchSheetState();
        const targetRow = stateBefore.nextEmptyRow;
        const { ops } = buildBatchRowWrite(targetRow, body);
        await executeBatchOps(ops);

        const stateAfter = await fetchSheetState();
        const savedOrder = stateAfter.orders.find((o) => o.rowNumber === targetRow);
        let reminderSync = { created: [], updated: [], skipped: [] };
        if (savedOrder && body.syncCalendar !== false) {
          reminderSync = await syncOrderReminders([savedOrder]);
        }
        return { mode: 'create', targetRow, savedOrder, reminderSync };
      });
      return sendJson(res, 201, { ok: true, ...result });
    }

    const putMatch = url.pathname.match(/^\/api\/orders\/(\d+)$/);
    if ((req.method === 'PUT' || req.method === 'POST') && putMatch) {
      const targetRow = Number(putMatch[1]);
      const body = await readJsonBody(req);
      const result = await withLock(async () => {
        const { ops } = buildBatchRowWrite(targetRow, body);
        await executeBatchOps(ops);

        const stateAfter = await fetchSheetState();
        const savedOrder = stateAfter.orders.find((o) => o.rowNumber === targetRow);
        let reminderSync = { created: [], updated: [], skipped: [] };
        if (savedOrder && body.syncCalendar !== false) {
          reminderSync = await syncOrderReminders([savedOrder], { forceUpdateRow: true });
        }
        return { mode: 'update', targetRow, savedOrder, reminderSync };
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    const deleteMatch = url.pathname.match(/^\/api\/orders\/(\d+)$/);
    if (req.method === 'DELETE' && deleteMatch) {
      const targetRow = Number(deleteMatch[1]);
      if (!Number.isInteger(targetRow) || targetRow < 8) {
        return sendJson(res, 400, { ok: false, error: 'Số dòng không hợp lệ' });
      }
      const result = await withLock(async () => {
        try {
          await runCli(GSHEETS_BIN, [
            'mutate',
            'clear',
            SPREADSHEET_ID,
            `'Trang tính1'!B${targetRow}:P${targetRow}`
          ]);
        } catch (err) {
          console.warn('GSHEETS_BIN clear warning:', err.message);
        }
        const stateAfter = await fetchSheetState();
        return { targetRow, kpis: stateAfter.kpis, ordersCount: stateAfter.orders.length };
      });
      return sendJson(res, 200, { ok: true, message: `Đã xóa dòng #${targetRow} trên Google Sheet`, ...result });
    }

    if (req.method === 'POST' && url.pathname === '/api/orders/sync-all') {
      const body = await readJsonBody(req);
      const orders = Array.isArray(body.orders) ? body.orders : [];
      if (!orders.length) {
        return sendJson(res, 400, { ok: false, error: 'Danh sách đơn hàng trống' });
      }
      const result = await withLock(async () => {
        const allOps = [];
        for (const order of orders) {
          const rowNumber = Number(order.rowNumber);
          if (rowNumber >= 8) {
            try {
              const { ops } = buildBatchRowWrite(rowNumber, order);
              allOps.push(...ops);
            } catch (e) {
              console.warn(`Bỏ qua dòng #${rowNumber}:`, e.message);
            }
          }
        }
        if (allOps.length > 0) {
          for (let i = 0; i < allOps.length; i += 80) {
            await executeBatchOps(allOps.slice(i, i + 80));
          }
        }
        const stateAfter = await fetchSheetState();
        return {
          totalSynced: orders.length,
          opsCount: allOps.length,
          kpis: stateAfter.kpis,
          nextEmptyRow: stateAfter.nextEmptyRow
        };
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'GET' && url.pathname === '/api/accounts/browser-profiles') {
      const profiles = scanLocalBrowserProfiles();
      return sendJson(res, 200, {
        ok: true,
        profiles,
        total: profiles.length,
        syncedAt: new Date().toISOString(),
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/machine/retrieve') {
      const profiles = scanLocalBrowserProfiles();
      let vaultAccounts = [];
      if (fs.existsSync(LOCAL_ACCOUNTS_VAULT_FILE)) {
        try {
          const parsedVault = JSON.parse(fs.readFileSync(LOCAL_ACCOUNTS_VAULT_FILE, 'utf8') || '[]');
          vaultAccounts = Array.isArray(parsedVault)
            ? parsedVault
            : (Array.isArray(parsedVault?.accounts) ? parsedVault.accounts : []);
        } catch {
          vaultAccounts = [];
        }
      }
      let localOrdersData = null;
      const dataJsonPath = path.join(__dirname, 'data.json');
      if (fs.existsSync(dataJsonPath)) {
        try {
          localOrdersData = JSON.parse(fs.readFileSync(dataJsonPath, 'utf8') || 'null');
        } catch {
          localOrdersData = null;
        }
      }
      const syncedReminders = loadSyncedMap();
      const browserRecords = buildBrowserRecordsForRetrieve(profiles);
      const mergedAccounts = mergeDiscoveredAccounts(vaultAccounts, [], browserRecords, new Set());
      const remoteAddr = String(req.socket?.remoteAddress || '');
      const isLoopback = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
      if (isLoopback && mergedAccounts.length > 0) {
        try {
          const payload = {
            exportedAt: new Date().toISOString(),
            app: 'quan-li-ban-hang',
            version: 5,
            accounts: mergedAccounts,
          };
          fs.writeFileSync(LOCAL_ACCOUNTS_VAULT_FILE, JSON.stringify(payload, null, 2), 'utf8');
        } catch {
          // ignore vault write failure on retrieve
        }
      }
      return sendJson(res, 200, {
        ok: true,
        profiles,
        vaultAccounts: mergedAccounts,
        localOrdersData,
        syncedReminders,
        stats: {
          profileCount: profiles.length,
          uniqueEmails: mergedAccounts.length,
          vaultCount: vaultAccounts.length,
        },
        syncedAt: new Date().toISOString(),
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/accounts/local-vault') {
      if (!fs.existsSync(LOCAL_ACCOUNTS_VAULT_FILE)) {
        return sendJson(res, 200, { ok: true, exists: false, accounts: [] });
      }
      const raw = fs.readFileSync(LOCAL_ACCOUNTS_VAULT_FILE, 'utf8');
      const parsed = JSON.parse(raw || '[]');
      const accounts = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.accounts) ? parsed.accounts : []);
      return sendJson(res, 200, { ok: true, exists: true, accounts });
    }

    if (req.method === 'POST' && url.pathname === '/api/accounts/local-vault') {
      const remoteAddr = String(req.socket?.remoteAddress || '');
      const isLoopback = remoteAddr === '127.0.0.1' || remoteAddr === '::1' || remoteAddr === '::ffff:127.0.0.1';
      if (!isLoopback) {
        return sendJson(res, 403, { ok: false, error: 'Chỉ cho phép ghi file vault nội bộ từ localhost.' });
      }
      const body = await readJsonBody(req);
      const accounts = Array.isArray(body.accounts) ? body.accounts : [];
      const payload = {
        exportedAt: new Date().toISOString(),
        app: 'quan-li-ban-hang',
        version: 4,
        accounts,
      };
      fs.writeFileSync(LOCAL_ACCOUNTS_VAULT_FILE, JSON.stringify(payload, null, 2), 'utf8');
      return sendJson(res, 200, { ok: true, count: accounts.length });
    }

    if (req.method === 'POST' && url.pathname === '/api/accounts/sync-all') {
      const body = await readJsonBody(req);
      const accounts = Array.isArray(body.accounts) ? body.accounts : [];
      const result = await withLock(async () => {
        const { rows, ops } = buildAccountsSheetOps(accounts);
        try {
          await executeBatchOps(ops);
          await runCli(GSHEETS_BIN, [
            'mutate',
            'clear',
            SPREADSHEET_ID,
            `'${ACCOUNTS_SHEET_NAME}'!A${2 + rows.length}:P1000`,
          ]);
        } catch (err) {
          throw new Error(
            `Không ghi được tab ${ACCOUNTS_SHEET_NAME} qua CLI (hãy đảm bảo tab "${ACCOUNTS_SHEET_NAME}" đã tồn tại trên Sheet hoặc dùng Google Apps Script): ${err.message}`
          );
        }
        return { totalSynced: rows.length, sheetName: ACCOUNTS_SHEET_NAME };
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && url.pathname === '/api/refunds/sync-all') {
      const body = await readJsonBody(req);
      const refunds = Array.isArray(body.refunds) ? body.refunds : [];
      const result = await withLock(async () => {
        const { rows, ops } = buildRefundsSheetOps(refunds);
        try {
          await executeBatchOps(ops);
          await runCli(GSHEETS_BIN, [
            'mutate',
            'clear',
            SPREADSHEET_ID,
            `'${REFUNDS_SHEET_NAME}'!A${2 + rows.length}:L1000`,
          ]);
        } catch (err) {
          throw new Error(
            `Không ghi được tab ${REFUNDS_SHEET_NAME} qua CLI (hãy đảm bảo tab "${REFUNDS_SHEET_NAME}" đã tồn tại trên Sheet hoặc dùng Google Apps Script): ${err.message}`
          );
        }
        return { totalSynced: rows.length, sheetName: REFUNDS_SHEET_NAME };
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && url.pathname === '/api/materials/sync-all') {
      const body = await readJsonBody(req);
      const materials = Array.isArray(body.materials) ? body.materials : [];
      const result = await withLock(async () => {
        const { rows, ops } = buildMaterialsSheetOps(materials);
        try {
          await executeBatchOps(ops);
          await runCli(GSHEETS_BIN, [
            'mutate',
            'clear',
            SPREADSHEET_ID,
            `'${MATERIALS_SHEET_NAME}'!A${2 + rows.length}:N1000`,
          ]);
        } catch (err) {
          throw new Error(
            `Không ghi được tab ${MATERIALS_SHEET_NAME} qua CLI (hãy đảm bảo tab "${MATERIALS_SHEET_NAME}" đã tồn tại trên Sheet hoặc dùng Google Apps Script): ${err.message}`
          );
        }
        return { totalSynced: rows.length, sheetName: MATERIALS_SHEET_NAME };
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && url.pathname === '/api/reminders/sync') {
      const body = await readJsonBody(req);
      const result = await withLock(async () => {
        if (body.saveOrder && body.order && body.rowNumber) {
          try {
            const { ops } = buildBatchRowWrite(Number(body.rowNumber), body.order);
            await executeBatchOps(ops);
          } catch (err) {
            console.warn('Auto-save row before reminder sync warning:', err.message);
          }
        }
        const state = await fetchSheetState();
        let targets = [];
        if (body.rowNumber) {
          const found = state.orders.find((o) => o.rowNumber === Number(body.rowNumber));
          if (found) {
            targets = [found];
          } else if (body.order && body.order.endDateISO) {
            targets = [{ ...body.order, rowNumber: Number(body.rowNumber) }];
          } else {
            throw new Error(`Không tìm thấy đơn hàng ở dòng ${body.rowNumber}`);
          }
        } else if (Array.isArray(body.orders) && body.orders.length > 0) {
          targets = body.orders;
        } else if (body.allUnsynced) {
          const syncedMap = loadSyncedMap();
          targets = state.orders.filter((o) => {
            if (o.renewedByRow) return false;
            const endISO = o.endDateISO || o.endDate;
            if (!endISO) return false;
            const k0 = `${o.rowNumber}:${endISO}:0`;
            return !syncedMap[k0];
          });
        } else {
          const withinDays = Number(body.withinDays || 60);
          targets = state.orders.filter(
            (o) => !o.renewedByRow && o.daysLeft !== null && o.daysLeft >= 0 && o.daysLeft <= withinDays
          );
        }
        const syncRes = await syncOrderReminders(targets, {
          forceUpdateRow: Boolean(body.rowNumber),
          notifyAttendee: true,
        });
        return { matchedOrders: targets.length, ...syncRes, syncedMap: loadSyncedMap() };
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && url.pathname === '/api/reminders/test') {
      const result = await withLock(async () => {
        const startMs = Date.now() + 31 * 60 * 1000;
        const endMs = startMs + 15 * 60 * 1000;
        const fmt = (ms) => {
          const vn = new Date(ms + 7 * 3600 * 1000);
          return vn.toISOString().slice(0, 19) + '+07:00';
        };
        const out = await runCli(GCALENDAR_BIN, [
          'mutate',
          'create',
          '--summary',
          '[Test Nhắc Hẹn] Kiểm tra thông báo Điện thoại - Quản lí bán hàng',
          '--description',
          'Sự kiện kiểm tra kết nối từ Web App Quản lí bán hàng. Thông báo đẩy Google Calendar sẽ báo trên điện thoại của bạn trước 30 phút (khoảng 1 phút sau khi bấm test).',
          '--start',
          fmt(startMs),
          '--end',
          fmt(endMs),
          '--attendee',
          OWNER_EMAIL,
          '--transparency',
          'transparent',
          '--color',
          '10',
          '--send-updates',
          'all',
          '--json',
        ]);
        return parseCreatedEventOutput(out);
      });
      return sendJson(res, 200, { ok: true, ...result });
    }

    sendJson(res, 404, { ok: false, error: 'Không tìm thấy đường dẫn' });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message || 'Lỗi máy chủ' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Web App Quản lí & Nhắc hẹn đang chạy tại: http://${HOST}:${PORT}`);
  });
  setTimeout(() => {
    try {
      scanLocalBrowserProfiles();
    } catch {
      // ignore initial warm scan errors
    }
  }, 800).unref();
}

module.exports = {
  server,
  scanProfileFamilyCache,
  scanLocalCockpitAccounts,
  scanLocalBrowserProfiles,
  assembleScannedProfiles,
  buildBrowserRecordsForRetrieve,
};
