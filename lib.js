'use strict';

const crypto = require('node:crypto');

const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86400000;
const DAYS_PER_MONTH = 30;
const ALLOWED_CHANNELS = new Set(['', 'Zalo', 'Facebook']);
const ACCOUNTS_SHEET_NAME = 'KhoTaiKhoan';
const REFUNDS_SHEET_NAME = 'HoanTien';
const MATERIALS_SHEET_NAME = 'NhapNguyenLieu';
const TWOFA_LIVE_URL = 'https://2fa.live/';
const SOCIAL_URL_TOKEN_RE = /(?:https?:\/\/[^\s|]+|(?:www\.)?(?:facebook\.com|fb\.com|fb\.me|m\.me|zalo\.me|t\.me|instagram\.com|threads\.net)\/[^\s|]+)/i;

function normalizeSocialUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^(www\.)?(facebook\.com|fb\.com|fb\.me|m\.me|zalo\.me|t\.me|instagram\.com|threads\.net)\//i.test(s)) {
    return 'https://' + s;
  }
  return s;
}

function splitLegacyContactFields(rawPhone, rawFbLink = '') {
  let phone = String(rawPhone ?? '').trim();
  let fbLink = String(rawFbLink ?? '').trim();
  if (phone) {
    const urlMatch = phone.match(SOCIAL_URL_TOKEN_RE);
    if (urlMatch) {
      if (!fbLink) fbLink = normalizeSocialUrl(urlMatch[0]);
      phone = phone
        .replace(urlMatch[0], '')
        .replace(/^[\s|·,;:/\-]+|[\s|·,;:/\-]+$/g, '')
        .trim();
    }
  }
  if (fbLink) fbLink = normalizeSocialUrl(fbLink);
  return { phone, fbLink };
}

function todayVN(now = new Date()) {
  const vn = new Date(now.getTime() + 7 * 3600 * 1000);
  return vn.toISOString().slice(0, 10);
}

function parseISODateParts(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return { y, m, d, utc };
}

function isoToSerialDate(iso) {
  const parts = parseISODateParts(iso);
  if (!parts) throw new Error(`Ngày không hợp lệ: ${iso}`);
  return String(Math.round((parts.utc - EXCEL_EPOCH_UTC) / MS_PER_DAY));
}

function formatISOToVN(iso) {
  const parts = parseISODateParts(iso);
  if (!parts) return iso || '';
  return `${String(parts.d).padStart(2, '0')}-${String(parts.m).padStart(2, '0')}-${parts.y}`;
}

function parseSheetDate(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) {
    const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return parseISODateParts(iso) ? iso : null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && parseISODateParts(s)) return s;
  return null;
}

function addDaysISO(iso, days) {
  const parts = parseISODateParts(iso);
  if (!parts) throw new Error(`Ngày không hợp lệ: ${iso}`);
  return new Date(parts.utc + days * MS_PER_DAY).toISOString().slice(0, 10);
}

function diffDaysISO(targetISO, baseISO) {
  const t = parseISODateParts(targetISO);
  const b = parseISODateParts(baseISO);
  if (!t || !b) return null;
  return Math.round((t.utc - b.utc) / MS_PER_DAY);
}

function legacyCalendarAddMonthsISO(buyISO, months) {
  const parts = parseISODateParts(buyISO);
  if (!parts || !Number.isFinite(months)) return null;
  const totalMonths = (parts.y * 12 + (parts.m - 1)) + months;
  const ny = Math.floor(totalMonths / 12);
  const nm = (totalMonths % 12) + 1;
  const maxDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(parts.d, maxDay);
  return `${ny}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

function addMonthsEstimateISO(buyISO, months) {
  const parts = parseISODateParts(buyISO);
  if (!parts || !Number.isFinite(months)) return null;
  return addDaysISO(buyISO, Math.round(months * DAYS_PER_MONTH));
}

function resolveOrderEndISO(buyDateISO, monthsRaw, rawEndISO = '') {
  const cleanEnd = rawEndISO && parseISODateParts(rawEndISO) ? rawEndISO : '';
  if (!buyDateISO || !parseISODateParts(buyDateISO)) return cleanEnd;
  const mStr = String(monthsRaw ?? '').trim();
  if (/^\d+$/.test(mStr)) {
    const months = Number(mStr);
    if (months > 0 && months <= 240) {
      const legacyCalEnd = legacyCalendarAddMonthsISO(buyDateISO, months);
      if (!cleanEnd || cleanEnd === legacyCalEnd) {
        return addMonthsEstimateISO(buyDateISO, months);
      }
    }
  } else {
    const dayMatch = mStr.match(/^(\d+)\s*(ngày|ngay|n|d)\b/i);
    if (dayMatch && !cleanEnd) {
      const days = Number(dayMatch[1]);
      if (days > 0) return addDaysISO(buyDateISO, days);
    }
  }
  return cleanEnd;
}

function sanitizeText(val) {
  const s = String(val ?? '').trim();
  // Prevent spreadsheet formula injection on user text fields
  if (/^[=+\-@]/.test(s)) return `'${s}`;
  return s;
}

function cleanPrice(val, fieldName) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  const digits = s.replace(/[.\s,]/g, '');
  if (!/^\d+$/.test(digits)) throw new Error(`${fieldName} phải là số nguyên (ví dụ: 700 hoặc 1250)`);
  return String(Number(digits));
}

function normalizeCustomerKey(order) {
  const item = (order.product || '').trim().toLowerCase();
  const contact = splitLegacyContactFields(order.phone, order.fbLink);
  const id =
    (order.customerEmail || '').trim().toLowerCase() ||
    contact.phone.replace(/\D/g, '') ||
    contact.fbLink.toLowerCase() ||
    (order.customerName || '').trim().toLowerCase().replace(/^anh\s+|^chị\s+|^cô\s+|^thầy\s+/i, '');
  return id && item ? `${id}|${item}` : '';
}

function parseSheetRows(rows, todayISO = todayVN(), syncedMap = {}) {
  const kpiRow = rows[4] || [];
  const kpis = {
    revenue: kpiRow[3] || '0',
    totalOrders: kpiRow[5] || '0',
    totalCost: kpiRow[7] || '0',
    profit: kpiRow[9] || '0',
  };

  let nextEmptyRow = Math.max(8, rows.length + 1);
  const orders = [];

  for (let i = 7; i < rows.length; i++) {
    const r = rows[i] || [];
    const rowNumber = i + 1;
    const customerName = String(r[2] ?? '').trim();
    if (!customerName) {
      if (rowNumber < nextEmptyRow) nextEmptyRow = rowNumber;
      continue;
    }
    const buyDateRaw = String(r[8] ?? '').trim();
    const buyDateISO = parseSheetDate(buyDateRaw);
    const monthsRaw = String(r[9] ?? '').trim();
    const endDateRaw = String(r[10] ?? '').trim();
    const parsedEndISO = parseSheetDate(endDateRaw);
    const endDateISO = resolveOrderEndISO(buyDateISO, monthsRaw, parsedEndISO) || parsedEndISO;
    const endDateDisplay = endDateISO && endDateISO !== parsedEndISO ? formatISOToVN(endDateISO) : endDateRaw;
    const daysLeft = endDateISO ? diffDaysISO(endDateISO, todayISO) : null;
    const syncBase = `${rowNumber}:${endDateISO || ''}`;

    const contact = splitLegacyContactFields(r[4], r[15]);
    orders.push({
      rowNumber,
      stt: String(r[1] ?? '').trim(),
      customerName,
      product: String(r[3] ?? '').trim(),
      phone: contact.phone,
      fbLink: contact.fbLink,
      channel: String(r[5] ?? '').trim(),
      salePrice: String(r[6] ?? '').trim(),
      costPrice: String(r[7] ?? '').trim(),
      buyDate: buyDateRaw,
      buyDateISO,
      months: monthsRaw,
      endDate: endDateDisplay,
      endDateISO,
      daysLeft,
      source: String(r[11] ?? '').trim(),
      customerEmail: String(r[12] ?? '').trim(),
      famEmail: String(r[13] ?? '').trim(),
      note: String(r[14] ?? '').trim(),
      syncedBefore3d: syncedMap[`${syncBase}:3`] || null,
      syncedOnDay: syncedMap[`${syncBase}:0`] || null,
    });
  }

  // Mark expired orders that already have a newer active renewal row
  const activeByKey = new Map();
  for (const o of orders) {
    if (o.daysLeft !== null && o.daysLeft >= 0) {
      const k = normalizeCustomerKey(o);
      if (k) activeByKey.set(k, o.rowNumber);
    }
  }
  for (const o of orders) {
    if (o.daysLeft !== null && o.daysLeft < 0) {
      const k = normalizeCustomerKey(o);
      const newer = k ? activeByKey.get(k) : null;
      if (newer && newer !== o.rowNumber) o.renewedByRow = newer;
    }
  }

  const dataHash = crypto
    .createHash('sha1')
    .update(JSON.stringify({ kpis, orders }))
    .digest('hex')
    .slice(0, 12);

  return { kpis, nextEmptyRow, orders, dataHash };
}

function buildBatchRowWrite(rowNumber, input) {
  if (!Number.isInteger(rowNumber) || rowNumber < 8) {
    throw new Error('Số dòng ghi vào Sheet không hợp lệ');
  }
  const customerName = sanitizeText(input.customerName);
  if (!customerName) throw new Error('Vui lòng nhập Tên Khách Hàng');

  const product = sanitizeText(input.product);
  if (!product) throw new Error('Vui lòng nhập Mặt Hàng / Nội dung cần nhắc');

  const channel = sanitizeText(input.channel ?? 'Zalo') || 'Zalo';

  const buyDateISO = String(input.buyDate ?? '').trim();
  if (!parseISODateParts(buyDateISO)) throw new Error('Ngày Mua không hợp lệ (YYYY-MM-DD)');

  const monthsStr = String(input.months ?? '').trim();
  const customEndISO = String(input.customEndDate ?? '').trim();
  let monthsCell = '';
  // shortcut: rows > 500 show raw serial until formatted, extend sheet formatting at 500 rows
  let endFormulaOrSerial = '';
  let resolvedEndISO = null;

  const dayMatch = monthsStr.match(/^(\d+)\s*(ngày|ngay|n|d)\b/i);
  if (dayMatch) {
    const days = Number(dayMatch[1]);
    monthsCell = `${days} ngày`;
    resolvedEndISO = customEndISO || addDaysISO(buyDateISO, days);
    endFormulaOrSerial = isoToSerialDate(resolvedEndISO);
  } else if (monthsStr !== '') {
    const months = Number(monthsStr);
    if (!Number.isInteger(months) || months <= 0 || months > 240) {
      throw new Error('Thời Hạn (Tháng) phải là số nguyên dương (1 - 240)');
    }
    monthsCell = String(months);
    endFormulaOrSerial = `=IF(AND(ISNUMBER(I${rowNumber}); ISNUMBER(J${rowNumber})); I${rowNumber}+J${rowNumber}*${DAYS_PER_MONTH}; "")`;
    resolvedEndISO = addMonthsEstimateISO(buyDateISO, months);
  } else if (customEndISO !== '') {
    endFormulaOrSerial = isoToSerialDate(customEndISO);
    resolvedEndISO = customEndISO;
  } else {
    throw new Error('Vui lòng nhập Thời Hạn hoặc chọn Ngày Kết Thúc / Ngày Hẹn Nhắc');
  }

  const contact = splitLegacyContactFields(input.phone, input.fbLink);
  const phoneCell = contact.phone ? (/^[0+=]/.test(contact.phone) ? `'${contact.phone}` : sanitizeText(contact.phone)) : '';
  const fbLinkCell = contact.fbLink ? sanitizeText(contact.fbLink) : '';

  const rowValues = [
    customerName,
    product,
    phoneCell,
    channel,
    cleanPrice(input.salePrice, 'Giá Bán'),
    cleanPrice(input.costPrice, 'Giá Nhập'),
    isoToSerialDate(buyDateISO),
    monthsCell,
    endFormulaOrSerial,
    sanitizeText(input.source),
    sanitizeText(input.customerEmail),
    sanitizeText(input.famEmail),
    sanitizeText(input.note),
    fbLinkCell,
  ];

  return {
    ops: [{ op: 'write', range: `'Trang tính1'!C${rowNumber}:P${rowNumber}`, data: [rowValues] }],
    resolvedEndISO,
  };
}

function buildReminderPlans(order, todayISO = todayVN(), { forceSingle = false } = {}) {
  if (!order.endDateISO) return [];
  const plans = [];
  for (const offsetDays of [3, 0]) {
    const targetDate = addDaysISO(order.endDateISO, -offsetDays);
    if (!forceSingle && diffDaysISO(targetDate, todayISO) < 0) continue;
    const syncKey = `${order.rowNumber}:${order.endDateISO}:${offsetDays}`;
    const prefix = offsetDays === 3 ? '[Còn 3 ngày]' : '[HẾT HẠN HÔM NAY]';
    const summary = `${prefix} ${order.customerName} - ${order.product}`;
    const contact = splitLegacyContactFields(order.phone, order.fbLink);
    const lines = [
      `Đơn hàng #${order.stt || order.rowNumber - 7} (Dòng ${order.rowNumber})`,
      `Khách hàng: ${order.customerName}`,
      `Mặt hàng: ${order.product}`,
      `Ngày kết thúc: ${formatISOToVN(order.endDateISO)}`,
      order.channel ? `Kênh mua: ${order.channel}` : '',
      contact.phone ? `SĐT: ${contact.phone}` : '',
      contact.fbLink ? `Liên hệ (FB): ${contact.fbLink}` : '',
      order.salePrice ? `Giá bán: ${order.salePrice}k` : '',
      order.customerEmail ? `Mail khách: ${order.customerEmail}` : '',
      order.famEmail ? `Mail Fam: ${order.famEmail}` : '',
      order.note ? `Lưu ý: ${order.note}` : '',
      `Google Sheet: https://docs.google.com/spreadsheets/d/1t1WTrgrfVv_WbUG-Zl2ORwwjGWzgV0XodD9WnNvp8ZE/edit#gid=0&range=C${order.rowNumber}`,
    ].filter(Boolean);

    plans.push({
      syncKey,
      offsetDays,
      targetDate,
      startRFC3339: `${targetDate}T08:00:00+07:00`,
      endRFC3339: `${targetDate}T08:30:00+07:00`,
      color: offsetDays === 3 ? '5' : '11',
      summary,
      description: lines.join('\n'),
    });
  }
  return plans;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, hash, salt) {
  if (!password || !hash || !salt) return false;
  const computed = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (computed.length !== expected.length) return false;
  return crypto.timingSafeEqual(computed, expected);
}

function createSessionToken(secret, email, nowMs = Date.now(), ttlMs = 7 * MS_PER_DAY) {
  const payload = Buffer.from(JSON.stringify({ email, exp: nowMs + ttlMs })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token, secret, nowMs = Date.now()) {
  if (!token || typeof token !== 'string' || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || typeof data.exp !== 'number' || data.exp <= nowMs) return null;
    return data;
  } catch {
    return null;
  }
}

function sanitizeAccountCell(val) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  // Preserve leading zeros and prevent spreadsheet formula injection on secrets/2FA
  if (/^[=+\-@0]/.test(s)) return `'${s}`;
  return s;
}

function cleanProfileDisplayName(raw, email = '') {
  const s = String(raw ?? '').trim();
  if (!s || s.includes('@')) return '';
  const em = String(email ?? '').trim().toLowerCase();
  if (em && s.toLowerCase().includes(em)) return '';
  return s.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function sanitizeBrowserProfileLabel(dir, rawName, gaiaName, email, browser = 'Chrome') {
  const cleanDir = String(dir ?? '').trim();
  const isEdge = String(browser ?? '').trim().toLowerCase() === 'edge';
  const prefix = isEdge && cleanDir.toLowerCase() === 'default' ? 'Edge Default' : cleanDir;
  const raw = String(rawName ?? '').trim();
  const cleanName = raw.includes('@')
    ? cleanProfileDisplayName(gaiaName, email)
    : (cleanProfileDisplayName(raw, email) || cleanProfileDisplayName(gaiaName, email));
  if (!prefix) return cleanName;
  return cleanName ? `${prefix} · ${cleanName}` : prefix;
}

function formatAccountDuration(val) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  return /^\d+$/.test(s) ? `${s} tháng` : s;
}

function formatAccountDateVN(val) {
  const s = String(val ?? '').trim();
  if (!s) return '';
  const iso = parseSheetDate(s);
  return iso ? formatISOToVN(iso) : s;
}

function buildAccountsSheetOps(accounts, sheetName = ACCOUNTS_SHEET_NAME) {
  const headerRow = [
    'STT',
    'Hồ sơ',
    'Dịch vụ',
    'Hạng TK',
    'Tài khoản',
    'Mật khẩu',
    'Passkey',
    'Chuỗi 2FA',
    'Số điện thoại',
    'Email xác minh',
    'Ngày kích hoạt',
    'Thời gian sử dụng',
    'Ngày hết hạn',
    'Nhóm gia đình',
    'Ghi chú',
    'Cập nhật lúc',
  ];
  const valid = (Array.isArray(accounts) ? accounts : []).filter(
    (a) =>
      a &&
      [
        a.profile,
        a.service,
        a.tier,
        a.username,
        a.password,
        a.passkey,
        a.twoFa,
        a.phone,
        a.recoveryEmail,
        a.activatedAt,
        a.duration,
        a.expiresAt,
        a.familyMembers,
        a.note,
      ].some((v) => String(v || '').trim() !== '')
  );
  const rows = valid.map((a, idx) => [
    String(idx + 1),
    sanitizeAccountCell(a.profile),
    sanitizeAccountCell(a.service),
    sanitizeAccountCell(a.tier),
    sanitizeAccountCell(a.username),
    sanitizeAccountCell(a.password),
    sanitizeAccountCell(a.passkey),
    sanitizeAccountCell(a.twoFa),
    sanitizeAccountCell(a.phone),
    sanitizeAccountCell(a.recoveryEmail),
    sanitizeAccountCell(formatAccountDateVN(a.activatedAt)),
    sanitizeAccountCell(formatAccountDuration(a.duration)),
    sanitizeAccountCell(formatAccountDateVN(a.expiresAt)),
    sanitizeAccountCell(a.familyMembers),
    sanitizeAccountCell(a.note),
    sanitizeAccountCell(a.updatedAt || ''),
  ]);
  const matrix = [headerRow, ...rows];
  return {
    sheetName,
    headerRow,
    rows,
    ops: [{ op: 'write', range: `'${sheetName}'!A1:P${matrix.length}`, data: matrix }],
  };
}

function calculateProRataRefund({
  salePriceVnd = 0,
  buyDateISO = '',
  endDateISO = '',
  totalDaysInput = null,
  usedUntilISO = '',
  usedDaysInput = null,
} = {}) {
  const hasTotalInput = totalDaysInput !== null && totalDaysInput !== undefined && String(totalDaysInput).trim() !== '';
  const totalDays = hasTotalInput
    ? Math.round(Number(totalDaysInput))
    : (buyDateISO && endDateISO ? diffDaysISO(endDateISO, buyDateISO) : null);

  if (!Number.isFinite(totalDays) || totalDays <= 0) {
    return {
      valid: false,
      reason: 'invalid_total_days',
      totalDays: 0,
      usedDays: 0,
      remainingDays: 0,
      usedAmount: 0,
      refundExact: 0,
      refundRounded1k: 0,
    };
  }

  const hasUsedInput = usedDaysInput !== null && usedDaysInput !== undefined && String(usedDaysInput).trim() !== '';
  const rawUsedDays = hasUsedInput
    ? Math.round(Number(usedDaysInput))
    : (buyDateISO && usedUntilISO ? diffDaysISO(usedUntilISO, buyDateISO) : null);

  if (rawUsedDays === null || !Number.isFinite(rawUsedDays)) {
    return {
      valid: false,
      reason: 'missing_used_days',
      totalDays,
      usedDays: 0,
      remainingDays: totalDays,
      usedAmount: 0,
      refundExact: 0,
      refundRounded1k: 0,
    };
  }

  if (rawUsedDays < 0) {
    return {
      valid: false,
      reason: 'used_before_buy',
      rawUsedDays,
      totalDays,
      usedDays: 0,
      remainingDays: totalDays,
      usedAmount: 0,
      refundExact: 0,
      refundRounded1k: 0,
    };
  }

  const usedDays = Math.min(totalDays, rawUsedDays);
  const remainingDays = Math.max(0, totalDays - usedDays);
  const price = Math.max(0, Math.round(Number(salePriceVnd) || 0));
  const refundExact = Math.round((price * remainingDays) / totalDays);
  const usedAmount = Math.max(0, price - refundExact);
  const refundRounded1k = Math.round(refundExact / 1000) * 1000;
  const dailyRate = Math.round(price / totalDays);

  return {
    valid: true,
    isExpired: rawUsedDays >= totalDays,
    rawUsedDays,
    totalDays,
    usedDays,
    remainingDays,
    dailyRate,
    usedAmount,
    refundExact,
    refundRounded1k,
    remainRatio: remainingDays / totalDays,
  };
}

function summarizeRefundImpact(refunds, { deductRefunds = true, fromISO = '', toISO = '' } = {}) {
  const list = Array.isArray(refunds) ? refunds : [];
  let totalCount = 0;
  let totalRefundVnd = 0;
  let enabledCount = 0;
  let enabledRefundVnd = 0;

  for (const r of list) {
    if (!r) continue;
    const amt = Math.max(0, Math.round(Number(r.refundAmount) || 0));
    if (amt <= 0) continue;
    const refDate = String(r.refundDate || '').trim();
    if (fromISO && (!refDate || refDate < fromISO)) continue;
    if (toISO && (!refDate || refDate > toISO)) continue;
    totalCount += 1;
    totalRefundVnd += amt;
    if (r.enabled !== false) {
      enabledCount += 1;
      enabledRefundVnd += amt;
    }
  }

  return {
    totalCount,
    totalRefundVnd,
    enabledCount,
    enabledRefundVnd,
    appliedDeductionVnd: deductRefunds ? enabledRefundVnd : 0,
  };
}

function buildRefundsSheetOps(refunds, sheetName = REFUNDS_SHEET_NAME) {
  const headerRow = [
    'STT',
    'Ngày hoàn',
    'Khách hàng / Gói',
    'Mặt hàng',
    'Giá mua gốc (VNĐ)',
    'Ngày mua',
    'Tổng ngày gói',
    'Số ngày đã dùng',
    'Số tiền hoàn (VNĐ)',
    'Tính vào DT-Lãi',
    'Ghi chú',
    'Cập nhật lúc',
  ];
  const valid = (Array.isArray(refunds) ? refunds : []).filter(
    (r) => r && (Math.round(Number(r.refundAmount) || 0) > 0 || String(r.subject || '').trim() !== '')
  );
  const rows = valid.map((r, idx) => [
    String(idx + 1),
    sanitizeAccountCell(formatAccountDateVN(r.refundDate)),
    sanitizeAccountCell(r.subject),
    sanitizeAccountCell(r.product),
    sanitizeAccountCell(r.salePriceVnd ? String(Math.round(Number(r.salePriceVnd) || 0)) : ''),
    sanitizeAccountCell(formatAccountDateVN(r.buyDate)),
    sanitizeAccountCell(r.totalDays ? String(r.totalDays) : ''),
    sanitizeAccountCell(r.usedDays !== undefined && r.usedDays !== null && r.usedDays !== '' ? String(r.usedDays) : ''),
    sanitizeAccountCell(r.refundAmount ? String(Math.round(Number(r.refundAmount) || 0)) : '0'),
    r.enabled !== false ? 'Bật' : 'Tắt',
    sanitizeAccountCell(r.note),
    sanitizeAccountCell(r.updatedAt || ''),
  ]);
  const matrix = [headerRow, ...rows];
  return {
    sheetName,
    headerRow,
    rows,
    ops: [{ op: 'write', range: `'${sheetName}'!A1:L${matrix.length}`, data: matrix }],
  };
}

const MATERIAL_STATUS_LABELS = {
  stock: 'Sẵn kho',
  active: 'Đang dùng',
  used: 'Đã dùng hết',
};

function parseMaterialVndInput(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return 0;
    return Math.round(val);
  }
  const s = String(val).trim().replace(/\s+/g, '').replace(/đ|vnđ|vnd/gi, '');
  if (!s || s.startsWith('-')) return 0;
  const kMatch = s.match(/^(\d+(?:[.,]\d+)?)k$/i);
  if (kMatch) {
    const n = parseFloat(kMatch[1].replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : 0;
  }
  const hasSeparator = /[.,]/.test(s);
  const rawNum = parseFloat(s.replace(/\./g, '').replace(/,/g, ''));
  if (!Number.isFinite(rawNum) || rawNum <= 0) return 0;
  if (!hasSeparator && rawNum < 10000) return Math.round(rawNum * 1000);
  return Math.round(rawNum);
}

function normalizeMaterialRecord(m = {}, fallbackDateISO = '') {
  const rawStatus = String(m.status || '').trim().toLowerCase();
  const status = rawStatus === 'stock' || rawStatus === 'used' ? rawStatus : 'active';
  const rawQty = Number(m.quantity);
  const quantity = Number.isFinite(rawQty) && rawQty >= 1 ? Math.round(rawQty) : 1;
  const rawDate = String(m.purchaseDate || '').trim();
  const purchaseDate = parseSheetDate(rawDate) || fallbackDateISO || todayVN();
  const rawPrice = m.priceVnd ?? m.costPrice ?? m.price ?? 0;
  const priceVnd = typeof rawPrice === 'number'
    ? (Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice) : 0)
    : parseMaterialVndInput(rawPrice);
  const rawId = String(m.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return {
    id: rawId || `mat_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    purchaseDate,
    type: String(m.type || '').trim(),
    name: String(m.name || '').trim(),
    quantity,
    priceVnd,
    source: String(m.source || '').trim(),
    account: String(m.account || '').trim(),
    password: String(m.password ?? ''),
    twoFa: String(m.twoFa || '').trim(),
    status,
    enabled: m.enabled !== false,
    note: String(m.note || '').trim(),
    updatedAt: String(m.updatedAt || todayVN()),
  };
}

function summarizeMaterialCost(materials, { includeMaterials = true, fromISO = '', toISO = '' } = {}) {
  const list = Array.isArray(materials) ? materials : [];
  let totalCount = 0;
  let totalCostVnd = 0;
  let enabledCount = 0;
  let enabledCostVnd = 0;

  for (const m of list) {
    if (!m) continue;
    const cost = Math.max(0, Math.round(Number(m.priceVnd) || 0));
    const dt = String(m.purchaseDate || '').trim();
    if (fromISO && (!dt || dt < fromISO)) continue;
    if (toISO && (!dt || dt > toISO)) continue;
    totalCount += 1;
    totalCostVnd += cost;
    if (m.enabled !== false) {
      enabledCount += 1;
      enabledCostVnd += cost;
    }
  }

  return {
    totalCount,
    totalCostVnd,
    enabledCount,
    enabledCostVnd,
    appliedCostVnd: includeMaterials ? enabledCostVnd : 0,
  };
}

function buildMaterialsSheetOps(materials, sheetName = MATERIALS_SHEET_NAME) {
  const headerRow = [
    'STT',
    'Ngày nhập',
    'Loại hình',
    'Tên nguyên liệu',
    'Số lượng',
    'Giá nhập (VNĐ)',
    'Nguồn nhập',
    'Tài khoản',
    'Mật khẩu',
    '2FA / Khôi phục',
    'Trạng thái',
    'Tính vào vốn',
    'Ghi chú',
    'Cập nhật lúc',
  ];
  const valid = (Array.isArray(materials) ? materials : []).filter(
    (m) =>
      m &&
      (Math.round(Number(m.priceVnd) || 0) > 0 ||
        [m.type, m.name, m.source, m.account, m.password, m.twoFa, m.note].some((v) => String(v || '').trim() !== ''))
  );
  const rows = valid.map((m, idx) => {
    const qty = Number.isFinite(Number(m.quantity)) && Number(m.quantity) >= 1 ? Math.round(Number(m.quantity)) : 1;
    const price = Math.max(0, Math.round(Number(m.priceVnd) || 0));
    const statusLabel = MATERIAL_STATUS_LABELS[m.status] || MATERIAL_STATUS_LABELS.active;
    return [
      String(idx + 1),
      sanitizeAccountCell(formatAccountDateVN(m.purchaseDate)),
      sanitizeAccountCell(m.type),
      sanitizeAccountCell(m.name),
      String(qty),
      String(price),
      sanitizeAccountCell(m.source),
      sanitizeAccountCell(m.account),
      sanitizeAccountCell(m.password),
      sanitizeAccountCell(m.twoFa),
      statusLabel,
      m.enabled !== false ? 'Bật' : 'Tắt',
      sanitizeAccountCell(m.note),
      sanitizeAccountCell(m.updatedAt || ''),
    ];
  });
  const matrix = [headerRow, ...rows];
  return {
    sheetName,
    headerRow,
    rows,
    ops: [{ op: 'write', range: `'${sheetName}'!A1:N${matrix.length}`, data: matrix }],
  };
}

function foldSearchText(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .trim();
}

function stripDigits(s) {
  return String(s ?? '').replace(/\D+/g, '');
}

function matchOrderCustomerInfo(order, rawQuery) {
  if (!order) return null;
  const qFold = foldSearchText(rawQuery);
  if (!qFold) return null;
  const rawTrimmed = String(rawQuery ?? '').trim();
  const qDigits = stripDigits(rawQuery);
  const checkPhoneDigits = qDigits.length >= 4 && /^[\d\s.\-+()]+$/.test(rawTrimmed);

  const fields = [
    { key: 'customerEmail', label: 'Mail khách', val: order.customerEmail },
    { key: 'famEmail', label: 'Mail Fam', val: order.famEmail },
    { key: 'customerName', label: 'Tên khách', val: order.customerName },
    { key: 'phone', label: 'SĐT', val: order.phone, allowDigits: true },
    { key: 'fbLink', label: 'Link FB', val: order.fbLink },
    { key: 'product', label: 'Mặt hàng', val: order.product },
    { key: 'source', label: 'Nguồn', val: order.source },
    { key: 'note', label: 'Ghi chú', val: order.note },
    { key: 'meta', label: 'Mã/Ngày', val: [order.endDateISO || order.endDate, order.buyDateISO, order.stt].filter(Boolean).join(' · ') },
  ];

  const matchedFields = [];
  for (const f of fields) {
    const valStr = String(f.val ?? '').trim();
    if (!valStr) continue;
    const fFold = foldSearchText(valStr);
    let isHit = fFold.includes(qFold);
    if (!isHit && f.allowDigits && checkPhoneDigits) {
      isHit = stripDigits(valStr).includes(qDigits);
    }
    if (isHit) {
      matchedFields.push({ key: f.key, label: f.label, value: valStr });
    }
  }

  if (!matchedFields.length) return null;
  return { rowNumber: order.rowNumber, matchedFields };
}

function findCustomerMatches(orders, rawQuery) {
  const results = [];
  for (const order of orders || []) {
    const match = matchOrderCustomerInfo(order, rawQuery);
    if (match) {
      results.push({
        order,
        rowNumber: order.rowNumber,
        matchedFields: match.matchedFields,
      });
    }
  }
  return results;
}

function stepJumpIndex(currentIndex, total, delta = 1) {
  if (!Number.isFinite(total) || total <= 0) return -1;
  const base = currentIndex >= 0 && currentIndex < total ? currentIndex : (delta >= 0 ? -1 : 0);
  return (((base + delta) % total) + total) % total;
}

const MISSED_REMINDER_DAYS_THRESHOLD = 3;

function buildMissedReminderKey(order) {
  if (!order || !order.rowNumber) return '';
  const endKey = String(order.endDateISO || order.endDate || '').trim();
  return `${order.rowNumber}:${endKey}`;
}

function classifyMissedReminders(orders, stateMap = {}, { thresholdDays = MISSED_REMINDER_DAYS_THRESHOLD } = {}) {
  const activeItems = [];
  const unremindedItems = [];
  const overdueUnremindedItems = [];
  const dueSoonUnremindedItems = [];
  const remindedItems = [];
  const dismissedItems = [];

  for (const o of orders || []) {
    if (!o || o.renewedByRow) continue;
    if (o.daysLeft === null || o.daysLeft === undefined || o.daysLeft === '') continue;
    const daysLeft = Number(o.daysLeft);
    if (!Number.isFinite(daysLeft) || daysLeft > thresholdDays) continue;

    const key = buildMissedReminderKey(o);
    const rec = stateMap && key ? stateMap[key] : null;
    const status = rec?.status === 'reminded'
      ? 'reminded'
      : rec?.status === 'dismissed'
        ? 'dismissed'
        : 'pending';

    const item = {
      order: o,
      key,
      rowNumber: o.rowNumber,
      daysLeft,
      isOverdue: daysLeft < 0,
      status,
      updatedAt: rec?.updatedAt || '',
    };

    if (status === 'dismissed') {
      dismissedItems.push(item);
      continue;
    }

    activeItems.push(item);
    if (status === 'reminded') {
      remindedItems.push(item);
    } else {
      unremindedItems.push(item);
      if (daysLeft < 0) overdueUnremindedItems.push(item);
      else dueSoonUnremindedItems.push(item);
    }
  }

  return {
    activeItems,
    unremindedItems,
    overdueUnremindedItems,
    dueSoonUnremindedItems,
    remindedItems,
    dismissedItems,
  };
}

function normalizeServiceDisplayName(rawProduct) {
  const raw = String(rawProduct ?? '').trim();
  if (!raw) return 'Gemini';
  const low = raw.toLowerCase();
  const map = {
    gemini: 'Gemini',
    google: 'Google',
    'google one': 'Google One',
    'google ai': 'Google AI',
    'chat gpt': 'ChatGPT',
    chatgpt: 'ChatGPT',
    office: 'Office',
    mathpix: 'Mathpix',
    netflix: 'Netflix',
    capcut: 'CapCut',
    canva: 'Canva',
    youtube: 'YouTube',
    spotify: 'Spotify',
    gmail: 'Gmail',
    github: 'GitHub',
    drive: 'Drive',
  };
  if (map[low]) return map[low];
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function isGoogleEcosystemService(service) {
  const low = String(service ?? '').trim().toLowerCase();
  if (!low) return false;
  if (low === 'google / gmail') return true;
  return /\b(gmail|google(?:\s*(?:one|ai))?|gemini|youtube|drive)\b/i.test(low);
}

function splitServiceTokens(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return [];
  return s
    .split(/\s*\+\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function mergeUnifiedService(curSvc, nextSvc) {
  let hasGoogle = false;
  const others = [];
  const seenOthers = new Set();
  for (const rawSrc of [curSvc, nextSvc]) {
    for (const tok of splitServiceTokens(rawSrc)) {
      if (isGoogleEcosystemService(tok)) {
        hasGoogle = true;
      } else {
        const norm = normalizeServiceDisplayName(tok);
        const low = norm.toLowerCase();
        if (norm && !seenOthers.has(low)) {
          seenOthers.add(low);
          others.push(norm);
        }
      }
    }
  }
  if (hasGoogle) {
    return others.length ? `Google / Gmail + ${others.join(' + ')}` : 'Google / Gmail';
  }
  return others.join(' + ');
}

function getTierRank(rawTier) {
  const t = String(rawTier ?? '').trim().toLowerCase();
  if (!t) return 0;
  if (t === 'free' || t === 'miễn phí' || t === 'mien phi') return 1;
  if (t === 'tài khoản gmail' || t === 'tai khoan gmail' || t === 'gmail') return 2;
  if (t === 'pro') return 10;
  if (/google\s*ai\s*ultra/i.test(t)) return /\(family\)/i.test(t) ? 42 : 40;
  if (/google\s*ai\s*pro/i.test(t)) {
    if (/5tb/i.test(t)) return 35;
    return /\(family\)/i.test(t) ? 32 : 30;
  }
  if (/google\s*ai\s*plus/i.test(t)) return /\(family\)/i.test(t) ? 24 : 22;
  return 20;
}

function mergeUnifiedTier(curTier, nextTier) {
  const cur = String(curTier ?? '').trim();
  const next = String(nextTier ?? '').trim();
  if (!cur) return next;
  if (!next) return cur;
  const rCur = getTierRank(cur);
  const rNext = getTierRank(next);
  if (rNext > rCur) return next;
  return cur;
}

function parseOrderSaleVnd(rawPrice) {
  const s = String(rawPrice ?? '').trim().replace(/[^\d]/g, '');
  if (!s) return 0;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 10000 ? n * 1000 : n;
}

function inferOrderPackageTier(order, { ultraEmails = new Set() } = {}) {
  if (!order) return 'Pro';
  const prod = String(order.product || '').trim().toLowerCase();
  const fam = String(order.famEmail || '').trim().toLowerCase();
  const cEmail = String(order.customerEmail || '').trim().toLowerCase();
  const note = String(order.note || '');
  const saleVnd = parseOrderSaleVnd(order.salePrice);

  if (prod === 'gemini' || (!prod && fam)) {
    const isUltra = ultraEmails.has(fam) || ultraEmails.has(cEmail) || saleVnd >= 1500000;
    if (isUltra) return fam ? 'Google AI Ultra (Family)' : 'Google AI Ultra';
    return fam ? 'Google AI Pro (Family)' : 'Google AI Pro';
  }
  if (prod === 'office') return fam ? 'Microsoft 365 Family' : 'Microsoft 365';
  if (prod === 'chat gpt' || prod === 'chatgpt') {
    if (/\bgo\b/i.test(note)) return 'ChatGPT Go';
    return fam ? 'ChatGPT Team' : 'ChatGPT Plus';
  }
  if (prod === 'mathpix') return 'Mathpix Pro';
  if (prod === 'netflix') return 'Netflix Premium';
  if (prod === 'capcut') return 'CapCut Pro';
  return 'Pro';
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function normalizeBase32TwoFa(raw) {
  const input = String(raw || '').trim();
  if (!input) {
    return { valid: false, normalized: '', isOtpAuthUri: false, bytes: new Uint8Array(0) };
  }

  let secretPart = input;
  let isOtpAuthUri = false;
  if (/^otpauth:\/\//i.test(input)) {
    isOtpAuthUri = true;
    const qMatch = input.match(/[?&]secret=([^&\s]+)/i);
    if (qMatch) {
      try {
        secretPart = decodeURIComponent(qMatch[1]);
      } catch {
        secretPart = qMatch[1];
      }
    } else {
      return { valid: false, normalized: '', isOtpAuthUri: true, bytes: new Uint8Array(0) };
    }
  }

  const normalized = secretPart.toUpperCase().replace(/[\s\-=]+/g, '');
  if (!/^[A-Z2-7]{16,}$/.test(normalized)) {
    return { valid: false, normalized, isOtpAuthUri, bytes: new Uint8Array(0) };
  }

  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < normalized.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(normalized[i]);
    if (idx === -1) {
      return { valid: false, normalized, isOtpAuthUri, bytes: new Uint8Array(0) };
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }

  return {
    valid: bytes.length >= 10,
    normalized,
    isOtpAuthUri,
    bytes: new Uint8Array(bytes),
  };
}

function generateTotpSync(rawSecret, timestampMs = Date.now(), stepSec = 30) {
  const parsed = normalizeBase32TwoFa(rawSecret);
  if (!parsed.valid) {
    return { valid: false, code: '', secondsLeft: 0, normalized: parsed.normalized };
  }

  const totalSec = Math.floor(timestampMs / 1000);
  const counter = Math.floor(totalSec / stepSec);
  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac('sha1', Buffer.from(parsed.bytes)).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const code = String(binCode % 1000000).padStart(6, '0');
  const secondsLeft = stepSec - (totalSec % stepSec);

  return { valid: true, code, secondsLeft, normalized: parsed.normalized };
}

function computeExpectedAccountEndISO(startISO, durationRaw) {
  if (!parseISODateParts(startISO)) return '';
  const dur = String(durationRaw || '').trim();
  if (!dur) return '';
  const dayMatch = dur.match(/^(\d+)\s*(?:ngay|ngày|d)\b/i);
  if (dayMatch) {
    const days = Number(dayMatch[1]);
    return days > 0 ? addDaysISO(startISO, days) : '';
  }
  const monthMatch = dur.match(/^(\d+)(?:\s*(?:thang|tháng|m))?$/i);
  if (monthMatch) {
    const months = Number(monthMatch[1]);
    return months > 0 ? addMonthsEstimateISO(startISO, months) : '';
  }
  return '';
}

function auditAccountHealth(acc, todayISO = todayVN()) {
  const profile = String(acc?.profile || '').trim();
  const username = String(acc?.username || '').trim();
  const password = String(acc?.password || '');
  const passkey = String(acc?.passkey || '').trim();
  const twoFaRaw = String(acc?.twoFa || '').trim();
  const phone = String(acc?.phone || '').trim();
  const recoveryEmail = String(acc?.recoveryEmail || '').trim();
  const tier = String(acc?.tier || '').trim();
  const activatedAt = String(acc?.activatedAt || '').trim();
  const duration = String(acc?.duration || '').trim();
  const expiresAt = String(acc?.expiresAt || '').trim();

  const hasProfile = Boolean(profile);
  const hasPassword = Boolean(password);
  const hasPasskey = Boolean(passkey);
  const hasTwoFa = Boolean(twoFaRaw);
  const twoFaCheck = normalizeBase32TwoFa(twoFaRaw);
  const twoFaValid = hasTwoFa && twoFaCheck.valid;
  const hasPhone = Boolean(phone);
  const hasRecoveryEmail = Boolean(recoveryEmail);
  const profileSyncedWithEmail = Boolean(hasProfile && username && /@/.test(username));
  const hasTier = Boolean(tier);
  const hasExpiry = Boolean(parseISODateParts(expiresAt));
  const daysLeft = hasExpiry ? diffDaysISO(expiresAt, todayISO) : null;
  const isExpired = daysLeft !== null && daysLeft < 0;
  const isExpiringSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 30;

  let dateConsistent = true;
  if (activatedAt && duration && hasExpiry) {
    const expectedEnd = computeExpectedAccountEndISO(activatedAt, duration);
    if (expectedEnd) {
      const gap = diffDaysISO(expiresAt, expectedEnd);
      if (gap !== null && Math.abs(gap) > 15) dateConsistent = false;
    }
  }

  const issues = [];
  if (hasTwoFa && !twoFaValid) issues.push('Sai 2FA');
  else if (!hasTwoFa) issues.push('Thiếu 2FA');
  if (!hasPassword) issues.push('Thiếu MK');
  if (!hasTier) issues.push('Thiếu gói');
  if (!hasExpiry) issues.push('Thiếu hạn');
  else if (!dateConsistent) issues.push('Lệch hạn');
  if (isExpired) issues.push('Quá hạn');

  return {
    hasProfile,
    hasPassword,
    hasPasskey,
    hasTwoFa,
    twoFaValid,
    twoFaNormalized: twoFaCheck.normalized,
    hasPhone,
    hasRecoveryEmail,
    profileSyncedWithEmail,
    hasTier,
    hasExpiry,
    daysLeft,
    isExpired,
    isExpiringSoon,
    dateConsistent,
    issues,
  };
}

function dedupeFamilyMemberLines(lines) {
  const byEmailIdx = new Map();
  const byOwnerEmailIdx = new Map();
  const byLineSet = new Set();
  const out = [];
  const emailInParensRe = /\(([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\)/;
  const emailPlainRe = /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/;

  const expanded = [];
  for (const raw of lines || []) {
    const line = String(raw || '').trim();
    if (!line) continue;
    const fellowMatch = line.match(/^Thành\s*viên\s*cùng\s*nhóm\s*:\s*(.+)$/i);
    if (fellowMatch) {
      for (const seg of fellowMatch[1].split(/\s+·\s+/)) {
        const clean = seg.trim();
        if (clean) expanded.push(clean);
      }
      continue;
    }
    expanded.push(line);
  }

  for (const line of expanded) {
    const isOwnerLine = /^Chủ\s*nhóm\s*:/i.test(line);
    if (isOwnerLine) {
      const om = line.match(emailPlainRe);
      if (om) {
        const ownerKey = om[1].toLowerCase();
        let nextLine = line;
        if (byEmailIdx.has(ownerKey)) {
          const prevIdx = byEmailIdx.get(ownerKey);
          const prevLine = out[prevIdx] || '';
          const prevPm = prevLine.match(/^(.*?)\s*\(([^()]*@[^()]*)\)/);
          const prevName = prevPm ? prevPm[1].trim() : '';
          if (prevName && !nextLine.includes('(')) {
            nextLine = `Chủ nhóm: ${om[1]} (${prevName})`;
          }
          out[prevIdx] = null;
          byEmailIdx.delete(ownerKey);
        }
        if (byOwnerEmailIdx.has(ownerKey)) {
          const idx = byOwnerEmailIdx.get(ownerKey);
          if (nextLine.length > out[idx].length) out[idx] = nextLine;
          continue;
        }
        byOwnerEmailIdx.set(ownerKey, out.length);
        out.push(nextLine);
        continue;
      }
    }
    const m = !isOwnerLine ? line.match(emailInParensRe) : null;
    if (m) {
      const emailKey = m[1].toLowerCase();
      if (byOwnerEmailIdx.has(emailKey)) {
        const ownerIdx = byOwnerEmailIdx.get(emailKey);
        const curOwner = out[ownerIdx] || '';
        if (!curOwner.includes('(')) {
          const nameBefore = line.slice(0, m.index).trim();
          if (nameBefore) {
            const ownerEmailMatch = curOwner.match(emailPlainRe);
            if (ownerEmailMatch) {
              out[ownerIdx] = `Chủ nhóm: ${ownerEmailMatch[1]} (${nameBefore})`;
            }
          }
        }
        continue;
      }
      if (byEmailIdx.has(emailKey)) {
        const idx = byEmailIdx.get(emailKey);
        if (line.length > out[idx].length) {
          out[idx] = line;
        }
        continue;
      }
      byEmailIdx.set(emailKey, out.length);
      out.push(line);
      continue;
    }
    const low = line.toLowerCase();
    if (!byLineSet.has(low)) {
      byLineSet.add(low);
      out.push(line);
    }
  }
  return out.filter(Boolean);
}

function extractFamilyAccountsFromOrders(orders, { ultraEmails = new Set() } = {}) {
  const groups = new Map();
  const emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  for (const o of orders || []) {
    if (!o || o.renewedByRow) continue;
    const famRaw = String(o.famEmail || '').trim();
    if (!famRaw) continue;

    const famLower = famRaw.toLowerCase();
    const service = normalizeServiceDisplayName(o.product || 'Gemini');
    const gKey = `${famLower}|${service.toLowerCase()}`;

    if (!groups.has(gKey)) {
      groups.set(gKey, {
        service,
        username: famRaw,
        tier: '',
        rawMembers: [],
        buys: [],
        ends: [],
        maxMonths: 0,
        bestOrder: null,
      });
    }
    const grp = groups.get(gKey);
    const tier = inferOrderPackageTier(o, { ultraEmails });
    if (!grp.tier || (tier.includes('Ultra') && !grp.tier.includes('Ultra'))) {
      grp.tier = tier;
    }

    const custName = String(o.customerName || 'Khách').trim();
    const custEmail = String(o.customerEmail || '').trim();
    const primaryLabel = custEmail ? `${custName} (${custEmail})` : custName;
    if (primaryLabel) grp.rawMembers.push(primaryLabel);

    const noteEmails = String(o.note || '').match(emailRe) || [];
    for (const extraEmail of noteEmails) {
      const exLow = extraEmail.toLowerCase();
      if (exLow === famLower || exLow === custEmail.toLowerCase()) continue;
      grp.rawMembers.push(`${custName} (${extraEmail})`);
    }

    const buyISO = o.buyDateISO && parseISODateParts(o.buyDateISO) ? o.buyDateISO : '';
    const endISO = o.endDateISO && parseISODateParts(o.endDateISO) ? o.endDateISO : '';
    if (buyISO) grp.buys.push(buyISO);
    if (endISO) grp.ends.push(endISO);
    const mNum = Number(String(o.months || '').trim());
    if (Number.isInteger(mNum) && mNum > grp.maxMonths) grp.maxMonths = mNum;

    if (
      !grp.bestOrder ||
      (endISO && (!grp.bestOrder.endISO || endISO > grp.bestOrder.endISO || (endISO === grp.bestOrder.endISO && buyISO > grp.bestOrder.buyISO)))
    ) {
      grp.bestOrder = {
        buyISO,
        endISO,
        months: String(o.months || '').trim(),
      };
    }
  }

  return [...groups.values()].map((g) => {
    const members = dedupeFamilyMemberLines(g.rawMembers);
    const best = g.bestOrder || {};
    const activatedAt = best.buyISO || (g.buys.length ? g.buys.slice().sort()[0] : '');
    const duration = best.months || (g.maxMonths ? String(g.maxMonths) : '');
    const expiresAt = best.endISO || (g.ends.length ? g.ends.slice().sort().slice(-1)[0] : '');
    return {
      service: g.service,
      tier: g.tier || (g.service === 'Gemini' ? 'Google AI Pro (Family)' : 'Pro'),
      username: g.username,
      activatedAt,
      duration,
      expiresAt,
      familyMembers: members.join('\n'),
      note: '',
      isFamilyGroup: true,
    };
  });
}

function extractValidOrderPhone(raw) {
  const s = String(raw || '').trim();
  if (!s || /^https?:\/\/|facebook\.com|fb\.com|zalo\.me/i.test(s)) return '';
  if (!/^(\+?84|0)[35789][\d\s.\-]{7,11}$/.test(s)) return '';
  return s.replace(/[\s.\-]+/g, '');
}

function extractStandaloneAccountsFromOrders(orders, { ultraEmails = new Set(), familyAccounts = [] } = {}) {
  const familyMemberEmails = new Set();
  const emailRe = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  for (const acc of familyAccounts || []) {
    const u = String(acc?.username || '').trim().toLowerCase();
    if (u) familyMemberEmails.add(u);
    for (const m of String(acc?.familyMembers || '').match(emailRe) || []) {
      familyMemberEmails.add(m.toLowerCase());
    }
  }

  const standaloneMap = new Map();
  for (const o of orders || []) {
    if (!o || o.renewedByRow) continue;
    if (String(o.famEmail || '').trim()) continue;
    const emailRaw = String(o.customerEmail || '').trim();
    if (!emailRaw || !/@/.test(emailRaw)) continue;
    const emailLow = emailRaw.toLowerCase();
    if (familyMemberEmails.has(emailLow)) continue;

    const service = normalizeServiceDisplayName(o.product || 'Gemini');
    const key = `${emailLow}|${service.toLowerCase()}`;
    const buyISO = o.buyDateISO && parseISODateParts(o.buyDateISO) ? o.buyDateISO : '';
    const endISO = o.endDateISO && parseISODateParts(o.endDateISO) ? o.endDateISO : '';
    const tier = inferOrderPackageTier(o, { ultraEmails });
    const custName = String(o.customerName || 'Khách').trim();
    const note = `Khách lẻ · Đơn #${o.stt || o.rowNumber}`;
    const phone = extractValidOrderPhone(o.phone);

    const prev = standaloneMap.get(key);
    if (
      !prev ||
      (endISO && (!prev.expiresAt || endISO > prev.expiresAt || (endISO === prev.expiresAt && buyISO > prev.activatedAt)))
    ) {
      standaloneMap.set(key, {
        service,
        tier,
        username: emailRaw,
        phone: phone || prev?.phone || '',
        activatedAt: buyISO,
        duration: String(o.months || '').trim(),
        expiresAt: endISO,
        familyMembers: `${custName} (${emailRaw})`,
        note,
        isFamilyGroup: false,
      });
    } else if (!prev.phone && phone) {
      prev.phone = phone;
    }
  }
  return [...standaloneMap.values()];
}

function splitMemberLines(raw) {
  return String(raw || '')
    .split(/[\r\n]+/)
    .flatMap((line) => {
      const trimmed = line.trim();
      if (!trimmed) return [];
      if (/^Chủ\s*nhóm\s*:/i.test(trimmed)) return [trimmed];
      const fellowMatch = trimmed.match(/^Thành\s*viên\s*cùng\s*nhóm\s*:\s*(.+)$/i);
      if (fellowMatch) {
        return fellowMatch[1].split(/\s+·\s+/).map((s) => s.trim()).filter(Boolean);
      }
      return trimmed.split(/[;,]+/);
    })
    .map((s) => s.trim())
    .filter(Boolean);
}

function mergeProfileLabels(existingRaw, incomingRaw) {
  const parts = [];
  const seen = new Set();
  for (const src of [existingRaw, incomingRaw]) {
    for (const seg of String(src || '').split(/\s*\|\s*/)) {
      const clean = seg.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        parts.push(clean);
      }
    }
  }
  return parts.join(' | ');
}

function extractRecoveryEmailFromNote(note) {
  const m = String(note || '').match(/Khôi phục:\s*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
  return m ? m[1].trim() : '';
}

function isAccountDeleted(deletedKeys, key, uLow, rawSLow, service) {
  if (!deletedKeys || deletedKeys.size === 0) return false;
  if (deletedKeys.has(key) || deletedKeys.has(uLow)) return true;
  if (rawSLow && deletedKeys.has(`${uLow}|${rawSLow}`)) return true;
  if (isGoogleEcosystemService(service)) {
    if (
      deletedKeys.has(`${uLow}|gemini`) ||
      deletedKeys.has(`${uLow}|gmail`) ||
      deletedKeys.has(`${uLow}|google`) ||
      deletedKeys.has(`${uLow}|google / gmail`)
    ) {
      return true;
    }
  }
  return false;
}

function mergeAccountNotes(curNote, incNote) {
  const cur = String(curNote || '').trim();
  const inc = String(incNote || '').trim();
  if (!cur) return inc;
  if (!inc || cur === inc) return cur;
  if (/^Hồ sơ (Chrome|Edge)$/i.test(inc)) return cur;
  const parts = cur.split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
  const incLow = inc.toLowerCase();
  if (parts.some((p) => p.toLowerCase() === incLow || p.toLowerCase().includes(incLow))) {
    return cur;
  }
  if (/^Hồ sơ (Chrome|Edge)$/i.test(cur)) return inc;
  return `${cur} | ${inc}`;
}

function mergeDiscoveredAccounts(existingAccounts, seedAccounts = [], thirdArg = [], fourthArg = new Set()) {
  let derivedAccounts = [];
  let deletedKeys = new Set();
  if (Array.isArray(thirdArg)) {
    derivedAccounts = thirdArg;
    if (fourthArg instanceof Set) {
      deletedKeys = fourthArg;
    } else if (fourthArg && typeof fourthArg === 'object') {
      if (fourthArg.deletedKeys instanceof Set) deletedKeys = fourthArg.deletedKeys;
      else if (Array.isArray(fourthArg.deletedKeys)) deletedKeys = new Set(fourthArg.deletedKeys);
    }
  } else if (thirdArg instanceof Set) {
    deletedKeys = thirdArg;
  } else if (thirdArg && typeof thirdArg === 'object') {
    if (Array.isArray(thirdArg.derivedAccounts)) derivedAccounts = thirdArg.derivedAccounts;
    if (thirdArg.deletedKeys instanceof Set) deletedKeys = thirdArg.deletedKeys;
    else if (Array.isArray(thirdArg.deletedKeys)) deletedKeys = new Set(thirdArg.deletedKeys);
  }

  const out = [];
  const indexByKey = new Map();

  const applyRecord = (incoming, { isExisting = false } = {}) => {
    if (!incoming || typeof incoming !== 'object') return;
    const u = String(incoming.username || '').trim();
    const rawService = String(incoming.service || '').trim();
    const rawSLow = rawService.toLowerCase();
    const incNote = String(incoming.note || '').trim();
    const incRecovery = String(incoming.recoveryEmail || '').trim() || extractRecoveryEmailFromNote(incNote);

    if (!u) {
      if (isExisting) {
        const copy = { ...incoming };
        if (rawService) copy.service = mergeUnifiedService(rawService, '');
        if (!String(copy.recoveryEmail || '').trim() && incRecovery) copy.recoveryEmail = incRecovery;
        out.push(copy);
      }
      return;
    }

    const uLow = u.toLowerCase();
    const isEmail = uLow.includes('@');
    const unifiedNewSvc = mergeUnifiedService(rawService || 'Gemini', '');
    const key = isEmail ? uLow : `${uLow}|${unifiedNewSvc.toLowerCase()}`;

    if (!indexByKey.has(key)) {
      if (!isExisting && isAccountDeleted(deletedKeys, key, uLow, rawSLow, unifiedNewSvc)) return;
      const cleanMembers = dedupeFamilyMemberLines(splitMemberLines(incoming.familyMembers));
      const cleanRec = {
        ...(isExisting ? incoming : {}),
        id: String(incoming.id || `acc_${unifiedNewSvc.toLowerCase().replace(/[^a-z0-9]/g, '')}_${uLow.replace(/[^a-z0-9]/g, '_')}`),
        profile: mergeProfileLabels('', incoming.profile),
        service: unifiedNewSvc,
        tier: String(incoming.tier || '').trim(),
        username: u,
        password: String(incoming.password || ''),
        passkey: String(incoming.passkey || '').trim(),
        twoFa: String(incoming.twoFa || '').trim(),
        phone: String(incoming.phone || '').trim(),
        recoveryEmail: incRecovery,
        activatedAt: String(incoming.activatedAt || '').trim(),
        duration: String(incoming.duration || '').trim(),
        expiresAt: String(incoming.expiresAt || '').trim(),
        familyMembers: cleanMembers.join('\n'),
        note: incNote,
        updatedAt: String(incoming.updatedAt || todayVN()),
      };
      indexByKey.set(key, out.length);
      out.push(cleanRec);
      return;
    }

    const idx = indexByKey.get(key);
    const cur = out[idx];
    // Mục người dùng đã tự sửa: dữ liệu tự dò chỉ bổ sung thành viên nhóm.
    if (cur.mt && !isExisting) {
      cur.familyMembers = dedupeFamilyMemberLines([
        ...splitMemberLines(cur.familyMembers),
        ...splitMemberLines(incoming.familyMembers),
      ]).join('\n');
      return;
    }
    cur.service = rawService ? mergeUnifiedService(cur.service, rawService) : mergeUnifiedService(cur.service, '');
    cur.profile = mergeProfileLabels(cur.profile, incoming.profile);

    const mergedMembers = dedupeFamilyMemberLines([
      ...splitMemberLines(cur.familyMembers),
      ...splitMemberLines(incoming.familyMembers),
    ]);
    cur.familyMembers = mergedMembers.join('\n');

    const incTier = String(incoming.tier || '').trim();
    cur.tier = mergeUnifiedTier(cur.tier, incTier);

    const actualMemberLines = mergedMembers.filter((line) => !/^(Chủ nhóm|Thành viên cùng nhóm)\s*:/i.test(line));
    const hasOwnerLine = mergedMembers.some((line) => /^Chủ nhóm\s*:/i.test(line));
    const isFam =
      Boolean(incoming.isFamilyGroup) ||
      /\(Family\)/i.test(cur.tier) ||
      /\(Family\)/i.test(incTier) ||
      (!hasOwnerLine && actualMemberLines.length > 1);
    if (isFam && actualMemberLines.length > 0) {
      if (cur.tier === 'Google AI Pro') cur.tier = 'Google AI Pro (Family)';
      else if (cur.tier === 'Google AI Ultra') cur.tier = 'Google AI Ultra (Family)';
    }

    if (!cur.password && incoming.password) cur.password = String(incoming.password);
    if (!cur.passkey && incoming.passkey) cur.passkey = String(incoming.passkey).trim();
    if (!cur.twoFa && incoming.twoFa) cur.twoFa = String(incoming.twoFa).trim();
    if (!cur.phone && incoming.phone) cur.phone = String(incoming.phone).trim();
    if (!cur.recoveryEmail && incRecovery) cur.recoveryEmail = incRecovery;

    if (!cur.activatedAt && incoming.activatedAt) cur.activatedAt = incoming.activatedAt;
    if (!cur.duration && incoming.duration) cur.duration = incoming.duration;
    if (!cur.expiresAt && incoming.expiresAt) cur.expiresAt = incoming.expiresAt;

    if (cur.activatedAt && cur.duration && cur.expiresAt && incoming.activatedAt && incoming.duration && incoming.expiresAt) {
      const curExpExpected = computeExpectedAccountEndISO(cur.activatedAt, cur.duration);
      const incExpExpected = computeExpectedAccountEndISO(incoming.activatedAt, incoming.duration);
      const curGap = curExpExpected ? diffDaysISO(cur.expiresAt, curExpExpected) : 0;
      const incGap = incExpExpected ? diffDaysISO(incoming.expiresAt, incExpExpected) : 999;
      if (curGap !== null && Math.abs(curGap) > 20 && incGap !== null && Math.abs(incGap) <= 15) {
        cur.activatedAt = incoming.activatedAt;
        cur.duration = incoming.duration;
        cur.expiresAt = incoming.expiresAt;
      }
    }

    cur.note = mergeAccountNotes(cur.note, incNote);
    if (!cur.recoveryEmail && cur.note) {
      const fromCurNote = extractRecoveryEmailFromNote(cur.note);
      if (fromCurNote) cur.recoveryEmail = fromCurNote;
    }
  };

  for (const a of existingAccounts || []) applyRecord(a, { isExisting: true });
  for (const s of seedAccounts || []) applyRecord(s, { isExisting: false });
  for (const d of derivedAccounts || []) applyRecord(d, { isExisting: false });
  return out;
}

function inferServiceFromLoginUrl(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return '';
  let host = raw.toLowerCase();
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    host = host.replace(/^https?:\/\//i, '').split(/[/?#:]/)[0];
  }
  host = host.replace(/^www\./, '');
  if (!host) return '';
  if (/(^|\.)(accounts|myaccount|mail|gemini|one)\.google\.com$|(^|\.)youtube\.com$/.test(host)) {
    return 'Google / Gmail';
  }
  if (/(^|\.)(openai|chatgpt)\.com$/.test(host)) return 'ChatGPT';
  if (/(^|\.)netflix\.com$/.test(host)) return 'Netflix';
  if (/(^|\.)canva\.com$/.test(host)) return 'Canva';
  if (/(^|\.)mathpix\.com$/.test(host)) return 'Mathpix';
  if (/(^|\.)capcut\.com$/.test(host)) return 'CapCut';
  if (/(^|\.)spotify\.com$/.test(host)) return 'Spotify';
  if (/^(login\.live\.com|login\.microsoftonline\.com|account\.microsoft\.com)$|(^|\.)(office|microsoft365)\.com$/.test(host)) {
    return 'Office';
  }
  return '';
}

function buildAccountCopyPipe3Text(acc) {
  if (!acc || typeof acc !== 'object') return '';
  const username = String(acc.username ?? acc.account ?? '').trim();
  const password = String(acc.password ?? '');
  const rawTwoFa = String(acc.twoFa ?? '').trim();
  if (!username && !password && !rawTwoFa) return '';
  const totp = rawTwoFa ? generateTotpSync(rawTwoFa) : { valid: false, normalized: '' };
  const twoFaOut = rawTwoFa ? (totp.normalized || rawTwoFa) : '';
  if (twoFaOut) return `${username}|${password}|${twoFaOut}`;
  if (password) return `${username}|${password}`;
  return username;
}

function buildAccountCopyQuick4Text(acc) {
  const pipe3 = buildAccountCopyPipe3Text(acc);
  if (!pipe3) return '';
  return `${pipe3}\nLink web lấy 2FA: ${TWOFA_LIVE_URL}`;
}

function extractEmailFromMemberLine(line) {
  const m = String(line || '').match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  return m ? m[0].trim().toLowerCase() : '';
}

function isFamilyMetaLine(line) {
  return /^(Chủ\s*nhóm|Thành\s*viên\s*cùng\s*nhóm)\s*:/i.test(String(line || '').trim());
}

function accountServiceMatchesProduct(accService, product) {
  const aNorm = normalizeServiceDisplayName(accService || 'Google / Gmail').toLowerCase();
  const pNorm = normalizeServiceDisplayName(product || 'Gemini').toLowerCase();
  if (aNorm === pNorm) return true;
  if (isGoogleEcosystemService(pNorm) && isGoogleEcosystemService(aNorm)) return true;
  return aNorm.split(/\s*\+\s*/).some((tok) => tok.trim() === pNorm);
}

function findFamilyAccountsForCustomerEmail(accounts, customerEmail, product = '') {
  const emailLow = String(customerEmail || '').trim().toLowerCase();
  if (!emailLow || !emailLow.includes('@')) return [];
  const list = Array.isArray(accounts) ? accounts : [];
  const matched = [];
  const seenIds = new Set();

  const pushMatch = (acc) => {
    if (!acc || !acc.username) return;
    const key = acc.id || String(acc.username).trim().toLowerCase();
    if (seenIds.has(key)) return;
    seenIds.add(key);
    matched.push(acc);
  };

  for (const acc of list) {
    if (!acc || !acc.username) continue;
    const ownerLow = String(acc.username || '').trim().toLowerCase();
    const lines = splitMemberLines(acc.familyMembers);
    if (ownerLow !== emailLow) {
      const hasMember = lines.some((line) => !isFamilyMetaLine(line) && extractEmailFromMemberLine(line) === emailLow);
      if (hasMember) pushMatch(acc);
    } else {
      const managerLine = lines.find((line) => /^Chủ\s*nhóm\s*:/i.test(line));
      const mgrEmail = managerLine ? extractEmailFromMemberLine(managerLine) : '';
      if (mgrEmail && mgrEmail !== emailLow) {
        const ownerAcc = list.find((a) => String(a?.username || '').trim().toLowerCase() === mgrEmail);
        if (ownerAcc) pushMatch(ownerAcc);
      }
    }
  }

  return matched.sort((a, b) => {
    const aProd = product ? (accountServiceMatchesProduct(a.service, product) ? 1 : 0) : 0;
    const bProd = product ? (accountServiceMatchesProduct(b.service, product) ? 1 : 0) : 0;
    if (aProd !== bProd) return bProd - aProd;
    const aFam = /\(Family\)|Family/i.test(a.tier || '') ? 1 : 0;
    const bFam = /\(Family\)|Family/i.test(b.tier || '') ? 1 : 0;
    if (aFam !== bFam) return bFam - aFam;
    return splitMemberLines(b.familyMembers).length - splitMemberLines(a.familyMembers).length;
  });
}

function reconcileOrderToAccounts(accounts, { prevOrder = null, nextOrder = null, allOrders = [], todayISO = todayVN() } = {}) {
  const out = (Array.isArray(accounts) ? accounts : []).map((a) => ({ ...a }));
  let changed = false;
  let removedFromFam = '';
  let addedToFam = '';

  const prevFamLow = String(prevOrder?.famEmail || '').trim().toLowerCase();
  const prevCustLow = String(prevOrder?.customerEmail || '').trim().toLowerCase();
  const nextFamRaw = String(nextOrder?.famEmail || '').trim();
  const nextFamLow = nextFamRaw.toLowerCase();
  const nextCustRaw = String(nextOrder?.customerEmail || '').trim();
  const nextCustLow = nextCustRaw.toLowerCase();
  const nextRowNum = Number(nextOrder?.rowNumber || prevOrder?.rowNumber || 0);

  // 1. Remove member from old Mail Fam if order moved away or customerEmail changed
  if (prevFamLow && prevCustLow && (prevFamLow !== nextFamLow || prevCustLow !== nextCustLow)) {
    const stillLinkedElsewhere = (Array.isArray(allOrders) ? allOrders : []).some((o) => {
      if (!o || o.renewedByRow) return false;
      if (nextRowNum && Number(o.rowNumber) === nextRowNum) return false;
      return (
        String(o.famEmail || '').trim().toLowerCase() === prevFamLow &&
        String(o.customerEmail || '').trim().toLowerCase() === prevCustLow
      );
    });
    if (!stillLinkedElsewhere) {
      const oldAcc = out.find((a) => String(a.username || '').trim().toLowerCase() === prevFamLow);
      if (oldAcc) {
        const beforeLines = splitMemberLines(oldAcc.familyMembers);
        const afterLines = beforeLines.filter(
          (line) => isFamilyMetaLine(line) || extractEmailFromMemberLine(line) !== prevCustLow
        );
        if (afterLines.length !== beforeLines.length) {
          oldAcc.familyMembers = afterLines.join('\n');
          oldAcc.updatedAt = todayISO;
          changed = true;
          removedFromFam = oldAcc.username;
        }
      }
    }
  }

  // 2. Add or update customer member inside target Mail Fam account
  const custName = String(nextOrder?.customerName || '').trim();
  if (nextFamLow && (nextCustLow || custName) && nextCustLow !== nextFamLow) {
    const memberLine = nextCustRaw
      ? (custName && custName.toLowerCase() !== nextCustLow ? `${custName} (${nextCustRaw})` : nextCustRaw)
      : custName;

    let targetAcc =
      out.find(
        (a) =>
          String(a.username || '').trim().toLowerCase() === nextFamLow &&
          accountServiceMatchesProduct(a.service, nextOrder?.product || 'Gemini')
      ) || out.find((a) => String(a.username || '').trim().toLowerCase() === nextFamLow);

    if (targetAcc) {
      const existingLines = splitMemberLines(targetAcc.familyMembers);
      const filtered = nextCustLow
        ? existingLines.filter((line) => isFamilyMetaLine(line) || extractEmailFromMemberLine(line) !== nextCustLow)
        : existingLines.filter((line) => line.toLowerCase() !== memberLine.toLowerCase());
      const merged = dedupeFamilyMemberLines([...filtered, memberLine]);
      const nextFamText = merged.join('\n');
      let nextTier = String(targetAcc.tier || '').trim();
      if (nextTier === 'Google AI Pro') nextTier = 'Google AI Pro (Family)';
      else if (nextTier === 'Google AI Ultra') nextTier = 'Google AI Ultra (Family)';
      else if (!nextTier && nextOrder?.product) {
        const inferred = inferOrderPackageTier(nextOrder);
        if (inferred) nextTier = inferred;
      }

      if (nextFamText !== String(targetAcc.familyMembers || '').trim() || nextTier !== String(targetAcc.tier || '').trim()) {
        targetAcc.familyMembers = nextFamText;
        targetAcc.tier = nextTier;
        targetAcc.updatedAt = todayISO;
        changed = true;
      }
      addedToFam = targetAcc.username;
    } else {
      const svc = mergeUnifiedService(nextOrder?.product || 'Google / Gmail', '');
      const inferredTier = nextOrder?.product ? inferOrderPackageTier(nextOrder) : '';
      const newAcc = {
        id: `acc_${svc.toLowerCase().replace(/[^a-z0-9]/g, '')}_${nextFamLow.replace(/[^a-z0-9]/g, '_')}`,
        profile: '',
        service: svc,
        tier: inferredTier,
        username: nextFamRaw,
        password: '',
        passkey: '',
        twoFa: '',
        phone: '',
        recoveryEmail: '',
        activatedAt: String(nextOrder?.buyDateISO || nextOrder?.buyDate || '').trim(),
        duration: String(nextOrder?.months || '').trim(),
        expiresAt: String(nextOrder?.endDateISO || nextOrder?.endDate || '').trim(),
        familyMembers: memberLine,
        note: 'Tạo tự động từ Mail Fam đơn hàng',
        updatedAt: todayISO,
      };
      out.unshift(newAcc);
      changed = true;
      addedToFam = newAcc.username;
    }
  }

  return { accounts: out, changed, addedToFam, removedFromFam };
}

function reconcileAccountFamilyToOrders(orders, accounts, { prevAccount = null, nextAccount = null } = {}) {
  const nextOrders = (Array.isArray(orders) ? orders : []).map((o) => ({ ...o }));
  const nextAccounts = (Array.isArray(accounts) ? accounts : []).map((a) => ({ ...a }));
  const updatedOrderRows = [];
  const clearedOrderRows = [];
  const movedFromAccounts = [];

  const famRaw = String(nextAccount?.username || '').trim();
  const famLow = famRaw.toLowerCase();
  const prevFamLow = String(prevAccount?.username || '').trim().toLowerCase();
  if (!famLow) {
    return { orders: nextOrders, accounts: nextAccounts, updatedOrderRows, clearedOrderRows, movedFromAccounts };
  }

  const collectEmails = (rawMembers, ownerLow) => {
    const set = new Set();
    for (const line of splitMemberLines(rawMembers)) {
      if (isFamilyMetaLine(line)) continue;
      const em = extractEmailFromMemberLine(line);
      if (em && em !== ownerLow) set.add(em);
    }
    return set;
  };

  const prevEmails = collectEmails(prevAccount?.familyMembers, prevFamLow || famLow);
  const nextEmails = collectEmails(nextAccount?.familyMembers, famLow);
  const nextSvc = nextAccount?.service || 'Google / Gmail';

  // 1. Sync active member emails -> matching orders' famEmail, and move out of old family group if newly added
  for (const em of nextEmails) {
    const isNewlyAdded = !prevEmails.has(em);
    const activeForEmail = nextOrders.filter(
      (o) => o && !o.renewedByRow && String(o.customerEmail || '').trim().toLowerCase() === em
    );
    const serviceMatched = activeForEmail.filter(
      (o) => !o.product || accountServiceMatchesProduct(nextSvc, o.product)
    );
    const targetOrders = serviceMatched.length > 0 ? serviceMatched : activeForEmail;
    for (const o of targetOrders) {
      if (String(o.famEmail || '').trim().toLowerCase() !== famLow) {
        o.famEmail = famRaw;
        if (!updatedOrderRows.includes(o.rowNumber)) updatedOrderRows.push(o.rowNumber);
      }
    }
    if (isNewlyAdded) {
      for (const acc of nextAccounts) {
        if (!acc || acc.id === nextAccount.id) continue;
        const otherLow = String(acc.username || '').trim().toLowerCase();
        if (!otherLow || otherLow === famLow) continue;
        if (!accountServiceMatchesProduct(acc.service, nextSvc)) continue;
        const beforeLines = splitMemberLines(acc.familyMembers);
        const afterLines = beforeLines.filter(
          (line) => isFamilyMetaLine(line) || extractEmailFromMemberLine(line) !== em
        );
        if (afterLines.length !== beforeLines.length) {
          acc.familyMembers = afterLines.join('\n');
          movedFromAccounts.push(acc.username);
        }
      }
    }
  }

  // 2. Removed member emails -> clear famEmail on matching active orders previously tied to this family
  const matchOldOwner = prevFamLow || famLow;
  for (const em of prevEmails) {
    if (nextEmails.has(em)) continue;
    for (const o of nextOrders) {
      if (!o || o.renewedByRow) continue;
      if (String(o.customerEmail || '').trim().toLowerCase() !== em) continue;
      if (String(o.famEmail || '').trim().toLowerCase() === matchOldOwner) {
        o.famEmail = '';
        if (!clearedOrderRows.includes(o.rowNumber)) clearedOrderRows.push(o.rowNumber);
      }
    }
  }

  return {
    orders: nextOrders,
    accounts: nextAccounts,
    updatedOrderRows,
    clearedOrderRows,
    movedFromAccounts: [...new Set(movedFromAccounts)],
  };
}

function encryptCloudConfig(plainObj, password, { iterations = 150000 } = {}) {
  const pwd = String(password ?? '');
  if (!pwd) throw new Error('Password is required to encrypt cloud config');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(Buffer.from(pwd, 'utf8'), salt, iterations, 32, 'sha256');
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(plainObj ?? {}), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    iter: iterations,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    ct: Buffer.concat([encrypted, tag]).toString('base64'),
  };
}

function decryptCloudConfig(blob, password) {
  if (!blob || typeof blob !== 'object' || !blob.salt || !blob.iv || !blob.ct) return null;
  const pwd = String(password ?? '');
  if (!pwd) return null;
  try {
    const iterations = Number(blob.iter) || 150000;
    const salt = Buffer.from(String(blob.salt), 'base64');
    const iv = Buffer.from(String(blob.iv), 'base64');
    const rawCt = Buffer.from(String(blob.ct), 'base64');
    if (rawCt.length <= 16) return null;
    const ciphertext = rawCt.subarray(0, rawCt.length - 16);
    const tag = rawCt.subarray(rawCt.length - 16);
    const key = crypto.pbkdf2Sync(Buffer.from(pwd, 'utf8'), salt, iterations, 32, 'sha256');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    return null;
  }
}

function mergeCloudAndLocalOrders(
  cloudOrders = [],
  localOrders = [],
  { hasPendingLocalChanges = false, syncedMap = {}, todayISO = todayVN() } = {}
) {
  const localByRow = new Map();
  for (const lo of Array.isArray(localOrders) ? localOrders : []) {
    const rn = Number(lo?.rowNumber);
    if (rn >= 8) localByRow.set(rn, lo);
  }

  const normalizeRow = (o, idx) => {
    const rn = Number(o?.rowNumber) || (idx + 8);
    const prevLocal = localByRow.get(rn);
    const buyISO = o.buyDateISO && parseISODateParts(o.buyDateISO)
      ? o.buyDateISO
      : (parseSheetDate(o.buyDate) || '');
    const rawEndISO = o.endDateISO && parseISODateParts(o.endDateISO)
      ? o.endDateISO
      : (parseSheetDate(o.endDate) || '');
    const endISO = resolveOrderEndISO(buyISO, o.months, rawEndISO) || rawEndISO;
    const endDisplay = endISO ? formatISOToVN(endISO) : '';
    const buyDisplay = buyISO
      ? (parseSheetDate(o.buyDate) === buyISO ? String(o.buyDate).trim() : formatISOToVN(buyISO))
      : '';
    const daysLeft = endISO ? diffDaysISO(endISO, todayISO) : null;
    const contact = splitLegacyContactFields(o.phone, o.fbLink);
    const syncBase = `${rn}:${endISO || ''}`;
    const prevLocalEndISO = prevLocal
      ? (prevLocal.endDateISO && parseISODateParts(prevLocal.endDateISO) ? prevLocal.endDateISO : (parseSheetDate(prevLocal.endDate) || ''))
      : '';
    const sameEndLocal = Boolean(prevLocal && prevLocalEndISO === endISO);
    return {
      ...o,
      rowNumber: rn,
      stt: String(o.stt || (idx + 1)),
      customerName: String(o.customerName || '').trim(),
      product: String(o.product || '').trim(),
      channel: String(o.channel || 'Zalo').trim() || 'Zalo',
      phone: contact.phone,
      fbLink: contact.fbLink,
      salePrice: String(o.salePrice ?? '').trim(),
      costPrice: String(o.costPrice ?? '').trim(),
      buyDate: buyDisplay,
      buyDateISO: buyISO,
      months: String(o.months ?? '1').trim(),
      endDate: endDisplay,
      endDateISO: endISO,
      daysLeft,
      source: String(o.source || '').trim(),
      customerEmail: String(o.customerEmail || '').trim(),
      famEmail: String(o.famEmail || '').trim(),
      note: String(o.note || '').trim(),
      syncedBefore3d:
        o.syncedBefore3d ||
        syncedMap[`${syncBase}:3`] ||
        (sameEndLocal ? prevLocal.syncedBefore3d : null) ||
        null,
      syncedOnDay:
        o.syncedOnDay ||
        syncedMap[`${syncBase}:0`] ||
        (sameEndLocal ? prevLocal.syncedOnDay : null) ||
        null,
    };
  };

  const validCloud = (Array.isArray(cloudOrders) ? cloudOrders : []).filter(
    (o) => o && (String(o.customerName || '').trim() || String(o.product || '').trim())
  );
  const validLocal = (Array.isArray(localOrders) ? localOrders : []).filter(
    (o) => o && (String(o.customerName || '').trim() || String(o.product || '').trim())
  );

  let mergedRaw;
  if (!validCloud.length) {
    mergedRaw = validLocal;
  } else if (!hasPendingLocalChanges) {
    mergedRaw = validCloud;
  } else {
    const byRow = new Map();
    for (const co of validCloud) {
      const rn = Number(co.rowNumber);
      if (rn >= 8) byRow.set(rn, co);
    }
    for (const lo of validLocal) {
      const rn = Number(lo.rowNumber);
      if (rn >= 8 && !byRow.has(rn)) {
        byRow.set(rn, lo);
      } else if (rn >= 8 && lo._localPending) {
        byRow.set(rn, lo);
      }
    }
    mergedRaw = [...byRow.values()].sort((a, b) => Number(a.rowNumber) - Number(b.rowNumber));
  }

  const orders = mergedRaw.map(normalizeRow);
  const activeByKey = new Map();
  for (const o of orders) {
    if (o.daysLeft !== null && o.daysLeft >= 0) {
      const k = normalizeCustomerKey(o);
      if (k) activeByKey.set(k, o.rowNumber);
    }
  }
  for (const o of orders) {
    if (o.daysLeft !== null && o.daysLeft < 0) {
      const k = normalizeCustomerKey(o);
      const newer = k ? activeByKey.get(k) : null;
      if (newer && newer !== o.rowNumber) o.renewedByRow = newer;
      else if (o.renewedByRow && !orders.some((x) => x.rowNumber === o.renewedByRow && x.daysLeft >= 0)) {
        o.renewedByRow = null;
      }
    }
  }

  const maxRow = orders.reduce((m, o) => Math.max(m, Number(o.rowNumber) || 0), 7);
  const nextEmptyRow = Math.max(8, maxRow + 1);

  let totalRev = 0;
  let totalCost = 0;
  const parsePrice = (raw) => {
    const digits = String(raw || '').replace(/[^\d]/g, '');
    return digits ? Number(digits) : 0;
  };
  for (const o of orders) {
    totalRev += parsePrice(o.salePrice);
    totalCost += parsePrice(o.costPrice);
  }
  const fmt = (n) => Math.round(n).toLocaleString('vi-VN');
  const kpis = {
    revenue: fmt(totalRev),
    totalOrders: String(orders.length),
    totalCost: fmt(totalCost),
    profit: fmt(totalRev - totalCost),
  };

  return { orders, nextEmptyRow, kpis };
}

module.exports = {
  ACCOUNTS_SHEET_NAME,
  REFUNDS_SHEET_NAME,
  MATERIALS_SHEET_NAME,
  DAYS_PER_MONTH,
  TWOFA_LIVE_URL,
  MISSED_REMINDER_DAYS_THRESHOLD,
  splitLegacyContactFields,
  buildAccountCopyQuick4Text,
  buildAccountCopyPipe3Text,
  todayVN,
  isoToSerialDate,
  formatISOToVN,
  parseSheetDate,
  addDaysISO,
  diffDaysISO,
  addMonthsEstimateISO,
  resolveOrderEndISO,
  parseSheetRows,
  buildBatchRowWrite,
  buildReminderPlans,
  sanitizeAccountCell,
  sanitizeBrowserProfileLabel,
  buildAccountsSheetOps,
  calculateProRataRefund,
  summarizeRefundImpact,
  buildRefundsSheetOps,
  parseMaterialVndInput,
  normalizeMaterialRecord,
  summarizeMaterialCost,
  buildMaterialsSheetOps,
  foldSearchText,
  matchOrderCustomerInfo,
  findCustomerMatches,
  stepJumpIndex,
  buildMissedReminderKey,
  classifyMissedReminders,
  normalizeServiceDisplayName,
  isGoogleEcosystemService,
  mergeUnifiedService,
  mergeUnifiedTier,
  dedupeFamilyMemberLines,
  splitMemberLines,
  mergeProfileLabels,
  inferServiceFromLoginUrl,
  inferOrderPackageTier,
  extractValidOrderPhone,
  normalizeBase32TwoFa,
  generateTotpSync,
  auditAccountHealth,
  extractFamilyAccountsFromOrders,
  extractStandaloneAccountsFromOrders,
  mergeDiscoveredAccounts,
  extractEmailFromMemberLine,
  accountServiceMatchesProduct,
  findFamilyAccountsForCustomerEmail,
  reconcileOrderToAccounts,
  reconcileAccountFamilyToOrders,
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
  encryptCloudConfig,
  decryptCloudConfig,
  mergeCloudAndLocalOrders,
};
