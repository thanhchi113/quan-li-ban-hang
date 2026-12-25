/**
 * =========================================================================
 * GOOGLE APPS SCRIPT - BACKEND ĐỒNG BỘ 1 CHIỀU & 2 CHIỀU CHO WEB QUẢN LÝ BÁN HÀNG
 * Tác giả: Thanh Chí
 * =========================================================================
 * Hướng dẫn cài đặt trong 1 phút:
 * 1. Mở Google Sheet "BẢNG THEO DÕI BÁN HÀNG ONLINE" của bạn.
 * 2. Chọn menu Tiện ích mở rộng (Extensions) -> Apps Script.
 * 3. Xóa code cũ, dán toàn bộ nội dung file này vào.
 * 4. Bấm biểu tượng Đĩa mềm (Lưu) -> Chọn hàm "doGet" rồi bấm "Chạy" (Run) 1 lần để cấp quyền truy cập.
 * 5. Bấm nút "Triển khai" (Deploy) ở góc trên bên phải -> "Tùy chọn triển khai mới" (New deployment).
 *    - Chọn loại: "Ứng dụng web" (Web app)
 *    - Mô tả: "Backend Quan Ly Ban Hang"
 *    - Thực thi dưới dạng (Execute as): "Tôi" (Me)
 *    - Ai có quyền truy cập (Who has access): "Bất kỳ ai" (Anyone)
 * 6. Bấm "Triển khai" (Deploy), sao chép URL Ứng dụng web (kết thúc bằng /exec).
 * 7. Mở Web App trên GitHub Pages -> Bấm "Web & Bảo mật" -> Dán URL vào ô "Google Apps Script Web App URL" và bấm Lưu.
 * =========================================================================
 */

const SHEET_NAME = 'Trang tính1';
const ACCOUNTS_SHEET_NAME = 'KhoTaiKhoan';
const REFUNDS_SHEET_NAME = 'HoanTien';
const MATERIALS_SHEET_NAME = 'NhapNguyenLieu';
const DAYS_PER_MONTH = 30;

function getSpreadsheet() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'read';
    if (action === 'ping' || action === 'test') {
      return jsonResponse({ ok: true, message: 'Google Apps Script Web App hoạt động tốt!' });
    }
    if (action === 'read' || action === 'getAll') {
      const data = readSheetData();
      return jsonResponse({ ok: true, ...data });
    }
    return jsonResponse({ ok: false, error: 'Hành động không hợp lệ: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message });
  }
}

function doPost(e) {
  try {
    let payload = {};
    if (e && e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    }
    const action = payload.action || 'read';

    if (action === 'read' || action === 'getAll') {
      const data = readSheetData();
      return jsonResponse({ ok: true, ...data });
    }

    if (action === 'syncAllOrders') {
      const orders = Array.isArray(payload.orders) ? payload.orders : [];
      const result = syncAllOrders(orders);
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'syncAllAccounts') {
      const accounts = Array.isArray(payload.accounts) ? payload.accounts : [];
      const result = syncAllAccounts(accounts);
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'syncAllRefunds') {
      const refunds = Array.isArray(payload.refunds) ? payload.refunds : [];
      const result = syncAllRefunds(refunds);
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'syncAllMaterials') {
      const materials = Array.isArray(payload.materials) ? payload.materials : [];
      const result = syncAllMaterials(materials);
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'create') {
      const order = payload.order || payload;
      const result = createOrder(order);
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'update') {
      const rowNumber = Number(payload.rowNumber || (payload.order && payload.order.rowNumber));
      const order = payload.order || payload;
      const result = updateOrder(rowNumber, order);
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'delete') {
      const rowNumber = Number(payload.rowNumber);
      const result = deleteOrder(rowNumber);
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'syncReminders') {
      const orders = Array.isArray(payload.orders) ? payload.orders : [];
      const result = syncCalendarReminders(orders);
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'testReminder') {
      const result = createTestPhoneReminder();
      return jsonResponse({ ok: true, ...result });
    }

    if (action === 'verifyPassword') {
      return jsonResponse(verifyAdminPasswordGas(payload.password));
    }

    if (action === 'setPassword') {
      return jsonResponse(setAdminPasswordGas(payload.currentPassword, payload.newPassword));
    }

    return jsonResponse({ ok: false, error: 'Hành động không hỗ trợ: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message });
  }
}

function splitLegacyContactFields(rawPhone, rawFbLink) {
  let phone = String(rawPhone || '').trim();
  let fbLink = String(rawFbLink || '').trim();
  const urlRe = /(?:https?:\/\/[^\s|]+|(?:www\.)?(?:facebook\.com|fb\.com|fb\.me|m\.me|zalo\.me|t\.me|instagram\.com|threads\.net)\/[^\s|]+)/i;
  const normUrl = function (u) {
    const s = String(u || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (/^(www\.)?(facebook\.com|fb\.com|fb\.me|m\.me|zalo\.me|t\.me|instagram\.com|threads\.net)\//i.test(s)) return 'https://' + s;
    return s;
  };
  if (phone) {
    const m = phone.match(urlRe);
    if (m) {
      if (!fbLink) fbLink = normUrl(m[0]);
      phone = phone.replace(m[0], '').replace(/^[\s|·,;:/\-]+|[\s|·,;:/\-]+$/g, '').trim();
    }
  }
  if (fbLink) fbLink = normUrl(fbLink);
  return { phone: phone, fbLink: fbLink };
}

function readSheetData() {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const lastRow = Math.max(sheet.getLastRow(), 50);
  const range = sheet.getRange(1, 1, lastRow, 16);
  const values = range.getValues();
  const displayValues = range.getDisplayValues();

  // Đọc KPI từ dòng 5 (dòng 5: C, E, G, I hoặc D, F, H, J)
  const totalRevenue = displayValues[4] ? (displayValues[4][3] || displayValues[4][2] || '') : '';
  const totalOrders = displayValues[4] ? (displayValues[4][5] || displayValues[4][4] || '') : '';
  const totalCost = displayValues[4] ? (displayValues[4][7] || displayValues[4][6] || '') : '';
  const profit = displayValues[4] ? (displayValues[4][9] || displayValues[4][8] || '') : '';

  const orders = [];
  let nextEmptyRow = 8;
  const todayISO = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd');

  for (let i = 7; i < values.length; i++) {
    const rowNum = i + 1;
    const r = values[i];
    const d = displayValues[i];

    const customerName = String(d[2] || '').trim();
    const product = String(d[3] || '').trim();

    // Bỏ qua dòng trống
    if (!customerName && !product) {
      if (nextEmptyRow === 8) nextEmptyRow = rowNum;
      continue;
    }

    const buyDateRaw = String(d[8] || '').trim();
    const buyDateISO = formatDateISO(r[8], d[8]);
    const monthsRaw = String(d[9] || '1').trim();
    const endDateRaw = String(d[10] || '').trim();
    const parsedEndISO = formatDateISO(r[10], d[10]);
    const endDateISO = resolveOrderEndISO(buyDateISO, monthsRaw, parsedEndISO) || parsedEndISO;
    const endDateDisplay = endDateISO && endDateISO !== parsedEndISO ? formatDateVN(endDateISO) : (endDateRaw || endDateISO);
    const daysLeft = endDateISO ? diffDays(endDateISO, todayISO) : null;

    const contact = splitLegacyContactFields(d[4], d[15]);
    orders.push({
      rowNumber: rowNum,
      stt: String(d[1] || orders.length + 1),
      customerName: customerName,
      product: product,
      phone: contact.phone,
      fbLink: contact.fbLink,
      channel: String(d[5] || '').trim(),
      salePrice: String(d[6] || '').trim(),
      costPrice: String(d[7] || '').trim(),
      buyDate: buyDateRaw || buyDateISO,
      buyDateISO: buyDateISO,
      months: monthsRaw,
      endDate: endDateDisplay,
      endDateISO: endDateISO,
      daysLeft: daysLeft,
      source: String(d[11] || '').trim(),
      customerEmail: String(d[12] || '').trim(),
      famEmail: String(d[13] || '').trim(),
      note: String(d[14] || '').trim(),
      syncedBefore3d: null,
      syncedOnDay: null
    });

    nextEmptyRow = rowNum + 1;
  }

  // Tự động phát hiện đơn đã nối gói
  const activeByKey = {};
  for (let j = 0; j < orders.length; j++) {
    const o = orders[j];
    if (o.daysLeft !== null && o.daysLeft >= 0) {
      const k = normalizeKey(o);
      if (k) activeByKey[k] = o.rowNumber;
    }
  }
  for (let j = 0; j < orders.length; j++) {
    const o = orders[j];
    if (o.daysLeft !== null && o.daysLeft < 0) {
      const k = normalizeKey(o);
      const newer = k ? activeByKey[k] : null;
      if (newer && newer !== o.rowNumber) o.renewedByRow = newer;
    }
  }

  return {
    orders: orders,
    refunds: readRefundsSheetOptional(ss),
    materials: readMaterialsSheetOptional(ss),
    kpis: {
      revenue: totalRevenue,
      totalOrders: totalOrders || String(orders.length),
      totalCost: totalCost,
      profit: profit
    },
    today: todayISO,
    nextEmptyRow: nextEmptyRow,
    syncedAt: new Date().toISOString()
  };
}

function sha256HexGas(input) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(input || ''), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function verifyAdminPasswordGas(password) {
  const props = PropertiesService.getScriptProperties();
  const storedHash = props.getProperty('QLBH_ADMIN_PASS_HASH') || '';
  const storedSalt = props.getProperty('QLBH_ADMIN_PASS_SALT') || '';
  if (!storedHash || !storedSalt) {
    return { ok: true, valid: false, configured: false };
  }
  const cand = sha256HexGas(storedSalt + ':' + String(password || '').trim());
  return { ok: true, valid: cand === storedHash, configured: true };
}

function setAdminPasswordGas(currentPassword, newPassword) {
  const nextPwd = String(newPassword || '').trim();
  if (nextPwd.length < 6) {
    return { ok: false, error: 'Mật khẩu mới phải từ 6 ký tự trở lên' };
  }
  const props = PropertiesService.getScriptProperties();
  const storedHash = props.getProperty('QLBH_ADMIN_PASS_HASH') || '';
  const storedSalt = props.getProperty('QLBH_ADMIN_PASS_SALT') || '';
  if (storedHash && storedSalt) {
    const curCheck = sha256HexGas(storedSalt + ':' + String(currentPassword || '').trim());
    if (curCheck !== storedHash) {
      return { ok: false, error: 'Mật khẩu hiện tại không đúng' };
    }
  }
  const newSalt = Utilities.getUuid().replace(/-/g, '');
  const newHash = sha256HexGas(newSalt + ':' + nextPwd);
  props.setProperty('QLBH_ADMIN_PASS_SALT', newSalt);
  props.setProperty('QLBH_ADMIN_PASS_HASH', newHash);
  return { ok: true, message: 'Đã đồng bộ mật khẩu quản trị lên Google Apps Script!' };
}

function readRefundsSheetOptional(ss) {
  const sheet = ss.getSheetByName(REFUNDS_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 12).getDisplayValues();
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const amt = Number(String(r[8] || '').replace(/[^\d]/g, '')) || 0;
    const subj = String(r[2] || '').trim();
    if (!amt && !subj) continue;
    out.push({
      id: 'ref_sheet_' + (i + 1),
      refundDate: formatDateISO(r[1], r[1]),
      subject: subj,
      product: String(r[3] || '').trim(),
      salePriceVnd: Number(String(r[4] || '').replace(/[^\d]/g, '')) || 0,
      buyDate: formatDateISO(r[5], r[5]),
      totalDays: Number(r[6]) || 0,
      usedDays: r[7] !== '' ? Number(r[7]) : '',
      refundAmount: amt,
      enabled: String(r[9] || '').trim() !== 'Tắt',
      note: String(r[10] || '').trim(),
      updatedAt: String(r[11] || '').trim()
    });
  }
  return out;
}

function readMaterialsSheetOptional(ss) {
  const sheet = ss.getSheetByName(MATERIALS_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 14).getDisplayValues();
  const revStatus = { 'Sẵn kho': 'stock', 'Đang dùng': 'active', 'Đã dùng hết': 'used' };
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const price = Number(String(r[5] || '').replace(/[^\d]/g, '')) || 0;
    const name = String(r[3] || '').trim();
    if (!price && !name && !String(r[7] || '').trim()) continue;
    out.push({
      id: 'mat_sheet_' + (i + 1),
      purchaseDate: formatDateISO(r[1], r[1]),
      type: String(r[2] || '').trim(),
      name: name,
      quantity: Math.max(1, Number(r[4]) || 1),
      priceVnd: price,
      source: String(r[6] || '').trim(),
      account: String(r[7] || '').trim(),
      password: String(r[8] || ''),
      twoFa: String(r[9] || '').trim(),
      status: revStatus[String(r[10] || '').trim()] || 'active',
      enabled: String(r[11] || '').trim() !== 'Tắt',
      note: String(r[12] || '').trim(),
      updatedAt: String(r[13] || '').trim()
    });
  }
  return out;
}

function normalizeKey(o) {
  const item = (o.product || '').trim().toLowerCase();
  const contact = splitLegacyContactFields(o.phone, o.fbLink);
  const id = (o.customerEmail || '').trim().toLowerCase() || contact.phone.replace(/\D/g, '') || contact.fbLink.toLowerCase() || (o.customerName || '').trim().toLowerCase();
  return id && item ? id + '|' + item : '';
}

function diffDays(isoA, isoB) {
  if (!isoA || !isoB) return null;
  const pA = isoA.split('-').map(Number);
  const pB = isoB.split('-').map(Number);
  const utcA = Date.UTC(pA[0], pA[1] - 1, pA[2]);
  const utcB = Date.UTC(pB[0], pB[1] - 1, pB[2]);
  return Math.round((utcA - utcB) / 86400000);
}

function addDaysISO(iso, days) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const p = iso.split('-').map(Number);
  return new Date(Date.UTC(p[0], p[1] - 1, p[2] + days)).toISOString().slice(0, 10);
}

function legacyCalendarAddMonthsISO(iso, months) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const p = iso.split('-').map(Number);
  const total = p[0] * 12 + (p[1] - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const maxD = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(p[2], maxD);
  return `${ny}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

function resolveOrderEndISO(buyISO, monthsRaw, rawEndISO) {
  const cleanEnd = rawEndISO && /^\d{4}-\d{2}-\d{2}$/.test(rawEndISO) ? rawEndISO : '';
  if (!buyISO || !/^\d{4}-\d{2}-\d{2}$/.test(buyISO)) return cleanEnd;
  const mStr = String(monthsRaw || '').trim();
  if (/^\d+$/.test(mStr)) {
    const months = Number(mStr);
    if (months > 0 && months <= 240) {
      const legacyCal = legacyCalendarAddMonthsISO(buyISO, months);
      if (!cleanEnd || cleanEnd === legacyCal) {
        return addDaysISO(buyISO, months * DAYS_PER_MONTH);
      }
    }
  }
  const dayMatch = mStr.match(/^(\d+)\s*(ngày|ngay|n|d)\b/i);
  if (dayMatch) {
    const days = Number(dayMatch[1]);
    if (days > 0 && days <= 3650 && !cleanEnd) {
      return addDaysISO(buyISO, days);
    }
  }
  return cleanEnd;
}

function buildRowArray(order, rowNum, fallbackIdx) {
  const buyISO = formatDateISO(order.buyDateISO || order.buyDate, order.buyDate);
  const rawEndISO = formatDateISO(order.customEndDate || order.endDateISO || order.endDate, order.endDate);
  const resolvedEndISO = resolveOrderEndISO(buyISO, order.months, rawEndISO) || rawEndISO;
  const endFormulaOrVal = resolvedEndISO ? formatDateVN(resolvedEndISO) : '';

  const sttVal = String(order.stt || (fallbackIdx !== undefined ? fallbackIdx + 1 : (rowNum - 7)));
  const contact = splitLegacyContactFields(order.phone, order.fbLink);
  const phoneVal = contact.phone ? (/^[0+=]/.test(contact.phone) ? "'" + contact.phone : contact.phone) : '';
  const fbLinkVal = contact.fbLink || '';
  const saleVal = order.salePrice ? String(order.salePrice).replace(/\./g, '') : '';
  const costVal = order.costPrice ? String(order.costPrice).replace(/\./g, '') : '';

  return [
    sttVal,
    order.customerName || '',
    order.product || '',
    phoneVal,
    order.channel || 'Zalo',
    saleVal,
    costVal,
    formatDateVN(order.buyDateISO || order.buyDate),
    order.months || '1',
    endFormulaOrVal,
    order.source || '',
    order.customerEmail || '',
    order.famEmail || '',
    order.note || '',
    fbLinkVal
  ];
}

function syncAllOrders(orders) {
  if (!Array.isArray(orders) || !orders.length) {
    return { ok: false, error: 'Danh sách đơn hàng trống' };
  }
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];

  const validOrders = orders
    .filter(o => o && (o.customerName || o.product))
    .sort((a, b) => (Number(a.rowNumber) || 0) - (Number(b.rowNumber) || 0));

  if (!validOrders.length) {
    return { ok: false, error: 'Không có đơn hàng hợp lệ để đẩy lên Sheet' };
  }

  const matrix = [];
  for (let i = 0; i < validOrders.length; i++) {
    const o = validOrders[i];
    const rowNum = 8 + i;
    matrix.push(buildRowArray(o, rowNum, i));
  }

  if (!String(sheet.getRange(7, 16).getDisplayValue() || '').trim()) {
    sheet.getRange(7, 16).setValue('Link FB');
  }

  // Ghi toàn bộ dữ liệu 1 lần duy nhất từ ô B8 đến P...
  sheet.getRange(8, 2, matrix.length, 15).setValues(matrix);

  // Xóa dòng thừa phía dưới nếu có
  const lastRow = sheet.getLastRow();
  const writtenEndRow = 7 + matrix.length;
  if (lastRow > writtenEndRow) {
    sheet.getRange(writtenEndRow + 1, 2, lastRow - writtenEndRow, 15).clearContent();
  }

  return {
    totalSynced: matrix.length,
    nextEmptyRow: writtenEndRow + 1,
    message: 'Đã đẩy thành công ' + matrix.length + ' đơn hàng lên Google Sheet!'
  };
}

function getOrCreateAccountsSheet() {
  const ss = getSpreadsheet();
  let sheet = ss.getSheetByName(ACCOUNTS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(ACCOUNTS_SHEET_NAME);
  }
  const headers = [[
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
    'Cập nhật lúc'
  ]];
  const headerRange = sheet.getRange(1, 1, 1, 16);
  headerRange.setValues(headers);
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#eef2ff');
  sheet.setFrozenRows(1);
  return sheet;
}

function syncAllAccounts(accounts) {
  const sheet = getOrCreateAccountsSheet();
  const valid = (Array.isArray(accounts) ? accounts : []).filter(function (a) {
    return a && (
      String(a.profile || '').trim() ||
      String(a.service || '').trim() ||
      String(a.tier || '').trim() ||
      String(a.username || '').trim() ||
      String(a.password || '').trim() ||
      String(a.passkey || '').trim() ||
      String(a.twoFa || '').trim() ||
      String(a.phone || '').trim() ||
      String(a.recoveryEmail || '').trim() ||
      String(a.activatedAt || '').trim() ||
      String(a.duration || '').trim() ||
      String(a.expiresAt || '').trim() ||
      String(a.familyMembers || '').trim() ||
      String(a.note || '').trim()
    );
  });

  const matrix = [];
  for (let i = 0; i < valid.length; i++) {
    const a = valid[i];
    const rawDur = String(a.duration || '').trim();
    const durLabel = rawDur ? (/^\d+$/.test(rawDur) ? rawDur + ' tháng' : rawDur) : '';
    matrix.push([
      String(i + 1),
      String(a.profile || ''),
      String(a.service || ''),
      String(a.tier || ''),
      String(a.username || ''),
      String(a.password || ''),
      String(a.passkey || ''),
      String(a.twoFa || ''),
      String(a.phone || ''),
      String(a.recoveryEmail || ''),
      a.activatedAt ? formatDateVN(a.activatedAt) : '',
      durLabel,
      a.expiresAt ? formatDateVN(a.expiresAt) : '',
      String(a.familyMembers || ''),
      String(a.note || ''),
      String(a.updatedAt || '')
    ]);
  }

  if (matrix.length > 0) {
    const dataRange = sheet.getRange(2, 1, matrix.length, 16);
    dataRange.setNumberFormat('@');
    dataRange.setValues(matrix);
  }

  const lastRow = sheet.getLastRow();
  const writtenEndRow = 1 + matrix.length;
  if (lastRow > writtenEndRow) {
    sheet.getRange(writtenEndRow + 1, 1, lastRow - writtenEndRow, 16).clearContent();
  }

  return {
    totalSynced: matrix.length,
    sheetName: ACCOUNTS_SHEET_NAME,
    message: 'Đã đồng bộ ' + matrix.length + ' tài khoản lên tab ' + ACCOUNTS_SHEET_NAME + '!'
  };
}

function getOrCreateRefundsSheet() {
  const ss = getSpreadsheet();
  let sheet = ss.getSheetByName(REFUNDS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(REFUNDS_SHEET_NAME);
  }
  const headers = [[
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
    'Cập nhật lúc'
  ]];
  const headerRange = sheet.getRange(1, 1, 1, 12);
  headerRange.setValues(headers);
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#fef2f2');
  sheet.setFrozenRows(1);
  return sheet;
}

function syncAllRefunds(refunds) {
  const sheet = getOrCreateRefundsSheet();
  const valid = (Array.isArray(refunds) ? refunds : []).filter(function (r) {
    return r && (Number(r.refundAmount) > 0 || String(r.subject || '').trim());
  });

  const matrix = [];
  for (let i = 0; i < valid.length; i++) {
    const r = valid[i];
    matrix.push([
      String(i + 1),
      r.refundDate ? formatDateVN(r.refundDate) : '',
      String(r.subject || ''),
      String(r.product || ''),
      r.salePriceVnd ? String(Math.round(Number(r.salePriceVnd) || 0)) : '',
      r.buyDate ? formatDateVN(r.buyDate) : '',
      r.totalDays ? String(r.totalDays) : '',
      r.usedDays !== undefined && r.usedDays !== null && r.usedDays !== '' ? String(r.usedDays) : '',
      r.refundAmount ? String(Math.round(Number(r.refundAmount) || 0)) : '0',
      r.enabled !== false ? 'Bật' : 'Tắt',
      String(r.note || ''),
      String(r.updatedAt || '')
    ]);
  }

  if (matrix.length > 0) {
    const dataRange = sheet.getRange(2, 1, matrix.length, 12);
    dataRange.setNumberFormat('@');
    dataRange.setValues(matrix);
  }

  const lastRow = sheet.getLastRow();
  const writtenEndRow = 1 + matrix.length;
  if (lastRow > writtenEndRow) {
    sheet.getRange(writtenEndRow + 1, 1, lastRow - writtenEndRow, 12).clearContent();
  }

  return {
    totalSynced: matrix.length,
    sheetName: REFUNDS_SHEET_NAME,
    message: 'Đã đồng bộ ' + matrix.length + ' khoản hoàn tiền lên tab ' + REFUNDS_SHEET_NAME + '!'
  };
}

function getOrCreateMaterialsSheet() {
  const ss = getSpreadsheet();
  let sheet = ss.getSheetByName(MATERIALS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(MATERIALS_SHEET_NAME);
  }
  const headers = [[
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
    'Cập nhật lúc'
  ]];
  const headerRange = sheet.getRange(1, 1, 1, 14);
  headerRange.setValues(headers);
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#ecfdf5');
  sheet.setFrozenRows(1);
  return sheet;
}

function syncAllMaterials(materials) {
  const sheet = getOrCreateMaterialsSheet();
  const statusMap = { stock: 'Sẵn kho', active: 'Đang dùng', used: 'Đã dùng hết' };
  const valid = (Array.isArray(materials) ? materials : []).filter(function (m) {
    return m && (
      Number(m.priceVnd) > 0 ||
      String(m.type || '').trim() ||
      String(m.name || '').trim() ||
      String(m.source || '').trim() ||
      String(m.account || '').trim() ||
      String(m.password || '').trim() ||
      String(m.twoFa || '').trim() ||
      String(m.note || '').trim()
    );
  });

  const matrix = [];
  for (let i = 0; i < valid.length; i++) {
    const m = valid[i];
    const qty = Number(m.quantity) >= 1 ? Math.round(Number(m.quantity)) : 1;
    const price = Math.max(0, Math.round(Number(m.priceVnd) || 0));
    matrix.push([
      String(i + 1),
      m.purchaseDate ? formatDateVN(m.purchaseDate) : '',
      String(m.type || ''),
      String(m.name || ''),
      String(qty),
      String(price),
      String(m.source || ''),
      String(m.account || ''),
      String(m.password || ''),
      String(m.twoFa || ''),
      statusMap[m.status] || 'Đang dùng',
      m.enabled !== false ? 'Bật' : 'Tắt',
      String(m.note || ''),
      String(m.updatedAt || '')
    ]);
  }

  if (matrix.length > 0) {
    const dataRange = sheet.getRange(2, 1, matrix.length, 14);
    dataRange.setNumberFormat('@');
    dataRange.setValues(matrix);
  }

  const lastRow = sheet.getLastRow();
  const writtenEndRow = 1 + matrix.length;
  if (lastRow > writtenEndRow) {
    sheet.getRange(writtenEndRow + 1, 1, lastRow - writtenEndRow, 14).clearContent();
  }

  return {
    totalSynced: matrix.length,
    sheetName: MATERIALS_SHEET_NAME,
    message: 'Đã đồng bộ ' + matrix.length + ' mục nguyên liệu lên tab ' + MATERIALS_SHEET_NAME + '!'
  };
}

function createOrder(order) {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const lastRow = sheet.getLastRow();

  let targetRow = Number(order.rowNumber);
  if (!targetRow || targetRow < 8) {
    const values = sheet.getRange(8, 3, Math.max(lastRow - 7, 1), 2).getValues();
    targetRow = 8;
    for (let i = 0; i < values.length; i++) {
      const c = String(values[i][0] || '').trim();
      const p = String(values[i][1] || '').trim();
      if (!c && !p) {
        targetRow = 8 + i;
        break;
      }
      targetRow = 8 + i + 1;
    }
  }

  const rowData = buildRowArray(order, targetRow);
  sheet.getRange(targetRow, 2, 1, rowData.length).setValues([rowData]);

  return { targetRow: targetRow, message: 'Đã thêm đơn hàng vào dòng #' + targetRow + ' trên Google Sheet!' };
}

function updateOrder(rowNumber, order) {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const targetRow = Number(rowNumber);
  if (!targetRow || targetRow < 8) {
    return { ok: false, error: 'Dòng cập nhật không hợp lệ: ' + rowNumber };
  }

  const rowData = buildRowArray(order, targetRow);
  sheet.getRange(targetRow, 2, 1, rowData.length).setValues([rowData]);

  return { rowNumber: targetRow, message: 'Đã cập nhật dòng #' + targetRow + ' trên Google Sheet!' };
}

function deleteOrder(rowNumber) {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const targetRow = Number(rowNumber);
  if (targetRow && targetRow >= 8) {
    sheet.getRange(targetRow, 2, 1, 15).clearContent();
  }
  return { rowNumber: targetRow, message: 'Đã xóa dữ liệu dòng #' + targetRow + ' trên Google Sheet!' };
}

function formatDateISO(val, disp) {
  if (val instanceof Date && !isNaN(val)) {
    return Utilities.formatDate(val, 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd');
  }
  const str = String(disp || val || '').trim();
  if (!str || str.charAt(0) === '#') return '';
  const toValidISO = function (y, mo, d) {
    if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return '';
    return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  };
  const isoMatch = str.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})(?:[T\s].*)?$/);
  if (isoMatch) return toValidISO(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  const vnMatch = str.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (vnMatch) return toValidISO(Number(vnMatch[3]), Number(vnMatch[2]), Number(vnMatch[1]));
  return '';
}

function formatDateVN(iso) {
  if (!iso) return '';
  const s = String(iso).trim();
  const parts = s.split(/[-\/]/);
  if (parts.length === 3) {
    if (parts[0].length === 4) {
      return `${parts[2].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[0]}`;
    }
    return `${parts[0].padStart(2, '0')}-${parts[1].padStart(2, '0')}-${parts[2]}`;
  }
  return s;
}

function syncCalendarReminders(orders) {
  const cal = CalendarApp.getDefaultCalendar();
  const created = [];
  for (let i = 0; i < orders.length; i++) {
    const o = orders[i];
    if (!o || !o.endDateISO) continue;
    const offsets = [3, 0];
    for (let j = 0; j < offsets.length; j++) {
      const off = offsets[j];
      const p = o.endDateISO.split('-').map(Number);
      const startDt = new Date(p[0], p[1] - 1, p[2] - off, 8, 0, 0);
      const endDt = new Date(p[0], p[1] - 1, p[2] - off, 8, 30, 0);
      const prefix = off === 3 ? '[Còn 3 ngày]' : '[HẾT HẠN HÔM NAY]';
      const title = prefix + ' ' + (o.customerName || '') + ' - ' + (o.product || '');
      const contact = splitLegacyContactFields(o.phone, o.fbLink);
      const desc = [
        'Khách hàng: ' + (o.customerName || ''),
        'Mặt hàng: ' + (o.product || ''),
        'Ngày hết hạn: ' + (o.endDate || o.endDateISO),
        contact.phone ? 'SĐT: ' + contact.phone : '',
        contact.fbLink ? 'Liên hệ (FB): ' + contact.fbLink : '',
        o.channel ? 'Kênh: ' + o.channel : '',
        o.note ? 'Ghi chú: ' + o.note : ''
      ].filter(Boolean).join('\n');
      const ev = cal.createEvent(title, startDt, endDt, { description: desc });
      ev.removeAllReminders();
      ev.addPopupReminder(30);
      ev.addPopupReminder(0);
      ev.addEmailReminder(30);
      created.push({ rowNumber: o.rowNumber, offsetDays: off, eventId: ev.getId() });
    }
  }
  return { createdCount: created.length, created: created };
}

function createTestPhoneReminder() {
  const cal = CalendarApp.getDefaultCalendar();
  const startDt = new Date(Date.now() + 2 * 60 * 1000);
  const endDt = new Date(startDt.getTime() + 15 * 60 * 1000);
  const ev = cal.createEvent(
    '[Test Nhắc Hẹn] Kiểm tra thông báo Điện thoại - Quản lí bán hàng',
    startDt,
    endDt,
    { description: 'Sự kiện kiểm tra kết nối từ Web App Quản lí bán hàng.' }
  );
  ev.removeAllReminders();
  ev.addPopupReminder(1);
  ev.addEmailReminder(1);
  return { eventId: ev.getId(), message: 'Đã tạo lịch nhắc thử trên Google Calendar!' };
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
