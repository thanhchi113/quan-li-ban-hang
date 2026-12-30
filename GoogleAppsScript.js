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
 *
 * CẬP NHẬT BẢN MỚI (giữ nguyên URL cũ): dán code mới -> Lưu -> chọn hàm "capQuyen" bấm Chạy 1 lần để cấp quyền Lịch
 *    -> Triển khai -> Quản lý các bản triển khai -> bút chì -> Phiên bản: "Phiên bản mới" -> Triển khai.
 * =========================================================================
 */

const SHEET_NAME = 'Trang tính1';
const ACCOUNTS_SHEET_NAME = 'KhoTaiKhoan';
const REFUNDS_SHEET_NAME = 'HoanTien';
const MATERIALS_SHEET_NAME = 'NhapNguyenLieu';
const REMINDERS_SHEET_NAME = 'NhacHen';
const DAYS_PER_MONTH = 30;
// Web dùng số này để biết bản script đang triển khai có hỗ trợ đồng bộ an toàn hay chưa.
const API_VERSION = 2;

// Chạy hàm này 1 lần trong trình soạn thảo Apps Script để cấp quyền Sheet + Lịch.
function capQuyen() {
  getSpreadsheet().getName();
  CalendarApp.getDefaultCalendar().getName();
}

// Quên mật khẩu Web: chạy hàm này 1 lần trong Apps Script, sau đó mở Web -> "Quên mật khẩu?" để đặt mật khẩu mới.
function xoaMatKhau() {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('QLBH_ADMIN_PASS_HASH');
  props.deleteProperty('QLBH_ADMIN_PASS_SALT');
}

function getSpreadsheet() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'read';
    if (action === 'ping' || action === 'test') {
      return jsonResponse({ ok: true, apiVersion: API_VERSION, passwordConfigured: isPasswordConfigured(), message: 'Google Apps Script Web App hoạt động tốt!' });
    }
    if (action === 'read' || action === 'getAll') {
      // Khi đã đặt mật khẩu, chỉ đọc được qua POST kèm khóa (không để mật khẩu nằm trên URL).
      const denied = requireKey('');
      if (denied) return jsonResponse(denied);
      return jsonResponse(Object.assign({ ok: true, apiVersion: API_VERSION }, readSheetData()));
    }
    return jsonResponse({ ok: false, error: 'Hành động không hợp lệ: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message });
  }
}

function doPost(e) {
  let payload = {};
  try {
    if (e && e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    }
  } catch (err) {
    return jsonResponse({ ok: false, error: 'Dữ liệu gửi lên không phải JSON hợp lệ' });
  }
  const action = payload.action || 'read';

  // Hai điện thoại/máy tính cùng ghi một lúc sẽ phải xếp hàng, tránh đè lên cùng một dòng.
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
  } catch (err) {
    return jsonResponse({ ok: false, busy: true, error: 'Google Sheet đang bận xử lý thiết bị khác, vui lòng thử lại' });
  }
  try {
    return jsonResponse(handleAction(action, payload));
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message });
  } finally {
    lock.releaseLock();
  }
}

function handleAction(action, payload) {
  if (action === 'ping') {
    return { ok: true, apiVersion: API_VERSION, passwordConfigured: isPasswordConfigured() };
  }
  if (action === 'verifyPassword') return verifyAdminPasswordGas(payload.password);
  if (action === 'setPassword') return setAdminPasswordGas(payload.currentPassword, payload.newPassword);

  const denied = requireKey(payload.key);
  if (denied) return denied;

  switch (action) {
    case 'read':
    case 'getAll':
      return Object.assign({ ok: true, apiVersion: API_VERSION, passwordConfigured: isPasswordConfigured() }, readSheetData());
    case 'syncAllOrders':
      return Object.assign({ ok: true }, syncAllOrders(Array.isArray(payload.orders) ? payload.orders : []));
    case 'syncAllAccounts':
      return Object.assign({ ok: true }, syncAllAccounts(payload.accounts));
    case 'syncAllRefunds':
      return Object.assign({ ok: true }, syncAllRefunds(payload.refunds));
    case 'syncAllMaterials':
      return Object.assign({ ok: true }, syncAllMaterials(payload.materials));
    case 'syncTab':
      return syncTab(payload.tab, payload.changes, payload.deletedIds);
    case 'syncTabs': {
      const results = [];
      (payload.tabs || []).forEach(function (x) { results.push(syncTab(x.tab, x.changes, x.deletedIds)); });
      const bad = results.filter(function (r) { return !r.ok; })[0];
      return bad || { ok: true, results: results };
    }
    case 'create':
      return Object.assign({ ok: true }, createOrder(payload.order || payload, payload.opId));
    case 'update':
      return Object.assign({ ok: true }, updateOrder(
        Number(payload.rowNumber || (payload.order && payload.order.rowNumber)),
        payload.order || payload,
        payload.expect
      ));
    case 'delete':
      return Object.assign({ ok: true }, deleteOrder(Number(payload.rowNumber), payload.expect));
    case 'syncReminders':
      return Object.assign({ ok: true }, syncCalendarReminders(Array.isArray(payload.orders) ? payload.orders : []));
    case 'testReminder':
      return Object.assign({ ok: true }, createTestPhoneReminder());
    default:
      return { ok: false, error: 'Hành động không hỗ trợ: ' + action };
  }
}

function isPasswordConfigured() {
  const props = PropertiesService.getScriptProperties();
  return Boolean(props.getProperty('QLBH_ADMIN_PASS_HASH') && props.getProperty('QLBH_ADMIN_PASS_SALT'));
}

// Trả về null khi được phép, hoặc object lỗi khi sai khóa.
function requireKey(key) {
  if (!isPasswordConfigured()) return null;
  const check = verifyAdminPasswordGas(key);
  if (check.valid) return null;
  return { ok: false, authError: true, error: check.error || 'Sai mật khẩu truy cập Google Sheet. Hãy khóa Web rồi đăng nhập lại bằng mật khẩu mới nhất.' };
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
    reminders: readReminderRows(),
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
  const given = String(password || '').trim();
  if (given && sha256HexGas(storedSalt + ':' + given) === storedHash) {
    return { ok: true, valid: true, configured: true };
  }
  return { ok: true, valid: false, configured: true };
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

function createOrder(order, opId) {
  // Mạng chập chờn có thể gửi lại cùng một đơn: opId giúp không ghi trùng.
  const cache = opId ? CacheService.getScriptCache() : null;
  const cacheKey = 'create_' + String(opId || '').slice(0, 80);
  const doneRow = cache ? Number(cache.get(cacheKey)) : 0;
  if (doneRow) return { targetRow: doneRow, duplicate: true, message: 'Đơn này đã được ghi trước đó' };

  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const lastRow = sheet.getLastRow();

  let targetRow = Number(order.rowNumber);
  if (!targetRow || targetRow < 8) {
    // Ghi nối tiếp sau đơn cuối cùng để không chen vào dòng trống của đơn đã xóa.
    targetRow = 8;
    if (lastRow >= 8) {
      const values = sheet.getRange(8, 3, lastRow - 7, 2).getValues();
      for (let i = values.length - 1; i >= 0; i--) {
        if (String(values[i][0] || '').trim() || String(values[i][1] || '').trim()) {
          targetRow = 8 + i + 1;
          break;
        }
      }
    }
  }

  const rowData = buildRowArray(order, targetRow);
  sheet.getRange(targetRow, 2, 1, rowData.length).setValues([rowData]);
  if (cache) cache.put(cacheKey, String(targetRow), 21600);

  return { targetRow: targetRow, message: 'Đã thêm đơn hàng vào dòng #' + targetRow + ' trên Google Sheet!' };
}

function rowIdentity(name, product, buyISO) {
  return [name, product, buyISO].map(function (x) { return String(x || '').trim().toLowerCase(); }).join('|');
}

/**
 * Kiểm tra dòng cần sửa/xóa có đúng khách đó không. Nếu dòng đã bị dời (sắp xếp, xóa dòng trên Sheet...)
 * thì tìm lại đúng khách; không tìm được duy nhất thì từ chối thay vì ghi nhầm khách khác.
 */
function resolveTargetRow(sheet, rowNumber, expect) {
  const row = Number(rowNumber);
  if (!expect || (!expect.customerName && !expect.product)) return row >= 8 ? row : 0;
  const lastRow = sheet.getLastRow();
  if (lastRow < 8) return 0;
  const range = sheet.getRange(8, 3, lastRow - 7, 7);
  const values = range.getValues();
  const disp = range.getDisplayValues();
  const want = rowIdentity(expect.customerName, expect.product, expect.buyDateISO);
  const hits = [];
  for (let i = 0; i < values.length; i++) {
    if (rowIdentity(disp[i][0], disp[i][1], formatDateISO(values[i][6], disp[i][6])) === want) hits.push(8 + i);
  }
  if (hits.indexOf(row) !== -1) return row;
  return hits.length === 1 ? hits[0] : 0;
}

function updateOrder(rowNumber, order, expect) {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const targetRow = resolveTargetRow(sheet, rowNumber, expect);
  if (!targetRow) {
    return { ok: false, conflict: true, error: 'Không tìm thấy đúng đơn này trên Sheet (dòng ' + rowNumber + ' đã đổi)' };
  }

  const rowData = buildRowArray(order, targetRow);
  sheet.getRange(targetRow, 2, 1, rowData.length).setValues([rowData]);

  return { rowNumber: targetRow, message: 'Đã cập nhật dòng #' + targetRow + ' trên Google Sheet!' };
}

function deleteOrder(rowNumber, expect) {
  const ss = getSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
  const targetRow = resolveTargetRow(sheet, rowNumber, expect);
  if (!targetRow) {
    return { rowNumber: Number(rowNumber), alreadyGone: true, message: 'Đơn không còn trên Google Sheet' };
  }
  sheet.getRange(targetRow, 2, 1, 15).clearContent();
  if (expect) removeRemindersFor(reminderKeyOf(expect));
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

// ---------------------------------------------------------------------------
// LỊCH NHẮC: tab NhacHen nhớ sự kiện nào thuộc đơn nào, nên bấm nhiều lần không tạo trùng
// ---------------------------------------------------------------------------
function reminderKeyOf(o) {
  return rowIdentity(o.customerName, o.product, formatDateISO(o.buyDateISO || o.buyDate, o.buyDate));
}

function getReminderSheet(createIfMissing) {
  const ss = getSpreadsheet();
  let sheet = ss.getSheetByName(REMINDERS_SHEET_NAME);
  if (!sheet && createIfMissing) {
    sheet = ss.insertSheet(REMINDERS_SHEET_NAME);
    sheet.getRange(1, 1, 1, 6).setValues([['Mã đơn', 'Nhắc trước (ngày)', 'Ngày nhắc', 'Mã sự kiện Lịch', 'Tiêu đề', 'Cập nhật lúc']]);
    sheet.getRange(1, 1, 1, 6).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readReminderRows() {
  const sheet = getReminderSheet(false);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 6).getDisplayValues()
    .filter(function (r) { return r[0] && r[3]; })
    .map(function (r) {
      return { key: r[0], offsetDays: Number(r[1]) || 0, targetDate: r[2], eventId: r[3], htmlLink: eventLink(r[3]), summary: r[4], syncedAt: r[5] };
    });
}

function writeReminderRows(rows) {
  const sheet = getReminderSheet(true);
  const old = Math.max(sheet.getLastRow() - 1, 0);
  if (old) sheet.getRange(2, 1, old, 6).clearContent();
  if (!rows.length) return;
  const range = sheet.getRange(2, 1, rows.length, 6);
  range.setNumberFormat('@');
  range.setValues(rows.map(function (r) { return [r.key, String(r.offsetDays), r.targetDate, r.eventId, r.summary, r.syncedAt]; }));
}

function eventLink(eventId) {
  try {
    const calId = CalendarApp.getDefaultCalendar().getId();
    const raw = String(eventId).split('@')[0] + ' ' + calId;
    return 'https://www.google.com/calendar/event?eid=' + Utilities.base64EncodeWebSafe(raw).replace(/=+$/, '');
  } catch (err) {
    return '';
  }
}

function removeRemindersFor(key) {
  const rows = readReminderRows();
  const keep = rows.filter(function (r) { return r.key !== key; });
  if (keep.length === rows.length) return;
  const cal = CalendarApp.getDefaultCalendar();
  rows.forEach(function (r) {
    if (r.key !== key) return;
    try {
      const ev = cal.getEventById(r.eventId);
      if (ev) ev.deleteEvent();
    } catch (err) { /* sự kiện đã bị xóa tay trên Lịch */ }
  });
  writeReminderRows(keep);
}

function syncCalendarReminders(orders) {
  const cal = CalendarApp.getDefaultCalendar();
  const todayISO = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd');
  const rows = readReminderRows();
  const created = [];
  const updated = [];
  const skipped = [];
  const nowISO = new Date().toISOString();

  try {
    for (let i = 0; i < orders.length; i++) {
      const o = orders[i];
      const endISO = o ? formatDateISO(o.endDateISO || o.endDate, o.endDate) : '';
      if (!endISO) continue;
      const key = reminderKeyOf(o);
      const prevKey = o.previous ? reminderKeyOf(o.previous) : '';

      [3, 0].forEach(function (off) {
        const targetDate = addDaysISO(endISO, -off);
        const base = { rowNumber: o.rowNumber, key: key, offsetDays: off, targetDate: targetDate };
        let rec = rows.filter(function (r) { return r.key === key && r.offsetDays === off; })[0];
        if (!rec && prevKey) rec = rows.filter(function (r) { return r.key === prevKey && r.offsetDays === off; })[0];
        if (targetDate < todayISO) {
          skipped.push(Object.assign({ reason: 'past' }, base));
          return;
        }

        const start = new Date(targetDate + 'T08:00:00+07:00');
        const end = new Date(targetDate + 'T08:30:00+07:00');
        const title = (off === 3 ? '[Còn 3 ngày]' : '[HẾT HẠN HÔM NAY]') + ' ' + (o.customerName || '') + ' - ' + (o.product || '');
        const contact = splitLegacyContactFields(o.phone, o.fbLink);
        const desc = [
          'Khách hàng: ' + (o.customerName || ''),
          'Mặt hàng: ' + (o.product || ''),
          'Ngày hết hạn: ' + formatDateVN(endISO),
          contact.phone ? 'SĐT: ' + contact.phone : '',
          contact.fbLink ? 'Liên hệ (FB): ' + contact.fbLink : '',
          o.channel ? 'Kênh: ' + o.channel : '',
          o.note ? 'Ghi chú: ' + o.note : ''
        ].filter(Boolean).join('\n');

        let ev = null;
        if (rec) {
          try { ev = cal.getEventById(rec.eventId); } catch (err) { ev = null; }
        }
        if (!ev) {
          // Sự kiện do bản script cũ tạo (chưa ghi vào tab NhacHen): nhận lại thay vì tạo thêm.
          const same = cal.getEvents(start, end).filter(function (x) { return x.getTitle() === title; });
          if (same.length) ev = same[0];
        }

        const isNew = !ev;
        if (isNew) {
          ev = cal.createEvent(title, start, end, { description: desc });
        } else {
          ev.setTitle(title);
          ev.setTime(start, end);
          ev.setDescription(desc);
        }
        ev.removeAllReminders();
        ev.addPopupReminder(30);
        ev.addPopupReminder(0);
        ev.addEmailReminder(30);

        if (!rec) {
          rec = {};
          rows.push(rec);
        }
        rec.key = key;
        rec.offsetDays = off;
        rec.targetDate = targetDate;
        rec.eventId = ev.getId();
        rec.summary = title;
        rec.syncedAt = nowISO;
        (isNew ? created : updated).push(Object.assign({ eventId: rec.eventId, htmlLink: eventLink(rec.eventId), summary: title }, base));
      });
    }
  } finally {
    // Dù giữa chừng gặp lỗi (hết hạn mức Lịch...) vẫn phải nhớ những sự kiện đã tạo.
    writeReminderRows(rows);
  }
  return { createdCount: created.length, created: created, updated: updated, skipped: skipped };
}

// ---------------------------------------------------------------------------
// ĐỒNG BỘ 2 CHIỀU: Kho tài khoản / Hoàn tiền / Nguyên liệu / Trạng thái đã nhắc khách
// Mỗi tab có 3 cột cuối: ID, Sửa lúc, DATA (bản ghi đầy đủ). Web chỉ gửi mục vừa thay đổi,
// nên máy này không còn xóa mất dữ liệu của máy kia.
// ---------------------------------------------------------------------------
function tabConfig(tab) {
  const text = function (v) { return v === undefined || v === null ? '' : String(v); };
  const money = function (v) { return Math.round(Number(String(v || '').replace(/[^\d]/g, '')) || 0); };
  const vnd = function (v) { return Number(v) ? String(Math.round(Number(v))) : ''; };
  const date = function (v) { return v ? formatDateVN(v) : ''; };
  const iso = function (v) { return formatDateISO(v, v); };
  const statusMap = { stock: 'Sẵn kho', active: 'Đang dùng', used: 'Đã dùng hết' };
  const configs = {
    accounts: {
      sheet: getOrCreateAccountsSheet, width: 16,
      toRow: function (a) {
        const dur = text(a.duration).trim();
        return [text(a.profile), text(a.service), text(a.tier), text(a.username), text(a.password), text(a.passkey), text(a.twoFa), text(a.phone), text(a.recoveryEmail), date(a.activatedAt), /^\d+$/.test(dur) ? dur + ' tháng' : dur, date(a.expiresAt), text(a.familyMembers), text(a.note), text(a.updatedAt)];
      },
      fromRow: function (r) {
        return { profile: r[0], service: r[1], tier: r[2], username: r[3], password: r[4], passkey: r[5], twoFa: r[6], phone: r[7], recoveryEmail: r[8], activatedAt: iso(r[9]), duration: r[10].replace(/^(\d+)\s*tháng$/i, '$1'), expiresAt: iso(r[11]), familyMembers: r[12], note: r[13] };
      },
      naturalKey: function (a) { const u = text(a.username).trim().toLowerCase(); return u.indexOf('@') > 0 ? u : (u ? u + '|' + text(a.service).trim().toLowerCase() : ''); }
    },
    refunds: {
      sheet: getOrCreateRefundsSheet, width: 12,
      toRow: function (r) {
        return [date(r.refundDate), text(r.subject), text(r.product), vnd(r.salePriceVnd), date(r.buyDate), r.totalDays ? String(r.totalDays) : '', text(r.usedDays), String(Math.round(Number(r.refundAmount) || 0)), r.enabled !== false ? 'Bật' : 'Tắt', text(r.note), text(r.updatedAt)];
      },
      fromRow: function (r) {
        return { refundDate: iso(r[0]), subject: r[1], product: r[2], salePriceVnd: money(r[3]), buyDate: iso(r[4]), totalDays: Number(r[5]) || 0, usedDays: Number(r[6]) || 0, refundAmount: money(r[7]), enabled: r[8] !== 'Tắt', note: r[9] };
      },
      naturalKey: function (r) { return [r.subject, r.refundDate, Math.round(Number(r.refundAmount) || 0)].join('|').toLowerCase(); }
    },
    materials: {
      sheet: getOrCreateMaterialsSheet, width: 14,
      toRow: function (m) {
        return [date(m.purchaseDate), text(m.type), text(m.name), String(Math.max(1, Math.round(Number(m.quantity) || 1))), String(Math.max(0, Math.round(Number(m.priceVnd) || 0))), text(m.source), text(m.account), text(m.password), text(m.twoFa), statusMap[m.status] || 'Đang dùng', m.enabled !== false ? 'Bật' : 'Tắt', text(m.note), text(m.updatedAt)];
      },
      fromRow: function (r) {
        const status = r[9] === 'Sẵn kho' ? 'stock' : (r[9] === 'Đã dùng hết' ? 'used' : 'active');
        return { purchaseDate: iso(r[0]), type: r[1], name: r[2], quantity: Math.max(1, Number(r[3]) || 1), priceVnd: money(r[4]), source: r[5], account: r[6], password: r[7], twoFa: r[8], status: status, enabled: r[10] !== 'Tắt', note: r[11] };
      },
      naturalKey: function (m) { return [m.purchaseDate, m.type, m.name, m.account, Math.round(Number(m.priceVnd) || 0)].join('|').toLowerCase(); }
    },
    missed: {
      sheet: function () { return getOrCreateSimpleSheet('NhacKhach', ['STT', 'Mã đơn', 'Trạng thái', 'Cập nhật lúc']); }, width: 4,
      toRow: function (m) { return [text(m.id), m.status === 'dismissed' ? 'Bỏ qua' : 'Đã nhắc', text(m.updatedAt)]; },
      fromRow: function (r) { return { id: r[0], status: r[1] === 'Bỏ qua' ? 'dismissed' : 'reminded' }; },
      naturalKey: function (m) { return text(m.id); }
    }
  };
  return configs[tab] || null;
}

function getOrCreateSimpleSheet(name, headers) {
  const ss = getSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readTabRecords(cfg, sheet) {
  const n = sheet.getLastRow() - 1;
  if (n < 1) return [];
  const rows = sheet.getRange(2, 1, n, cfg.width + 3).getDisplayValues();
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const visible = rows[i].slice(1, cfg.width);
    const comparable = visible.slice(0, -1);
    if (!comparable.some(function (v) { return String(v || '').trim(); })) continue;
    let rec = null;
    try { rec = JSON.parse(rows[i][cfg.width + 2] || 'null'); } catch (err) { rec = null; }
    let mt = rows[i][cfg.width + 1] || '';
    const isSame = rec && JSON.stringify(cfg.toRow(rec).slice(0, -1)) === JSON.stringify(comparable);
    if (!isSame) {
      // Dòng cũ chưa có DATA, hoặc bạn vừa sửa trực tiếp trên Sheet: lấy theo ô đang hiển thị.
      const edited = Boolean(rec);
      rec = Object.assign({}, rec || {}, cfg.fromRow(visible));
      mt = edited ? new Date().toISOString() : (mt || String(visible[cfg.width - 2] || ''));
    }
    const id = rows[i][cfg.width] || String(rec.id || '') || ('sheet_' + Utilities.getUuid().slice(0, 12));
    rec.id = id;
    out.push({ id: id, mt: mt, rec: rec });
  }
  return out;
}

function writeTabRecords(cfg, sheet, list) {
  sheet.getRange(1, cfg.width + 1, 1, 3).setValues([['ID', 'Sửa lúc', 'DATA (không sửa)']]);
  const matrix = list.map(function (x, i) {
    return [String(i + 1)].concat(cfg.toRow(x.rec), [x.id, x.mt, JSON.stringify(x.rec)]);
  });
  const old = sheet.getLastRow() - 1;
  if (matrix.length) {
    const range = sheet.getRange(2, 1, matrix.length, cfg.width + 3);
    range.setNumberFormat('@');
    range.setValues(matrix);
  }
  if (old > matrix.length) {
    sheet.getRange(2 + matrix.length, 1, old - matrix.length, cfg.width + 3).clearContent();
  }
}

/**
 * changes: [{ id, mt, known, rec }] - known = máy gửi đã từng đồng bộ mục này (sửa có chủ đích).
 * Nếu chưa từng đồng bộ thì chỉ bổ sung ô còn trống, không để bản trắng đè mất mật khẩu/2FA đã lưu.
 */
function syncTab(tab, changes, deletedIds) {
  const cfg = tabConfig(tab);
  if (!cfg) return { ok: false, error: 'Tab đồng bộ không hợp lệ: ' + tab };
  if (!isPasswordConfigured()) {
    return { ok: false, needsPassword: true, error: 'Chưa đặt mật khẩu bảo vệ trên Google Apps Script' };
  }
  const sheet = cfg.sheet();
  let list = readTabRecords(cfg, sheet);
  const gone = {};
  // Mỗi mục xóa là id, hoặc { id, key } khi mục đó chỉ có trên máy (chưa từng ghi lên Sheet).
  const goneKeys = [];
  (deletedIds || []).forEach(function (d) {
    gone[String((d && d.id) || d)] = true;
    if (d && d.key) goneKeys.push(String(d.key));
  });
  // Nhớ những mục đã xóa để máy khác không tự thêm lại.
  const tombs = readTombstones();
  const tombCount = tombs.length;
  const buried = {};
  tombs.forEach(function (r) { if (r[0] === tab) buried[r[1]] = true; });
  const bury = function (k) {
    if (buried[k]) return;
    buried[k] = true;
    tombs.push([tab, k, new Date().toISOString()]);
  };
  list = list.filter(function (x) {
    if (!gone[x.id]) return true;
    bury(cfg.naturalKey(x.rec) || x.id);
    return false;
  });
  goneKeys.forEach(function (k) {
    if (!list.some(function (x) { return cfg.naturalKey(x.rec) === k; })) bury(k);
  });
  const revived = {};

  const byId = {};
  const byKey = {};
  list.forEach(function (x) {
    byId[x.id] = x;
    const k = cfg.naturalKey(x.rec);
    if (k) (byKey[k] = byKey[k] || []).push(x);
  });
  const taken = {};
  const renamed = {};
  const isBlank = function (v) { return v === undefined || v === null || v === ''; };

  (changes || []).forEach(function (c) {
    if (!c || !c.rec) return;
    const id = String(c.id);
    const mt = String(c.mt || '');
    let cur = byId[id];
    // Mục cũ chưa có dấu thời gian thì ghép theo nội dung; mục mới giống hệt nhau vẫn là 2 khoản riêng.
    if (!cur && !c.known && (tab === 'accounts' || !mt)) {
      cur = (byKey[cfg.naturalKey(c.rec)] || []).filter(function (x) { return !taken[x.id]; })[0];
      if (cur) renamed[id] = cur.id;
    }
    if (cur) taken[cur.id] = true;
    if (!cur) {
      const tombKey = cfg.naturalKey(c.rec) || id;
      if (buried[tombKey]) {
        if (!mt || c.known) return;
        delete buried[tombKey];
        revived[tombKey] = true;
      }
      cur = { id: id, mt: mt, rec: Object.assign({}, c.rec, { id: id }) };
      list.push(cur);
      byId[id] = cur;
      return;
    }
    const newer = mt >= String(cur.mt || '');
    if (c.known) {
      if (newer) {
        cur.rec = Object.assign({}, cur.rec, c.rec, { id: cur.id });
        cur.mt = mt;
      }
      return;
    }
    Object.keys(c.rec).forEach(function (f) {
      if (f === 'id' || isBlank(c.rec[f])) return;
      if (isBlank(cur.rec[f]) || newer) cur.rec[f] = c.rec[f];
    });
    if (newer) cur.mt = mt;
  });

  writeTabRecords(cfg, sheet, list);
  if (tombs.length !== tombCount || Object.keys(revived).length) {
    writeTombstones(tombs.filter(function (r) { return !(r[0] === tab && revived[r[1]]); }));
  }
  return { ok: true, tab: tab, totalSynced: list.length, renamed: renamed, deletedKeys: Object.keys(buried), records: list };
}

function readTombstones() {
  const sheet = getSpreadsheet().getSheetByName('DaXoa');
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, 3).getDisplayValues().filter(function (r) { return r[0] && r[1]; });
}

function writeTombstones(rows) {
  const sheet = getOrCreateSimpleSheet('DaXoa', ['Tab', 'Mục đã xóa', 'Lúc']);
  const old = sheet.getLastRow() - 1;
  if (old > 0) sheet.getRange(2, 1, old, 3).clearContent();
  if (!rows.length) return;
  const range = sheet.getRange(2, 1, rows.length, 3);
  range.setNumberFormat('@');
  range.setValues(rows);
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
