'use strict';

const assert = require('node:assert/strict');
const {
  ACCOUNTS_SHEET_NAME,
  REFUNDS_SHEET_NAME,
  MATERIALS_SHEET_NAME,
  DAYS_PER_MONTH,
  TWOFA_LIVE_URL,
  splitLegacyContactFields,
  buildAccountCopyQuick4Text,
  buildAccountCopyPipe3Text,
  isoToSerialDate,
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
  extractEmailFromMemberLine,
  accountServiceMatchesProduct,
  findFamilyAccountsForCustomerEmail,
  reconcileOrderToAccounts,
  reconcileAccountFamilyToOrders,
  hashPassword,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
} = require('./lib');

// 1. Exact Google Sheets serial numbers verified against Trang tính1!I8 & K8
assert.equal(isoToSerialDate('2026-08-24'), '46258');
assert.equal(isoToSerialDate('2026-11-24'), '46350');
assert.throws(() => isoToSerialDate('2026-02-30'), /Ngày không hợp lệ/);

// 2. Date parsing & 3-day reminder offset
assert.equal(parseSheetDate('03-11-2026'), '2026-11-03');
assert.equal(parseSheetDate('2026-11-03'), '2026-11-03');
assert.equal(addDaysISO('2026-11-03', -3), '2026-10-31');
assert.equal(diffDaysISO('2026-11-03', '2026-10-24'), 10);

// 3. Sheet row parsing, nextEmptyRow detection (ignoring pre-filled K formulas), and renewal detection
const sampleRows = [
  [],
  ['', '', '', 'BẢNG THEO DÕI BÁN HÀNG ONLINE'],
  [],
  ['', '', '', 'Tổng doanh thu', '', 'Tổng đơn hàng', '', 'Tổng chi phí', '', 'Lợi nhuận'],
  ['', '', '', '67.165', '', '134', '', '6.140', '', '61.025'],
  [],
  ['', 'STT', 'Tên Khách Hàng', 'Mặt Hàng', 'SĐT', 'Kênh Mua', 'Giá Bán', 'Giá Nhập', 'Ngày Mua', 'Thời Hạn (Tháng)', 'Ngày Kết Thúc'],
  ['', '1', 'anh Mẫu Bảy', 'capcut', '', 'Facebook', '60', '', '04-09-2026', '1', '04-10-2026'],
  ['', '', '', '', '', '', '', '', '', '', ''], // empty row 9 (even if K9 has formula in sheet)
  ['', '2', 'Mẫu Bảy', 'capcut', '', 'Facebook', '60', '', '03-10-2026', '1', '03-11-2026'],
];
const parsed = parseSheetRows(sampleRows, '2026-10-24', {});
assert.equal(parsed.nextEmptyRow, 9);
assert.equal(parsed.orders.length, 2);
assert.equal(parsed.orders[0].renewedByRow, 10);
assert.equal(parsed.orders[1].endDateISO, '2026-11-02');
assert.equal(parsed.orders[1].daysLeft, 9);

// 4. Safe batch row write (preserves Col B, writes 30-day/month formula in Col K, protects leading 0 & formula injection)
const batch = buildBatchRowWrite(142, {
  customerName: '=Hack',
  product: 'gemini',
  phone: '0900000010',
  channel: 'Zalo',
  salePrice: '1.250',
  costPrice: '',
  buyDate: '2026-10-24',
  months: '18',
  note: '6 tháng nhắc/lần',
});
assert.equal(batch.ops[0].range, "'Trang tính1'!C142:P142");
assert.equal(batch.ops[0].data[0][0], "'=Hack");
assert.equal(batch.ops[0].data[0][2], "'0900000010");
assert.equal(batch.ops[0].data[0][4], '1250');
assert.equal(batch.ops[0].data[0][13], '');
assert.equal(
  batch.ops[0].data[0][8],
  '=IF(AND(ISNUMBER(I142); ISNUMBER(J142)); I142+J142*30; "")'
);

// 5. Reminder plan generation (-3 days and 0 day, skipping past dates)
const plansBoth = buildReminderPlans(parsed.orders[1], '2026-10-24');
assert.equal(plansBoth.length, 2);
assert.equal(plansBoth[0].targetDate, '2026-10-30');
assert.equal(plansBoth[1].targetDate, '2026-11-02');

const plansOnlyEnd = buildReminderPlans(parsed.orders[1], '2026-11-01');
assert.equal(plansOnlyEnd.length, 1);
assert.equal(plansOnlyEnd[0].targetDate, '2026-11-02');

// 5b. Legacy FB link in phone field migrates cleanly to Col P (fbLink), and separate phone + fbLink both persist
const fbBatch = buildBatchRowWrite(143, {
  customerName: 'Khách FB',
  product: 'canva',
  phone: 'https://facebook.com/khachhang.fb',
  channel: 'Facebook',
  salePrice: '300',
  costPrice: '',
  buyDate: '2026-10-24',
  months: '12',
});
assert.equal(fbBatch.ops[0].data[0][2], '');
assert.equal(fbBatch.ops[0].data[0][13], 'https://facebook.com/khachhang.fb');
const fbPlans = buildReminderPlans({
  rowNumber: 143,
  stt: 136,
  customerName: 'Khách FB',
  product: 'canva',
  phone: 'https://facebook.com/khachhang.fb',
  channel: 'Facebook',
  endDateISO: '2026-11-10',
}, '2026-10-24');
assert.ok(fbPlans[0].description.includes('Liên hệ (FB): https://facebook.com/khachhang.fb'));

const bothContactBatch = buildBatchRowWrite(144, {
  customerName: 'Khách Đủ Liên Hệ',
  product: 'gemini',
  phone: '0900000099',
  fbLink: 'fb.com/khachdu.lienhe',
  channel: 'Facebook',
  salePrice: '500',
  costPrice: '150',
  buyDate: '2026-10-24',
  months: '15 ngày',
});
assert.equal(bothContactBatch.ops[0].data[0][2], "'0900000099");
assert.equal(bothContactBatch.ops[0].data[0][13], 'https://fb.com/khachdu.lienhe');
assert.equal(bothContactBatch.ops[0].data[0][7], '15 ngày');
assert.equal(bothContactBatch.resolvedEndISO, '2026-11-08');
const bothPlans = buildReminderPlans({
  rowNumber: 144,
  stt: 137,
  customerName: 'Khách Đủ Liên Hệ',
  product: 'gemini',
  phone: '0900000099',
  fbLink: 'https://fb.com/khachdu.lienhe',
  channel: 'Facebook',
  endDateISO: '2026-11-08',
}, '2026-10-24');
assert.ok(bothPlans[0].description.includes('SĐT: 0900000099'));
assert.ok(bothPlans[0].description.includes('Liên hệ (FB): https://fb.com/khachdu.lienhe'));

// 6. Password hashing & signed session tokens
const { salt, hash } = hashPassword('badao132');
assert.equal(verifyPassword('badao132', hash, salt), true);
assert.equal(verifyPassword('wrongpass', hash, salt), false);

const secret = 'test-secret-key';
const token = createSessionToken(secret, 'badaoqn132@gmail.com', 1000, 5000);
assert.equal(verifySessionToken(token, secret, 3000).email, 'badaoqn132@gmail.com');
assert.equal(verifySessionToken(token, secret, 7000), null);
assert.equal(verifySessionToken(token, 'wrong-secret', 3000), null);

// 7. Account & 2FA vault cell sanitization and sheet ops
assert.equal(sanitizeAccountCell('=1+1'), "'=1+1");
assert.equal(sanitizeAccountCell('+84901234567'), "'+84901234567");
assert.equal(sanitizeAccountCell('048291'), "'048291");
assert.equal(sanitizeAccountCell('JBSWY3DPEHPK3PXP'), 'JBSWY3DPEHPK3PXP');
assert.equal(sanitizeAccountCell('   '), '');

const accOps = buildAccountsSheetOps([
  {
    profile: 'Profile 1 · Thanh Chí',
    service: 'Gemini',
    tier: 'Pro',
    username: 'mau.tk016@example.com',
    password: '048291',
    passkey: 'Đã bật Passkey (Chrome Enclave)',
    twoFa: 'JBSWY3DPEHPK3PXP',
    phone: '0900000010',
    recoveryEmail: 'badaoqn132@gmail.com',
    activatedAt: '2026-08-07',
    duration: '12',
    expiresAt: '2027-08-07',
    familyMembers: 'Hoa Mẫu, Kiệt Võ',
    note: 'Nhóm chính',
    updatedAt: '2026-11-26',
  },
  { profile: '', service: '', tier: '', username: '', password: '', passkey: '', twoFa: '', phone: '', recoveryEmail: '', activatedAt: '', duration: '', expiresAt: '', familyMembers: '', note: '' },
  {
    profile: 'Edge Default · Plus',
    service: 'ChatGPT',
    tier: 'Plus',
    username: 'plus@example.com',
    password: '=Pass@123',
    passkey: '',
    twoFa: '',
    phone: '+84901234567',
    recoveryEmail: '',
    activatedAt: '2026-11-01',
    duration: '30 ngày',
    expiresAt: '2026-12-01',
    familyMembers: '',
    note: 'Team',
    updatedAt: '2026-11-26',
  },
]);
assert.equal(accOps.sheetName, ACCOUNTS_SHEET_NAME);
assert.equal(accOps.rows.length, 2);
assert.equal(accOps.ops[0].range, "'KhoTaiKhoan'!A1:P3");
assert.equal(accOps.ops[0].data[0][1], 'Hồ sơ');
assert.equal(accOps.ops[0].data[0][3], 'Hạng TK');
assert.equal(accOps.ops[0].data[0][6], 'Passkey');
assert.equal(accOps.ops[0].data[0][7], 'Chuỗi 2FA');
assert.equal(accOps.ops[0].data[0][8], 'Số điện thoại');
assert.equal(accOps.ops[0].data[0][9], 'Email xác minh');
assert.equal(accOps.ops[0].data[0][13], 'Nhóm gia đình');
assert.equal(accOps.ops[0].data[1][0], '1');
assert.equal(accOps.ops[0].data[1][1], 'Profile 1 · Thanh Chí');
assert.equal(accOps.ops[0].data[1][3], 'Pro');
assert.equal(accOps.ops[0].data[1][5], "'048291");
assert.equal(accOps.ops[0].data[1][6], 'Đã bật Passkey (Chrome Enclave)');
assert.equal(accOps.ops[0].data[1][8], "'0900000010");
assert.equal(accOps.ops[0].data[1][9], 'badaoqn132@gmail.com');
assert.equal(accOps.ops[0].data[1][10], "'07-08-2026");
assert.equal(accOps.ops[0].data[1][11], '12 tháng');
assert.equal(accOps.ops[0].data[1][12], "'07-08-2027");
assert.equal(accOps.ops[0].data[1][13], 'Hoa Mẫu, Kiệt Võ');
assert.equal(accOps.ops[0].data[2][5], "'=Pass@123");
assert.equal(accOps.ops[0].data[2][8], "'+84901234567");
assert.equal(accOps.ops[0].data[2][11], '30 ngày');

// 8. Pro-rata refund calculation
const refMid = calculateProRataRefund({
  salePriceVnd: 620000,
  buyDateISO: '2026-08-07',
  endDateISO: '2027-08-07',
  usedUntilISO: '2026-11-30',
});
assert.equal(refMid.valid, true);
assert.equal(refMid.totalDays, 365);
assert.equal(refMid.usedDays, 115);
assert.equal(refMid.remainingDays, 250);
assert.equal(refMid.refundExact, 424658);
assert.equal(refMid.usedAmount, 195342);
assert.equal(refMid.refundRounded1k, 425000);
assert.equal(refMid.usedAmount + refMid.refundExact, 620000);

const refByDays = calculateProRataRefund({
  salePriceVnd: 300000,
  totalDaysInput: 90,
  usedDaysInput: 30,
});
assert.equal(refByDays.valid, true);
assert.equal(refByDays.refundExact, 200000);
assert.equal(refByDays.usedAmount, 100000);

const refExpired = calculateProRataRefund({
  salePriceVnd: 400000,
  totalDaysInput: 365,
  usedDaysInput: 400,
});
assert.equal(refExpired.valid, true);
assert.equal(refExpired.isExpired, true);
assert.equal(refExpired.refundExact, 0);

const refBeforeBuy = calculateProRataRefund({
  salePriceVnd: 400000,
  buyDateISO: '2026-11-10',
  endDateISO: '2027-11-10',
  usedUntilISO: '2026-11-01',
});
assert.equal(refBeforeBuy.valid, false);
assert.equal(refBeforeBuy.reason, 'used_before_buy');

// 9. Refund ledger impact toggle & HoanTien sheet ops
const sampleRefunds = [
  {
    id: 'r1',
    refundDate: '2026-11-28',
    subject: 'Minh Lý - Gemini Pro',
    product: 'gemini',
    salePriceVnd: 620000,
    buyDate: '2026-08-07',
    totalDays: 365,
    usedDays: 115,
    refundAmount: 425000,
    enabled: true,
    note: 'Hoàn theo ngày',
    updatedAt: '2026-11-30',
  },
  {
    id: 'r2',
    refundDate: '2026-10-15',
    subject: 'Khách B - Netflix',
    product: 'netflix',
    salePriceVnd: 150000,
    buyDate: '2026-10-01',
    totalDays: 30,
    usedDays: 14,
    refundAmount: 80000,
    enabled: false,
    note: 'Tạm tắt không trừ',
    updatedAt: '2026-11-30',
  },
];
const impOn = summarizeRefundImpact(sampleRefunds, { deductRefunds: true });
assert.equal(impOn.totalCount, 2);
assert.equal(impOn.totalRefundVnd, 505000);
assert.equal(impOn.enabledCount, 1);
assert.equal(impOn.enabledRefundVnd, 425000);
assert.equal(impOn.appliedDeductionVnd, 425000);

const impOff = summarizeRefundImpact(sampleRefunds, { deductRefunds: false });
assert.equal(impOff.enabledRefundVnd, 425000);
assert.equal(impOff.appliedDeductionVnd, 0);

const impRange = summarizeRefundImpact(sampleRefunds, { deductRefunds: true, fromISO: '2026-11-01', toISO: '2026-11-30' });
assert.equal(impRange.totalCount, 1);
assert.equal(impRange.appliedDeductionVnd, 425000);

const refOps = buildRefundsSheetOps(sampleRefunds);
assert.equal(refOps.sheetName, REFUNDS_SHEET_NAME);
assert.equal(refOps.rows.length, 2);
assert.equal(refOps.ops[0].range, "'HoanTien'!A1:L3");
assert.equal(refOps.ops[0].data[1][1], '28-11-2026');
assert.equal(refOps.ops[0].data[1][9], 'Bật');
assert.equal(refOps.ops[0].data[2][9], 'Tắt');

// 10. Customer quick-jump matching & next-customer cycling
const {
  findCustomerMatches,
  stepJumpIndex,
} = require('./lib');

const sampleOrdersForJump = [
  {
    stt: 1,
    rowNumber: 8,
    customerName: 'Hoa Mẫu',
    product: 'gemini',
    phone: '0901234567',
    customerEmail: 'thuy@gmail.com',
    famEmail: 'fam_vip@gmail.com',
    source: 'ShopA',
    note: 'Gia hạn 12 tháng',
    buyDateISO: '2026-01-10',
    endDateISO: '2027-01-10',
  },
  {
    stt: 2,
    rowNumber: 9,
    customerName: 'Minh Khôi',
    product: 'gemini',
    phone: '0988777666',
    customerEmail: 'khoi@gmail.com',
    famEmail: 'fam_vip@gmail.com',
    source: '',
    note: '',
    buyDateISO: '2026-02-10',
    endDateISO: '2027-02-10',
  },
  {
    stt: 3,
    rowNumber: 10,
    customerName: 'Lan Anh',
    product: 'netflix',
    phone: '0911222333',
    customerEmail: 'lananh@gmail.com',
    famEmail: 'fam_vip@gmail.com',
    source: '',
    note: 'Hộ gia đình',
    buyDateISO: '2026-03-10',
    endDateISO: '2027-03-10',
  },
];

const famMatches = findCustomerMatches(sampleOrdersForJump, 'fam_vip@gmail.com');
assert.equal(famMatches.length, 3);
assert.deepEqual(famMatches.map((m) => m.rowNumber), [8, 9, 10]);
assert.equal(famMatches[0].matchedFields[0].label, 'Mail Fam');

const custEmailMatches = findCustomerMatches(sampleOrdersForJump, 'khoi@gmail.com');
assert.equal(custEmailMatches.length, 1);
assert.equal(custEmailMatches[0].rowNumber, 9);
assert.equal(custEmailMatches[0].matchedFields[0].label, 'Mail khách');

const accentMatches = findCustomerMatches(sampleOrdersForJump, 'hoa mau');
assert.equal(accentMatches.length, 1);
assert.equal(accentMatches[0].rowNumber, 8);
assert.equal(accentMatches[0].matchedFields[0].label, 'Tên khách');

const phoneMatches = findCustomerMatches(sampleOrdersForJump, '0901 234 567');
assert.equal(phoneMatches.length, 1);
assert.equal(phoneMatches[0].rowNumber, 8);
assert.equal(phoneMatches[0].matchedFields[0].label, 'SĐT');

const fbLinkMatches = findCustomerMatches(
  [{ rowNumber: 99, customerName: 'Anh FB', phone: '0909888777', fbLink: 'https://facebook.com/anhfb.vip' }],
  'anhfb.vip'
);
assert.equal(fbLinkMatches.length, 1);
assert.equal(fbLinkMatches[0].matchedFields[0].label, 'Link FB');

assert.equal(stepJumpIndex(0, 3, 1), 1);
assert.equal(stepJumpIndex(1, 3, 1), 2);
assert.equal(stepJumpIndex(2, 3, 1), 0);
assert.equal(stepJumpIndex(0, 3, -1), 2);
assert.equal(stepJumpIndex(2, 3, -1), 1);
assert.equal(stepJumpIndex(-1, 3, 1), 0);
assert.equal(stepJumpIndex(0, 0, 1), -1);

// 11. Missed reminders classification (mark reminded & dismiss without losing order)
const {
  MISSED_REMINDER_DAYS_THRESHOLD,
  buildMissedReminderKey,
  classifyMissedReminders,
} = require('./lib');

assert.equal(MISSED_REMINDER_DAYS_THRESHOLD, 3);
const sampleMissedOrders = [
  { rowNumber: 8, customerName: 'Quá hạn cũ', endDateISO: '2026-11-20', daysLeft: -12 },
  { rowNumber: 9, customerName: 'Hạn hôm nay', endDateISO: '2026-12-02', daysLeft: 0 },
  { rowNumber: 10, customerName: 'Trong mốc 3 ngày', endDateISO: '2026-12-04', daysLeft: 2 },
  { rowNumber: 11, customerName: 'Đã gia hạn lại', endDateISO: '2026-11-10', daysLeft: -5, renewedByRow: 20 },
  { rowNumber: 12, customerName: 'Còn xa hạn', endDateISO: '2026-12-25', daysLeft: 20 },
];

const resPending = classifyMissedReminders(sampleMissedOrders, {});
assert.equal(resPending.activeItems.length, 3);
assert.equal(resPending.unremindedItems.length, 3);
assert.equal(resPending.overdueUnremindedItems.length, 1);
assert.equal(resPending.dueSoonUnremindedItems.length, 2);

const key8 = buildMissedReminderKey(sampleMissedOrders[0]);
const key9 = buildMissedReminderKey(sampleMissedOrders[1]);
const state1 = { [key8]: { status: 'reminded', updatedAt: '2026-12-02' } };
const resReminded = classifyMissedReminders(sampleMissedOrders, state1);
assert.equal(resReminded.unremindedItems.length, 2);
assert.equal(resReminded.remindedItems.length, 1);
assert.equal(resReminded.activeItems.length, 3);

const state2 = {
  ...state1,
  [key9]: { status: 'dismissed', updatedAt: '2026-12-02' },
};
const resDismissed = classifyMissedReminders(sampleMissedOrders, state2);
assert.equal(resDismissed.activeItems.length, 2);
assert.equal(resDismissed.unremindedItems.length, 1);
assert.equal(resDismissed.dismissedItems.length, 1);
assert.equal(sampleMissedOrders.length, 5);

const renewedRow9Orders = sampleMissedOrders.map((o) => (
  o.rowNumber === 9 ? { ...o, endDateISO: '2027-12-02', daysLeft: -1 } : o
));
const resNewCycle = classifyMissedReminders(renewedRow9Orders, state2);
assert.equal(resNewCycle.unremindedItems.some((it) => it.rowNumber === 9), true);

// 12. Package tier inference & family member extraction/merge
const {
  inferOrderPackageTier,
  extractFamilyAccountsFromOrders,
  mergeDiscoveredAccounts,
  isGoogleEcosystemService,
  mergeUnifiedService,
  mergeUnifiedTier,
  dedupeFamilyMemberLines,
} = require('./lib');

const ultraSet = new Set(['mau.tk017@example.com', 'mau.tk018@example.com']);
assert.equal(
  inferOrderPackageTier({ product: 'gemini', famEmail: 'mau.tk017@example.com', salePrice: '620' }, { ultraEmails: ultraSet }),
  'Google AI Ultra (Family)'
);
assert.equal(
  inferOrderPackageTier({ product: 'gemini', customerEmail: 'duc@gmail.com', salePrice: '3.600' }, { ultraEmails: ultraSet }),
  'Google AI Ultra'
);
assert.equal(
  inferOrderPackageTier({ product: 'gemini', famEmail: 'mau.tk016@example.com', salePrice: '620' }, { ultraEmails: ultraSet }),
  'Google AI Pro (Family)'
);
assert.equal(
  inferOrderPackageTier({ product: 'office', famEmail: 'mau.tk006@example.com', salePrice: '250' }, { ultraEmails: ultraSet }),
  'Microsoft 365 Family'
);
assert.equal(
  inferOrderPackageTier({ product: 'chat gpt', customerEmail: 'mau.tk001@example.com', note: 'gói Go', salePrice: '1.300' }, { ultraEmails: ultraSet }),
  'ChatGPT Go'
);

const sampleOrdersForFam = [
  {
    rowNumber: 17,
    customerName: 'Mẫu Năm',
    product: 'mathpix',
    customerEmail: '',
    famEmail: 'mau.tk017@example.com',
    buyDateISO: '2026-08-14',
    endDateISO: '2027-08-14',
    months: '12',
    salePrice: '350',
    note: '',
  },
  {
    rowNumber: 46,
    customerName: 'Nguyễn Mẫu Sáu',
    product: 'gemini',
    customerEmail: 'mau.tk002@example.com',
    famEmail: 'mau.tk017@example.com',
    buyDateISO: '2026-05-05',
    endDateISO: '2027-05-05',
    months: '12',
    salePrice: '620',
    note: '',
  },
  {
    rowNumber: 145,
    customerName: 'anh Mẫu',
    product: 'gemini',
    customerEmail: 'mau.tk030@example.com',
    famEmail: 'mau.tk019@example.com',
    buyDateISO: '2026-10-24',
    endDateISO: '2027-10-24',
    months: '12',
    salePrice: '800',
    note: 'mua 2 mail, mail 2: mau.tk010@example.com',
  },
];

const extracted = extractFamilyAccountsFromOrders(sampleOrdersForFam, { ultraEmails: ultraSet });
assert.equal(extracted.length, 3);
const gemini136 = extracted.find((a) => a.username === 'mau.tk017@example.com' && a.service === 'Gemini');
const mathpix136 = extracted.find((a) => a.username === 'mau.tk017@example.com' && a.service === 'Mathpix');
const gemini145 = extracted.find((a) => a.username === 'mau.tk019@example.com' && a.service === 'Gemini');
assert.equal(gemini136.tier, 'Google AI Ultra (Family)');
assert.equal(mathpix136.tier, 'Mathpix Pro');
assert.ok(gemini145.familyMembers.includes('anh Mẫu (mau.tk030@example.com)'));
assert.ok(gemini145.familyMembers.includes('anh Mẫu (mau.tk010@example.com)'));

const merged = mergeDiscoveredAccounts(
  [
    {
      id: 'existing-1',
      service: 'Gemini',
      tier: '',
      username: 'mau.tk019@example.com',
      password: 'kept-password',
      twoFa: 'KEPT-2FA',
      familyMembers: 'Mẫu GV Ba (mau.tk003@example.com)',
    },
  ],
  [{ service: 'Gemini', tier: 'Google AI Pro', username: 'mau.tk020@example.com', familyMembers: '' }],
  extracted,
  new Set(['mau.tk020@example.com|gemini'])
);
assert.equal(merged.length, 2);
const m145 = merged.find((a) => a.username === 'mau.tk019@example.com');
assert.equal(m145.service, 'Google / Gmail');
assert.equal(m145.password, 'kept-password');
assert.equal(m145.twoFa, 'KEPT-2FA');
assert.equal(m145.tier, 'Google AI Pro (Family)');
assert.ok(m145.familyMembers.includes('Mẫu GV Ba (mau.tk003@example.com)'));
assert.ok(m145.familyMembers.includes('anh Mẫu (mau.tk010@example.com)'));
const m136 = merged.find((a) => a.username === 'mau.tk017@example.com');
assert.equal(m136.service, 'Google / Gmail + Mathpix');
assert.equal(m136.tier, 'Google AI Ultra (Family)');
assert.equal(merged.some((a) => a.username === 'mau.tk020@example.com'), false);

// 13. 2FA Base32 TOTP verification, health audit, email deduplication & standalone extraction
const {
  normalizeBase32TwoFa,
  generateTotpSync,
  auditAccountHealth,
  extractStandaloneAccountsFromOrders,
  inferServiceFromLoginUrl,
} = require('./lib');

const b32Spaced = normalizeBase32TwoFa('jbsw y3dp ehp k3px p===');
assert.equal(b32Spaced.valid, true);
assert.equal(b32Spaced.normalized, 'JBSWY3DPEHPK3PXP');

const b32Uri = normalizeBase32TwoFa('otpauth://totp/Google:test@gmail.com?secret=JBSWY3DPEHPK3PXP&issuer=Google');
assert.equal(b32Uri.valid, true);
assert.equal(b32Uri.isOtpAuthUri, true);
assert.equal(b32Uri.normalized, 'JBSWY3DPEHPK3PXP');

const b32Bad = normalizeBase32TwoFa('NOT_VALID_189');
assert.equal(b32Bad.valid, false);

// Deterministic TOTP at epoch 59_000 ms (counter = 1, RFC-style HMAC-SHA1 verification)
const totp1 = generateTotpSync('JBSWY3DPEHPK3PXP', 59000);
assert.equal(totp1.valid, true);
assert.equal(/^\d{6}$/.test(totp1.code), true);
assert.equal(totp1.secondsLeft, 1);
const totpFromUri = generateTotpSync('otpauth://totp/Test?secret=jbswy3dpehpk3pxp', 59000);
assert.equal(totpFromUri.code, totp1.code);
const totpBad = generateTotpSync('12345');
assert.equal(totpBad.valid, false);
assert.equal(totpBad.code, '');

// Health audit checks
const healthyAudit = auditAccountHealth(
  {
    password: 'sample-secret-value',
    twoFa: 'JBSWY3DPEHPK3PXP',
    tier: 'Google AI Pro (5TB)',
    activatedAt: '2026-11-15',
    duration: '12',
    expiresAt: '2027-11-15',
  },
  '2026-12-06'
);
assert.equal(healthyAudit.hasPassword, true);
assert.equal(healthyAudit.twoFaValid, true);
assert.equal(healthyAudit.dateConsistent, true);
assert.deepEqual(healthyAudit.issues, []);

const mismatchAudit = auditAccountHealth(
  {
    password: '',
    twoFa: 'INVALID-2FA',
    tier: '',
    activatedAt: '2025-12-22',
    duration: '18',
    expiresAt: '2028-04-01',
  },
  '2026-12-06'
);
assert.equal(mismatchAudit.twoFaValid, false);
assert.equal(mismatchAudit.dateConsistent, false);
assert.ok(mismatchAudit.issues.includes('Sai 2FA'));
assert.ok(mismatchAudit.issues.includes('Thiếu MK'));
assert.ok(mismatchAudit.issues.includes('Lệch hạn'));

// Deduplicate family members by lowercase email & keep latest active order cycle dates
const multiCycleOrders = [
  {
    rowNumber: 20,
    stt: 13,
    customerName: 'Huyền',
    product: 'gemini',
    customerEmail: 'mau.tk011@example.com',
    famEmail: 'mau.tk021@example.com',
    buyDateISO: '2025-12-22',
    endDateISO: '2026-12-22',
    months: '12',
    salePrice: '500',
    note: '',
  },
  {
    rowNumber: 120,
    stt: 113,
    customerName: 'Mẫu Tám',
    product: 'gemini',
    customerEmail: 'mau.tk011@example.com',
    famEmail: 'mau.tk021@example.com',
    buyDateISO: '2026-09-29',
    endDateISO: '2028-04-01',
    months: '18',
    salePrice: '750',
    note: '',
  },
  {
    rowNumber: 128,
    stt: 121,
    customerName: 'Đức Mẫu Một',
    product: 'gemini',
    customerEmail: 'mau.tk028@example.com',
    famEmail: '',
    buyDateISO: '2026-10-15',
    endDateISO: '2027-04-15',
    months: '6',
    salePrice: '3.000',
    note: '',
  },
];

const famDeduped = extractFamilyAccountsFromOrders(multiCycleOrders, { ultraEmails: ultraSet });
assert.equal(famDeduped.length, 1);
assert.equal(famDeduped[0].activatedAt, '2026-09-29');
assert.equal(famDeduped[0].duration, '18');
assert.equal(famDeduped[0].expiresAt, '2028-04-01');
assert.equal(famDeduped[0].familyMembers, 'Mẫu Tám (mau.tk011@example.com)');

const standaloneExtracted = extractStandaloneAccountsFromOrders(multiCycleOrders, {
  ultraEmails: ultraSet,
  familyAccounts: famDeduped,
});
assert.equal(standaloneExtracted.length, 1);
assert.equal(standaloneExtracted[0].username, 'mau.tk028@example.com');
assert.equal(standaloneExtracted[0].tier, 'Google AI Ultra');
assert.equal(standaloneExtracted[0].duration, '6');

// Stale v1 date reconciliation + tier upgrade + non-destructive password backfill
const reconciled = mergeDiscoveredAccounts(
  [
    {
      id: 'acc-153',
      service: 'Gemini',
      tier: 'Google AI Pro',
      username: 'mau.tk021@example.com',
      password: '',
      twoFa: '',
      activatedAt: '2025-12-22',
      duration: '18',
      expiresAt: '2028-04-01',
      familyMembers: 'Huyền (mau.tk011@example.com)',
    },
    {
      id: 'acc-5tb',
      service: 'Gemini',
      tier: 'Google AI Pro',
      username: 'mau.tk012@example.com',
      password: '',
      twoFa: '',
    },
  ],
  [
    {
      service: 'Gemini',
      tier: 'Google AI Pro (5TB)',
      username: 'mau.tk012@example.com',
      password: 'vault-pass-placeholder',
      twoFa: 'JBSWY3DPEHPK3PXP',
      activatedAt: '2026-11-15',
      duration: '12',
      expiresAt: '2027-11-15',
    },
  ],
  famDeduped,
  new Set()
);
const r153 = reconciled.find((a) => a.username === 'mau.tk021@example.com');
assert.equal(r153.activatedAt, '2026-09-29');
assert.equal(r153.expiresAt, '2028-04-01');
assert.equal(r153.familyMembers, 'Mẫu Tám (mau.tk011@example.com)');
const r5tb = reconciled.find((a) => a.username === 'mau.tk012@example.com');
assert.equal(r5tb.tier, 'Google AI Pro (5TB)');
assert.equal(r5tb.password, 'vault-pass-placeholder');
assert.equal(r5tb.twoFa, 'JBSWY3DPEHPK3PXP');

// 14. Browser profile label sanitization, 4-field merging, multi-profile combine, order phone extraction & health flags
assert.equal(
  sanitizeBrowserProfileLabel(
    'Profile 7',
    'mau.tk031@example.com | !@#SecretSuffix',
    'Thanh Chí ★☆',
    'mau.tk031@example.com',
    'Chrome'
  ),
  'Profile 7 · Thanh Chí'
);
assert.equal(
  sanitizeBrowserProfileLabel(
    'Profile 8',
    'mau.tk032@example.com $$$',
    '',
    'mau.tk032@example.com',
    'Chrome'
  ),
  'Profile 8'
);
assert.equal(
  sanitizeBrowserProfileLabel(
    'Default',
    'mau.tk033@example.com ~!@#',
    'Tài khoản Chính ✔',
    'mau.tk033@example.com',
    'Edge'
  ),
  'Edge Default · Tài khoản Chính'
);
assert.equal(
  sanitizeBrowserProfileLabel('Profile 9', 'Công việc AI', 'Thanh Chí', 'work@gmail.com', 'Chrome'),
  'Profile 9 · Công việc AI'
);

const standalonePhoneOrders = [
  {
    rowNumber: 50,
    stt: 43,
    customerName: 'Khách SĐT',
    product: 'gemini',
    phone: '0900000010',
    customerEmail: 'khachphone@gmail.com',
    famEmail: '',
    buyDateISO: '2026-10-01',
    endDateISO: '2027-10-01',
    months: '12',
    salePrice: '600',
    note: '',
  },
  {
    rowNumber: 51,
    stt: 44,
    customerName: 'Khách FB',
    product: 'gemini',
    phone: 'https://facebook.com/khachfb',
    customerEmail: 'khachfb@gmail.com',
    famEmail: '',
    buyDateISO: '2026-10-02',
    endDateISO: '2027-10-02',
    months: '12',
    salePrice: '600',
    note: '',
  },
];
const standaloneWithPhone = extractStandaloneAccountsFromOrders(standalonePhoneOrders);
assert.equal(standaloneWithPhone.find((a) => a.username === 'khachphone@gmail.com').phone, '0900000010');
assert.equal(standaloneWithPhone.find((a) => a.username === 'khachfb@gmail.com').phone, '');

const merged4Fields = mergeDiscoveredAccounts(
  [
    {
      id: 'acc-p1',
      profile: 'Profile 1 · Thanh Chí',
      service: 'Gemini',
      tier: 'Google AI Pro',
      username: 'mau.tk029@example.com',
      password: 'kept-secret-password',
      passkey: 'Đã bật Passkey (Chrome Enclave)',
      twoFa: 'JBSWY3DPEHPK3PXP',
      phone: '0901111222',
      recoveryEmail: '',
      note: 'Ghi chú cũ · Khôi phục: recover10@gmail.com',
    },
  ],
  [
    {
      profile: 'Edge Default · Thanh Chí',
      service: 'Gemini',
      tier: 'Google AI Pro',
      username: 'mau.tk029@example.com',
      password: 'should-not-overwrite',
      passkey: 'Passkey khác',
      twoFa: 'AAAAAAAAAAAAAAAA',
      phone: '0999888777',
      recoveryEmail: 'other@gmail.com',
    },
    {
      profile: 'Profile 2 · Bách',
      service: 'Gmail',
      username: 'newgmail2@gmail.com',
      passkey: 'Đã thiết lập Passkey Google',
      phone: '0912345678',
      note: 'Khôi phục: backup2@gmail.com',
    },
  ],
  [],
  new Set()
);
const merged10 = merged4Fields.find((a) => a.username === 'mau.tk029@example.com');
assert.equal(merged10.profile, 'Profile 1 · Thanh Chí | Edge Default · Thanh Chí');
assert.equal(merged10.password, 'kept-secret-password');
assert.equal(merged10.passkey, 'Đã bật Passkey (Chrome Enclave)');
assert.equal(merged10.twoFa, 'JBSWY3DPEHPK3PXP');
assert.equal(merged10.phone, '0901111222');
assert.equal(merged10.recoveryEmail, 'recover10@gmail.com');

const mergedNew2 = merged4Fields.find((a) => a.username === 'newgmail2@gmail.com');
assert.equal(mergedNew2.service, 'Google / Gmail');
assert.equal(mergedNew2.profile, 'Profile 2 · Bách');
assert.equal(mergedNew2.passkey, 'Đã thiết lập Passkey Google');
assert.equal(mergedNew2.phone, '0912345678');
assert.equal(mergedNew2.recoveryEmail, 'backup2@gmail.com');

// Unified Google / Gmail helpers, email-keyed self-deduplication & tier upgrade
assert.equal(isGoogleEcosystemService('Gmail'), true);
assert.equal(isGoogleEcosystemService('Gemini'), true);
assert.equal(isGoogleEcosystemService('Google One'), true);
assert.equal(isGoogleEcosystemService('Google AI'), true);
assert.equal(isGoogleEcosystemService('YouTube'), true);
assert.equal(isGoogleEcosystemService('Drive'), true);
assert.equal(isGoogleEcosystemService('ChatGPT'), false);

assert.equal(mergeUnifiedService('Gmail', 'Gemini'), 'Google / Gmail');
assert.equal(mergeUnifiedService('Gmail', ''), 'Google / Gmail');
assert.equal(mergeUnifiedService('Google / Gmail', 'ChatGPT'), 'Google / Gmail + ChatGPT');
assert.equal(mergeUnifiedService('Gmail', 'Gemini + ChatGPT'), 'Google / Gmail + ChatGPT');
assert.equal(mergeUnifiedService('ChatGPT', 'Gemini'), 'Google / Gmail + ChatGPT');
assert.equal(mergeUnifiedService('Google / Gmail + ChatGPT', 'ChatGPT'), 'Google / Gmail + ChatGPT');
assert.equal(mergeUnifiedService('Google / Gmail + ChatGPT', 'Mathpix'), 'Google / Gmail + ChatGPT + Mathpix');

assert.equal(mergeUnifiedTier('Tài khoản Gmail', 'Google AI Pro'), 'Google AI Pro');
assert.equal(mergeUnifiedTier('Miễn phí', 'Google AI Plus'), 'Google AI Plus');
assert.equal(mergeUnifiedTier('Google AI Pro', 'Tài khoản Gmail'), 'Google AI Pro');
assert.equal(mergeUnifiedTier('Free', 'Google AI Ultra'), 'Google AI Ultra');
assert.equal(mergeUnifiedTier('', 'Tài khoản Gmail'), 'Tài khoản Gmail');

// Self-dedup duplicate-email rows already present in currentAccounts without losing secrets/family
const selfDeduped = mergeDiscoveredAccounts(
  [
    {
      id: 'dup-1',
      profile: 'Profile 15 · Chí',
      service: 'Gmail',
      tier: 'Tài khoản Gmail',
      username: 'mau.tk022@example.com',
      password: '',
      passkey: 'Đã bật Passkey (Chrome Enclave)',
      twoFa: '',
      phone: '0901112233',
      recoveryEmail: '',
      familyMembers: 'Thành viên A (a@gmail.com)',
      note: 'Hồ sơ Chrome',
    },
    {
      id: 'dup-2',
      profile: 'Profile 15 · Chí',
      service: 'Gemini',
      tier: 'Google AI Pro',
      username: 'mau.tk022@example.com',
      password: 'kept-vault-password',
      twoFa: 'JBSWY3DPEHPK3PXP',
      recoveryEmail: 'backup151@gmail.com',
      activatedAt: '2026-09-01',
      duration: '12',
      expiresAt: '2027-09-01',
      familyMembers: 'Thành viên B (b@gmail.com)',
      note: 'Ghi chú Gemini',
    },
    {
      id: 'dup-3',
      service: 'ChatGPT',
      tier: 'ChatGPT Plus',
      username: 'MAU.TK022@EXAMPLE.COM',
      note: 'Dùng chung ChatGPT',
    },
    {
      id: 'member-1',
      service: 'Gmail',
      tier: 'Tài khoản Gmail',
      username: 'mau.tk023@example.com',
      familyMembers: 'Chủ nhóm: mau.tk024@example.com',
    },
  ],
  [
    {
      service: 'Google / Gmail',
      tier: 'Tài khoản Gmail',
      username: 'mau.tk023@example.com',
      profile: 'Profile 174 · Thành viên',
    },
  ],
  { deletedKeys: new Set() }
);
assert.equal(selfDeduped.length, 2);
const u151 = selfDeduped.find((a) => a.username.toLowerCase() === 'mau.tk022@example.com');
assert.equal(u151.service, 'Google / Gmail + ChatGPT');
assert.equal(u151.tier, 'Google AI Pro (Family)');
assert.equal(u151.password, 'kept-vault-password');
assert.equal(u151.twoFa, 'JBSWY3DPEHPK3PXP');
assert.equal(u151.passkey, 'Đã bật Passkey (Chrome Enclave)');
assert.equal(u151.phone, '0901112233');
assert.equal(u151.recoveryEmail, 'backup151@gmail.com');
assert.ok(u151.familyMembers.includes('Thành viên A (a@gmail.com)'));
assert.ok(u151.familyMembers.includes('Thành viên B (b@gmail.com)'));
assert.ok(u151.note.includes('Ghi chú Gemini'));
assert.ok(u151.note.includes('Dùng chung ChatGPT'));

const u270 = selfDeduped.find((a) => a.username.toLowerCase() === 'mau.tk023@example.com');
assert.equal(u270.service, 'Google / Gmail');
assert.equal(u270.tier, 'Tài khoản Gmail');
assert.equal(u270.familyMembers, 'Chủ nhóm: mau.tk024@example.com');

assert.deepEqual(
  dedupeFamilyMemberLines([
    'Chủ nhóm: mau.tk024@example.com',
    'Chủ nhóm: mau.tk024@example.com',
    'Thành viên A (a@gmail.com)',
    'Thành viên A Đầy Đủ (a@gmail.com) (Quản lý)',
  ]),
  ['Chủ nhóm: mau.tk024@example.com', 'Thành viên A Đầy Đủ (a@gmail.com) (Quản lý)']
);

assert.deepEqual(
  dedupeFamilyMemberLines([
    'Chủ nhóm: mau.tk009@example.com (Mẫu Trưởng)',
    'Thành viên cùng nhóm: Mẫu Hai (mau.tk034@example.com) · Mẫu Ba (mau.tk004@example.com)',
    'Mẫu Trưởng (mau.tk009@example.com) (Quản lý)',
    'Mẫu Hai (mau.tk034@example.com)',
    'Mẫu Ba (mau.tk004@example.com)',
  ]),
  [
    'Chủ nhóm: mau.tk009@example.com (Mẫu Trưởng)',
    'Mẫu Hai (mau.tk034@example.com)',
    'Mẫu Ba (mau.tk004@example.com)',
  ]
);

const health4 = auditAccountHealth(
  {
    profile: 'Profile 1 · Thanh Chí',
    username: 'mau.tk029@example.com',
    password: 'kept-secret-password',
    passkey: 'Đã bật Passkey (Chrome Enclave)',
    twoFa: 'JBSWY3DPEHPK3PXP',
    phone: '0901111222',
    recoveryEmail: 'recover10@gmail.com',
    tier: 'Google AI Pro',
    activatedAt: '2026-11-01',
    duration: '12',
    expiresAt: '2027-11-01',
  },
  '2026-12-07'
);
assert.equal(health4.hasProfile, true);
assert.equal(health4.hasPasskey, true);
assert.equal(health4.hasPhone, true);
assert.equal(health4.hasRecoveryEmail, true);
assert.equal(health4.profileSyncedWithEmail, true);
assert.deepEqual(health4.issues, []);

// 14. Browser saved-login URL service inference & retrieval merge safety
assert.equal(inferServiceFromLoginUrl('https://accounts.google.com/v3/signin'), 'Google / Gmail');
assert.equal(inferServiceFromLoginUrl('https://mail.google.com/mail/u/0/'), 'Google / Gmail');
assert.equal(inferServiceFromLoginUrl('https://gemini.google.com/app'), 'Google / Gmail');
assert.equal(inferServiceFromLoginUrl('https://one.google.com/about/plans'), 'Google / Gmail');
assert.equal(inferServiceFromLoginUrl('https://auth.openai.com/log-in'), 'ChatGPT');
assert.equal(inferServiceFromLoginUrl('https://chatgpt.com/'), 'ChatGPT');
assert.equal(inferServiceFromLoginUrl('https://www.netflix.com/login'), 'Netflix');
assert.equal(inferServiceFromLoginUrl('https://www.canva.com/login'), 'Canva');
assert.equal(inferServiceFromLoginUrl('https://mathpix.com/login'), 'Mathpix');
assert.equal(inferServiceFromLoginUrl('https://www.capcut.com/login'), 'CapCut');
assert.equal(inferServiceFromLoginUrl('https://accounts.spotify.com/en/login'), 'Spotify');
assert.equal(inferServiceFromLoginUrl('https://login.microsoftonline.com/common/oauth2'), 'Office');
assert.equal(inferServiceFromLoginUrl('https://login.live.com/login.srf'), 'Office');
assert.equal(inferServiceFromLoginUrl('https://www.office.com/'), 'Office');
assert.equal(inferServiceFromLoginUrl('https://www.facebook.com/'), '');
assert.equal(inferServiceFromLoginUrl('https://vio.edu.vn/'), '');
assert.equal(inferServiceFromLoginUrl('https://auth.garena.com/'), '');
assert.equal(inferServiceFromLoginUrl('https://xbox.microsoft.com/'), '');

const retrievedMerged = mergeDiscoveredAccounts(
  [
    {
      id: 'acc-existing',
      profile: 'Profile 10 · Thanh Chí',
      service: 'Google / Gmail',
      tier: 'Google AI Pro (Family)',
      username: 'mau.tk025@example.com',
      password: 'kept-secret-password',
      twoFa: 'JBSWY3DPEHPK3PXP',
      familyMembers: 'Thành viên A (a@gmail.com)',
    },
  ],
  [],
  [
    {
      profile: 'Profile 10 · Thanh Chí',
      service: 'ChatGPT',
      username: 'mau.tk025@example.com',
    },
    {
      profile: 'Edge Default · Chính',
      service: 'Office',
      username: 'office_user@hotmail.com',
    },
    {
      profile: 'Profile 199 · Mới',
      service: 'Mathpix',
      username: 'newmathpix@gmail.com',
    },
  ],
  new Set()
);
assert.equal(retrievedMerged.length, 3);
const retExisting = retrievedMerged.find((a) => a.username === 'mau.tk025@example.com');
assert.equal(retExisting.service, 'Google / Gmail + ChatGPT');
assert.equal(retExisting.tier, 'Google AI Pro (Family)');
assert.equal(retExisting.password, 'kept-secret-password');
assert.equal(retExisting.twoFa, 'JBSWY3DPEHPK3PXP');
assert.ok(retExisting.familyMembers.includes('Thành viên A (a@gmail.com)'));
assert.equal(retrievedMerged.find((a) => a.username === 'office_user@hotmail.com').service, 'Office');
assert.equal(retrievedMerged.find((a) => a.username === 'newmathpix@gmail.com').service, 'Mathpix');

// 18. Quick 4-field copy (Mail, Password, 2FA, Link web 2FA) & splitLegacyContactFields
assert.equal(TWOFA_LIVE_URL, 'https://2fa.live/');
const quick4Full = buildAccountCopyQuick4Text({
  profile: 'Profile 99',
  service: 'Google / Gmail',
  username: 'shop1@gmail.com',
  password: 'pass-demo-123',
  twoFa: 'jbsw y3dp ehpk 3pxp',
  passkey: 'Chrome Enclave',
  phone: '0901234567',
  recoveryEmail: 'rec@gmail.com',
  familyMembers: 'Member 1 (m1@gmail.com)',
  note: 'Private note',
});
assert.equal(
  quick4Full,
  'shop1@gmail.com|pass-demo-123|JBSWY3DPEHPK3PXP\nLink web lấy 2FA: https://2fa.live/'
);
assert.ok(!quick4Full.includes('Profile 99') && !quick4Full.includes('Private note') && !quick4Full.includes('Member 1'));
assert.equal(buildAccountCopyQuick4Text({ username: 'onlymail@gmail.com' }), 'onlymail@gmail.com\nLink web lấy 2FA: https://2fa.live/');
assert.equal(
  buildAccountCopyQuick4Text({ account: 'mat@gmail.com', password: 'pw', twoFa: 'gezd gnbv gy3t qojq' }),
  'mat@gmail.com|pw|GEZDGNBVGY3TQOJQ\nLink web lấy 2FA: https://2fa.live/'
);
assert.equal(buildAccountCopyQuick4Text({ profile: 'P1', note: 'Only note' }), '');

assert.deepEqual(splitLegacyContactFields('0900000010', ''), { phone: '0900000010', fbLink: '' });
assert.deepEqual(splitLegacyContactFields('facebook.com/user1', ''), { phone: '', fbLink: 'https://facebook.com/user1' });
assert.deepEqual(splitLegacyContactFields('0900000010 | https://fb.com/user2', ''), { phone: '0900000010', fbLink: 'https://fb.com/user2' });
assert.deepEqual(splitLegacyContactFields('0900000010', 'fb.com/user3'), { phone: '0900000010', fbLink: 'https://fb.com/user3' });

const parsedSplit = parseSheetRows(
  [
    [], [], [], [], [], [], [],
    ['', '1', 'Khách A', 'gemini', 'https://www.facebook.com/khacha', 'Facebook', '500', '', '01-10-2026', '1', '01-11-2026', '', '', '', '', ''],
    ['', '2', 'Khách B', 'gemini', '0901112223', 'Facebook', '500', '', '01-10-2026', '15 ngày', '16-10-2026', '', '', '', '', 'https://facebook.com/khachb'],
  ],
  '2026-10-10',
  {}
);
assert.equal(parsedSplit.orders[0].phone, '');
assert.equal(parsedSplit.orders[0].fbLink, 'https://www.facebook.com/khacha');
assert.equal(parsedSplit.orders[1].phone, '0901112223');
assert.equal(parsedSplit.orders[1].fbLink, 'https://facebook.com/khachb');

// 19. Raw materials purchase ledger (NhapNguyenLieu): VND parsing, normalization, cost summary & Sheet ops
assert.equal(MATERIALS_SHEET_NAME, 'NhapNguyenLieu');
assert.equal(parseMaterialVndInput('150'), 150000);
assert.equal(parseMaterialVndInput('150k'), 150000);
assert.equal(parseMaterialVndInput('12.5k'), 12500);
assert.equal(parseMaterialVndInput('5.000'), 5000);
assert.equal(parseMaterialVndInput('1.250.000 đ'), 1250000);
assert.equal(parseMaterialVndInput('150000'), 150000);
assert.equal(parseMaterialVndInput(5000), 5000);
assert.equal(parseMaterialVndInput('0'), 0);
assert.equal(parseMaterialVndInput('-100'), 0);
assert.equal(parseMaterialVndInput('invalid'), 0);

const normMat = normalizeMaterialRecord(
  {
    id: "bad'id\"<1>",
    purchaseDate: '12-12-2026',
    type: 'Tài khoản gốc',
    name: 'Google AI Pro 18m',
    quantity: 0,
    priceVnd: '250',
    source: 'Trần Vỹ',
    account: 'raw1@gmail.com',
    password: '=secret0123',
    status: 'unknown-status',
    enabled: true,
    note: 'Bảo hành 3 tháng',
  },
  '2026-12-12'
);
assert.equal(normMat.id, 'badid1');
assert.equal(normMat.purchaseDate, '2026-12-12');
assert.equal(normMat.quantity, 1);
assert.equal(normMat.priceVnd, 250000);
assert.equal(normMat.status, 'active');

const sampleMaterials = [
  normMat,
  normalizeMaterialRecord({
    id: 'mat_2',
    purchaseDate: '2026-12-10',
    type: 'Mail trắng / Clone',
    name: 'Gmail cổ',
    quantity: 10,
    priceVnd: 50000,
    source: 'https://fb.com/supplier',
    account: '0901234567',
    password: '+pass@123',
    twoFa: 'JBSWY3DPEHPK3PXP',
    status: 'stock',
    enabled: false,
    note: 'Tạm chưa tính vốn',
  }),
  normalizeMaterialRecord({
    id: 'mat_3',
    purchaseDate: '2026-11-05',
    type: 'Link nâng cấp',
    name: 'Link 18m',
    quantity: 2,
    priceVnd: 100000,
    source: 'Shop B',
    status: 'used',
    enabled: true,
  }),
];
const matSummaryAll = summarizeMaterialCost(sampleMaterials, { includeMaterials: true });
assert.equal(matSummaryAll.totalCount, 3);
assert.equal(matSummaryAll.totalCostVnd, 400000);
assert.equal(matSummaryAll.enabledCount, 2);
assert.equal(matSummaryAll.enabledCostVnd, 350000);
assert.equal(matSummaryAll.appliedCostVnd, 350000);

const matSummaryOff = summarizeMaterialCost(sampleMaterials, { includeMaterials: false });
assert.equal(matSummaryOff.appliedCostVnd, 0);

const matSummaryDec = summarizeMaterialCost(sampleMaterials, {
  includeMaterials: true,
  fromISO: '2026-12-01',
  toISO: '2026-12-31',
});
assert.equal(matSummaryDec.totalCount, 2);
assert.equal(matSummaryDec.enabledCostVnd, 250000);
assert.equal(matSummaryDec.appliedCostVnd, 250000);

const matOps = buildMaterialsSheetOps([
  ...sampleMaterials,
  { priceVnd: 0, type: '', name: '', source: '', account: '', password: '', twoFa: '', note: '' },
]);
assert.equal(matOps.sheetName, 'NhapNguyenLieu');
assert.equal(matOps.headerRow.length, 14);
assert.equal(matOps.rows.length, 3);
assert.equal(matOps.ops[0].range, "'NhapNguyenLieu'!A1:N4");
assert.equal(matOps.rows[0][1], '12-12-2026');
assert.equal(matOps.rows[0][5], '250000');
assert.equal(matOps.rows[0][8], "'=secret0123"); // spreadsheet formula injection prevented
assert.equal(matOps.rows[1][7], "'0901234567"); // leading zero preserved
assert.equal(matOps.rows[1][8], "'+pass@123");
assert.equal(matOps.rows[1][10], 'Sẵn kho');
assert.equal(matOps.rows[1][11], 'Tắt');
assert.equal(matOps.rows[2][10], 'Đã dùng hết');
assert.equal(matOps.rows[2][11], 'Bật');

// 20. UI structure, semantic differentiation, button visibility & HTML/JS integrity
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootHtml = fs.readFileSync(path.join(__dirname, 'index.html'));
const publicHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
assert.equal(Buffer.compare(rootHtml, publicHtml), 0, 'index.html and public/index.html must be byte-for-byte identical');

const htmlText = rootHtml.toString('utf8');

// 20a. Every <script> block in index.html parses cleanly
const scriptMatches = [...htmlText.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
assert.ok(scriptMatches.length >= 2, 'Expected inline script blocks in index.html');
scriptMatches.forEach((m, idx) => {
  const code = m[1];
  if (code.trim()) {
    assert.doesNotThrow(() => new vm.Script(code, { filename: `index.html#script-${idx}` }), `Script block #${idx} must have valid JS syntax`);
  }
});

// The refund ledger total includes all actual payouts, even when deductions are off.
{
  const start = htmlText.indexOf('    function summarizeRefunds(');
  assert.ok(start >= 0);
  const summarize = vm.runInNewContext('(' + htmlText.slice(start, htmlText.indexOf('\n    }', start) + 6) + ')');
  assert.equal(summarize([]).totalVnd, 0);
  const records = [
    { refundAmount: 5000, enabled: true },
    { refundAmount: 200000, enabled: false },
    { refundAmount: 1000000 },
  ];
  assert.deepEqual({ ...summarize(records) }, { totalVnd: 1205000, enabledVnd: 1005000, enabledCount: 2 });
  records[1].enabled = true;
  assert.equal(summarize(records).totalVnd, 1205000);
  assert.equal(summarize(records).enabledVnd, 1205000);
}

// Customer PNGs use only the current form's public fields, including unsaved edits.
{
  const fields = {
    cCustomerName: 'Khách thử', cProduct: 'Gói A', cBuyDate: '2026-12-05',
    cCustomEnd: '2027-01-04', cSalePrice: '620', cCostPrice: '222', cNote: 'PRIVATE',
    refSalePriceInput: '150', refActualAmountInput: '5000', refRemainPctLabel: '3.3% (1/30 ngày)',
  };
  const ctx = vm.createContext({
    document: { getElementById(id) { return { value: fields[id], textContent: fields[id] }; } },
    refAmountMode: 'auto',
  });
  for (const name of [
    'parseToVndAmount', 'parseDateToISO', 'calculateDaysDiff', 'formatDateShortVN',
    'computeRefundResult', 'parseRefundVndInput', 'getActualRefundAmount', 'normalizeRefundRecord',
    'isImageAmountValid', 'orderImageData', 'refundImageData',
  ]) {
    const start = htmlText.indexOf('    function ' + name + '(');
    assert.ok(start >= 0, name);
    vm.runInContext(htmlText.slice(start, htmlText.indexOf('\n    }', start) + 6), ctx);
  }
  const order = ctx.orderImageData('c');
  assert.equal(order.total, '620.000 đ');
  assert.equal(order.rows.find(([key]) => key === 'Thời hạn')[1], '30 ngày');
  assert.doesNotMatch(JSON.stringify(order), /PRIVATE|222/);
  fields.cSalePrice = 'abc';
  assert.throws(() => ctx.orderImageData('c'), /giá bán/);
  ctx.lastRefundCalc = {
    ...ctx.computeRefundResult({ priceVnd: 150000, totalDays: 30, rawUsedDays: 29 }),
    priceVnd: 150000, subject: 'Gói A', note: 'PRIVATE',
  };
  const refund = ctx.refundImageData();
  assert.equal(refund.total, '5.000 đ');
  assert.doesNotMatch(JSON.stringify(refund), /PRIVATE/);
  assert.equal(ctx.normalizeRefundRecord({ refundAmount: 5000, refundDate: '2026-12-05' }).refundAmount, 5000);
  ctx.refAmountMode = 'manual';
  fields.refActualAmountInput = '4';
  assert.equal(ctx.refundImageData().total, '4.000 đ');
  ctx.lastRefundCalc = null;
  assert.throws(() => ctx.refundImageData(), /giá mua/);
}

// 20b. "+ Nhập nguyên liệu" (#btnTopNewMaterial) is visible by default in .title-actions (not display:none) and unique
const topMatMatch = htmlText.match(/<button\b[^>]*id="btnTopNewMaterial"[^>]*>/i);
assert.ok(topMatMatch, '#btnTopNewMaterial must exist');
assert.ok(!/display\s*:\s*none/i.test(topMatMatch[0]), '#btnTopNewMaterial must NOT be hidden with display:none in HTML');
assert.ok(/btn-material/.test(topMatMatch[0]), '#btnTopNewMaterial must carry emerald semantic class btn-material');
assert.equal((htmlText.match(/id="btnTopNewMaterial"/g) || []).length, 1, 'Only one #btnTopNewMaterial allowed');
assert.ok(
  htmlText.includes("document.getElementById('btnTopNewMaterial')?.addEventListener('click', () => openMaterialModal(null))"),
  '#btnTopNewMaterial must open openMaterialModal(null)'
);
assert.ok(
  htmlText.includes('const showTopNewMaterial = !isAccountsView && !isRefundsView;'),
  'switchWorkspaceView must keep #btnTopNewMaterial visible on overview, orders, reminders, missed, unsynced, stats, and materials views'
);

// 20c. Title actions organized into Create + Utility groups with divider
assert.ok(htmlText.includes('id="titleActionsCreateGroup"'), 'Create action group must exist');
assert.ok(htmlText.includes('id="titleActionDivider"'), 'Title action divider must exist');
assert.ok(htmlText.includes('id="titleActionsUtilityGroup"'), 'Utility action group must exist');

// 20d. Sidebar split into 4 semantic groups & all 9 workspace views present in both sidebar and workspaceTabBar
for (const label of [
  'Bán hàng &amp; Nhắc hẹn',
  'Vốn, Nguyên liệu &amp; Kho',
  'Tạo mới nhanh',
  'Đồng bộ &amp; Hệ thống',
]) {
  assert.ok(htmlText.includes(label), `Sidebar group "${label}" must exist`);
}
for (const view of ['overview', 'orders', 'reminders', 'missed', 'unsynced', 'stats', 'materials', 'refunds', 'accounts']) {
  const occurrences = (htmlText.match(new RegExp(`data-workspace-view="${view}"`, 'g')) || []).length;
  assert.equal(occurrences, 2, `data-workspace-view="${view}" must exist in both sidebar and workspaceTabBar`);
}
assert.equal((htmlText.match(/class="ws-tab-group"/g) || []).length, 4, 'workspaceTabBar must group tabs into 4 .ws-tab-group containers');
assert.equal((htmlText.match(/class="ws-tab-sep"/g) || []).length, 0, 'workspaceTabBar must not leave dangling .ws-tab-sep dividers');
assert.ok(htmlText.includes('min-width: 780px;'), 'table.mat-table must fit desktop viewport with min-width: 780px');
assert.ok(htmlText.includes("matTableEl.classList.toggle('is-empty', !filtered.length)"), 'renderMaterialsTable must toggle is-empty class for mobile empty-state centering');
assert.ok(htmlText.includes("refTableEl.classList.toggle('is-empty', !filtered.length)"), 'renderRefundsTable must toggle is-empty class for mobile empty-state centering');

// 20e. Semantic CSS tokens defined for BOTH Light (:root) and Dark (:root[data-theme="dark"]) themes
const darkBlockMatch = htmlText.match(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\}/);
assert.ok(darkBlockMatch, 'Dark theme :root[data-theme="dark"] block must exist');
for (const token of ['--sem-sales:', '--sem-material:', '--sem-refund:', '--sem-reminder:', '--sem-account:', '--sem-stats:', '--sem-utility:']) {
  assert.ok(htmlText.includes(token), `Light theme token ${token} must exist`);
  assert.ok(darkBlockMatch[1].includes(token), `Dark theme token ${token} must exist`);
}
assert.ok(
  htmlText.includes(':root[data-theme="dark"][data-contrast="high"] .btn.primary.btn-sales'),
  'Dark + High Contrast must explicitly style .btn.primary.btn-sales with non-white background'
);
assert.ok(
  htmlText.includes('function updateFindingLineForView('),
  'Shared updateFindingLineForView helper must keep #findingLine fresh on every view switch'
);

// 21. Two-way Order <-> Account Family linking & auto-pointing
assert.equal(extractEmailFromMemberLine('Minh Lý (mau.tk007@example.com)'), 'mau.tk007@example.com');
assert.equal(extractEmailFromMemberLine('Chủ nhóm: mau.tk026@example.com'), 'mau.tk026@example.com');
assert.equal(accountServiceMatchesProduct('Google / Gmail', 'gemini'), true);
assert.equal(accountServiceMatchesProduct('Office', 'gemini'), false);

const famAccountsSeed = [
  {
    id: 'acc_fam1',
    service: 'Google / Gmail',
    tier: 'Google AI Pro (Family)',
    username: 'fam1@gmail.com',
    familyMembers: 'Minh Lý (minhly@gmail.com)\nLan Anh (lananh@gmail.com)',
  },
  {
    id: 'acc_fam2',
    service: 'Google / Gmail',
    tier: 'Google AI Pro',
    username: 'fam2@gmail.com',
    familyMembers: '',
  },
  {
    id: 'acc_member',
    service: 'Google / Gmail',
    tier: 'Tài khoản Gmail',
    username: 'memberlink@gmail.com',
    familyMembers: 'Chủ nhóm: fam1@gmail.com',
  },
];
const foundByMember = findFamilyAccountsForCustomerEmail(famAccountsSeed, 'MINHLY@GMAIL.COM', 'gemini');
assert.equal(foundByMember.length, 1);
assert.equal(foundByMember[0].username, 'fam1@gmail.com');
const foundViaManagerLine = findFamilyAccountsForCustomerEmail(famAccountsSeed, 'memberlink@gmail.com', 'gemini');
assert.equal(foundViaManagerLine.length, 1);
assert.equal(foundViaManagerLine[0].username, 'fam1@gmail.com');

// Order -> Account: create adds member & upgrades tier to (Family)
const recCreate = reconcileOrderToAccounts(famAccountsSeed, {
  prevOrder: null,
  nextOrder: {
    rowNumber: 200,
    customerName: 'Hùng Mới',
    product: 'gemini',
    customerEmail: 'hungmoi@gmail.com',
    famEmail: 'fam2@gmail.com',
  },
  allOrders: [],
  todayISO: '2026-12-13',
});
assert.equal(recCreate.changed, true);
assert.equal(recCreate.addedToFam, 'fam2@gmail.com');
const fam2After = recCreate.accounts.find((a) => a.username === 'fam2@gmail.com');
assert.equal(fam2After.tier, 'Google AI Pro (Family)');
assert.ok(fam2After.familyMembers.includes('Hùng Mới (hungmoi@gmail.com)'));

// Order -> Account: moving order from fam1 -> fam2 removes from fam1 & adds to fam2
const recMove = reconcileOrderToAccounts(recCreate.accounts, {
  prevOrder: { rowNumber: 201, customerName: 'Minh Lý', product: 'gemini', customerEmail: 'minhly@gmail.com', famEmail: 'fam1@gmail.com' },
  nextOrder: { rowNumber: 201, customerName: 'Minh Lý', product: 'gemini', customerEmail: 'minhly@gmail.com', famEmail: 'fam2@gmail.com' },
  allOrders: [{ rowNumber: 201, customerName: 'Minh Lý', product: 'gemini', customerEmail: 'minhly@gmail.com', famEmail: 'fam2@gmail.com' }],
  todayISO: '2026-12-13',
});
assert.equal(recMove.changed, true);
assert.equal(recMove.removedFromFam, 'fam1@gmail.com');
assert.equal(recMove.addedToFam, 'fam2@gmail.com');
assert.ok(!recMove.accounts.find((a) => a.username === 'fam1@gmail.com').familyMembers.includes('minhly@gmail.com'));
assert.ok(recMove.accounts.find((a) => a.username === 'fam2@gmail.com').familyMembers.includes('Minh Lý (minhly@gmail.com)'));

// Account -> Order: moving lananh@gmail.com from fam1 into fam2 updates order famEmail & cleans fam1; removing hungmoi clears order famEmail
const sampleOrdersForSync = [
  { rowNumber: 10, customerName: 'Lan Anh', product: 'gemini', customerEmail: 'lananh@gmail.com', famEmail: 'fam1@gmail.com' },
  { rowNumber: 11, customerName: 'Hùng Mới', product: 'gemini', customerEmail: 'hungmoi@gmail.com', famEmail: 'fam2@gmail.com' },
];
const prevFam2 = recMove.accounts.find((a) => a.username === 'fam2@gmail.com');
const nextFam2 = { ...prevFam2, familyMembers: 'Minh Lý (minhly@gmail.com)\nLan Anh (lananh@gmail.com)' };
const recBack = reconcileAccountFamilyToOrders(sampleOrdersForSync, recMove.accounts, {
  prevAccount: prevFam2,
  nextAccount: nextFam2,
});
assert.deepEqual(recBack.updatedOrderRows, [10]);
assert.deepEqual(recBack.clearedOrderRows, [11]);
assert.deepEqual(recBack.movedFromAccounts, ['fam1@gmail.com']);
assert.equal(recBack.orders.find((o) => o.rowNumber === 10).famEmail, 'fam2@gmail.com');
assert.equal(recBack.orders.find((o) => o.rowNumber === 11).famEmail, '');
assert.ok(!recBack.accounts.find((a) => a.username === 'fam1@gmail.com').familyMembers.includes('lananh@gmail.com'));

// Cross-service fallback: Gmail owner hosting a Canva/Netflix group still syncs matching customer order
const crossOrders = [
  { rowNumber: 12, customerName: 'Khách Canva', product: 'canva', customerEmail: 'canvauser@gmail.com', famEmail: '' },
];
const crossAccs = [
  { id: 'acc_gmail_host', service: 'Google / Gmail', username: 'hostcanva@gmail.com', familyMembers: '' },
];
const crossRes = reconcileAccountFamilyToOrders(crossOrders, crossAccs, {
  prevAccount: crossAccs[0],
  nextAccount: { ...crossAccs[0], familyMembers: 'Khách Canva (canvauser@gmail.com)' },
});
assert.deepEqual(crossRes.updatedOrderRows, [12]);
assert.equal(crossRes.orders[0].famEmail, 'hostcanva@gmail.com');

// DOM hooks for 2-way linking exist in index.html
for (const id of ['cFamEmailComboWrap', 'eFamEmailComboWrap', 'cFamLinkPreviewWrap', 'eFamLinkPreviewWrap', 'btnCOpenFamAcc', 'btnEOpenFamAcc', 'accOrderCustomerEmailsList']) {
  assert.ok(htmlText.includes(`id="${id}"`), `Missing 2-way family link DOM ID #${id}`);
}
assert.ok(htmlText.includes("const REMOVED_FAM_LINKS_KEY = 'qlbh_removed_fam_links'"), 'Removed family links tombstones must exist to prevent seed resurrection');
assert.ok(
  htmlText.includes('color: var(--sem-account-text, var(--text));') &&
    htmlText.includes('color: var(--sem-sales-text, var(--accent));') &&
    htmlText.includes('color: var(--sem-material-text, var(--pill-positive-ink));'),
  '2-way link pills/buttons must use high-contrast --sem-*-text tokens (not white --sem-*-ink) on light tinted backgrounds'
);

// 22. Compact 1-line pipe copy format TK|MK|2FA
assert.equal(
  buildAccountCopyPipe3Text({
    username: 'shop1@gmail.com',
    password: 'pass-demo-123',
    twoFa: 'jbsw y3dp ehpk 3pxp',
    profile: 'Profile 99',
    note: 'Private note',
  }),
  'shop1@gmail.com|pass-demo-123|JBSWY3DPEHPK3PXP'
);
assert.equal(
  buildAccountCopyPipe3Text({ account: 'mat1@gmail.com', password: 'pw', twoFa: 'GEZD GNBV GY3T QOJQ' }),
  'mat1@gmail.com|pw|GEZDGNBVGY3TQOJQ'
);
assert.equal(buildAccountCopyPipe3Text({ username: 'u@gmail.com', password: 'p|w', twoFa: 'JBSWY3DPEHPK3PXP' }), 'u@gmail.com|p|w|JBSWY3DPEHPK3PXP');
assert.equal(buildAccountCopyPipe3Text({ username: 'u@gmail.com', password: '', twoFa: 'JBSWY3DPEHPK3PXP' }), 'u@gmail.com||JBSWY3DPEHPK3PXP');
assert.equal(buildAccountCopyPipe3Text({ username: 'u@gmail.com', password: 'pw', twoFa: '' }), 'u@gmail.com|pw');
assert.equal(buildAccountCopyPipe3Text({ username: 'u@gmail.com' }), 'u@gmail.com');
assert.equal(buildAccountCopyPipe3Text({ profile: 'P1', note: 'Only note' }), '');
assert.ok(htmlText.includes('id="btnAccCopyPipe3InModal"'), 'Account modal must expose Copy TK|MK|2FA button');
assert.ok(htmlText.includes('id="btnMatCopyPipe3InModal"'), 'Material modal must expose Copy TK|MK|2FA button');
assert.ok(htmlText.includes('id="btnMatCopyQuick4InModal"'), 'Material modal must expose Copy TK|MK|2FA + Link button');
assert.ok(htmlText.includes("copyAccountById('${safeId}','pipe3')"), 'Account row actions must expose TK|MK|2FA button');
assert.ok(htmlText.includes('data-mat-action="copy-pipe3"'), 'Material row actions must expose TK|MK|2FA button');

// 23. Fixed 30-day month rule (1 tháng = 30 ngày rồi trừ dần)
assert.equal(DAYS_PER_MONTH, 30);
assert.equal(addMonthsEstimateISO('2026-10-01', 1), '2026-10-31');
assert.equal(addMonthsEstimateISO('2026-12-15', 1), '2027-01-14');
assert.equal(addMonthsEstimateISO('2026-02-01', 1), '2026-03-03');
assert.equal(addMonthsEstimateISO('2026-08-24', 3), '2026-11-22');
assert.equal(addMonthsEstimateISO('2026-12-15', 12), '2027-12-10');
assert.equal(diffDaysISO(addMonthsEstimateISO('2026-12-15', 1), '2026-12-15'), 30);
assert.equal(diffDaysISO(addMonthsEstimateISO('2026-12-15', 1), '2026-12-16'), 29);
assert.equal(diffDaysISO(addMonthsEstimateISO('2026-12-15', 1), '2027-01-14'), 0);
assert.equal(diffDaysISO(addMonthsEstimateISO('2026-12-15', 1), '2027-01-15'), -1);

// Legacy EDATE calendar end dates normalize to 30-day months, while manual custom end dates are preserved
assert.equal(resolveOrderEndISO('2026-10-01', '1', '2026-11-01'), '2026-10-31');
assert.equal(resolveOrderEndISO('2026-10-01', '1', '2026-11-05'), '2026-11-05');
assert.equal(resolveOrderEndISO('2026-10-01', '15 ngày', '2026-10-16'), '2026-10-16');

// Zero legacy EDATE formulas left in lib.js or GoogleAppsScript.js; DAYS_PER_MONTH = 30 present in index.html
const libText = fs.readFileSync(path.join(__dirname, 'lib.js'), 'utf8');
const gasText = fs.readFileSync(path.join(__dirname, 'GoogleAppsScript.js'), 'utf8');
assert.ok(!libText.includes('EDATE('), 'lib.js must not use EDATE() anymore');
assert.ok(!gasText.includes('EDATE('), 'GoogleAppsScript.js must not use EDATE() anymore');
assert.ok(htmlText.includes('const DAYS_PER_MONTH = 30;'), 'index.html must define DAYS_PER_MONTH = 30');

// 24. Server family cache freshness, false-positive manager fix, external manager emission & Cockpit discovery
const os = require('node:os');
const zlib = require('node:zlib');
const {
  scanProfileFamilyCache,
  scanLocalCockpitAccounts,
  assembleScannedProfiles,
  buildBrowserRecordsForRetrieve,
} = require('./server');

// 24a. False-positive manager (visited /family/create then joined another manager) + external manager emit & enrich
const assembledFamily = assembleScannedProfiles(
  [
    {
      browser: 'Chrome',
      dir: 'Profile 219',
      primaryEmail: 'mau.tk027@example.com',
      gaiaName: 'Mẫu Năm Test',
      profileLabel: 'Profile 219 · Mẫu Năm Test',
      secondaryAccounts: [],
      savedLogins: [],
      passkey: '',
      phone: '',
      recoveryEmail: '',
      historyHints: {
        isFamilyManager: true,
        removedGaiaIds: new Set(),
        memberGaiaIds: [],
        hasGemini: false,
        tierHint: '',
      },
      cacheEntries: [
        { email: 'mau.tk015@example.com', name: 'Mẫu Bốn', role: 'MANAGER' },
        { email: 'mau.tk027@example.com', name: 'Mẫu Năm Test', role: 'MEMBER' },
        { email: 'mau.tk013@example.com', name: 'Mẫu Sáu Test', role: 'MEMBER' },
      ],
    },
    {
      browser: 'Edge',
      dir: 'Default',
      primaryEmail: 'mau.tk027@example.com',
      gaiaName: 'Mẫu Năm Test',
      profileLabel: 'Edge Default · Profile 1',
      secondaryAccounts: [],
      savedLogins: [],
      passkey: '',
      phone: '',
      recoveryEmail: '',
      historyHints: {
        isFamilyManager: true,
        removedGaiaIds: new Set(),
        memberGaiaIds: [],
        hasGemini: false,
        tierHint: '',
      },
      cacheEntries: [],
    },
    {
      browser: 'Chrome',
      dir: 'Profile 232',
      primaryEmail: 'mau.tk005@example.com',
      gaiaName: 'Mẫu Bảy Test',
      profileLabel: 'Profile 232 · Mẫu Bảy Test',
      secondaryAccounts: [],
      savedLogins: [],
      passkey: '',
      phone: '',
      recoveryEmail: '',
      historyHints: {
        isFamilyManager: true,
        removedGaiaIds: new Set(),
        memberGaiaIds: [],
        hasGemini: false,
        tierHint: '',
      },
      cacheEntries: [
        { email: 'mau.tk014@example.com', name: '', role: 'MANAGER' },
        { email: 'mau.tk005@example.com', name: 'Mẫu Bảy Test', role: 'MEMBER' },
      ],
    },
    {
      browser: 'Chrome',
      dir: 'Profile 50',
      primaryEmail: 'existingmgr@gmail.com',
      gaiaName: 'Existing Mgr',
      profileLabel: 'Profile 50 · Existing Mgr',
      secondaryAccounts: [],
      savedLogins: [],
      passkey: '',
      phone: '',
      recoveryEmail: '',
      historyHints: {
        isFamilyManager: false,
        removedGaiaIds: new Set(),
        memberGaiaIds: [],
        hasGemini: true,
        tierHint: '',
      },
      cacheEntries: [],
    },
    {
      browser: 'Chrome',
      dir: 'Profile 51',
      primaryEmail: 'memberofexisting@gmail.com',
      gaiaName: 'Member One',
      profileLabel: 'Profile 51 · Member One',
      secondaryAccounts: [],
      savedLogins: [],
      passkey: '',
      phone: '',
      recoveryEmail: '',
      historyHints: {
        isFamilyManager: true,
        removedGaiaIds: new Set(),
        memberGaiaIds: [],
        hasGemini: false,
        tierHint: '',
      },
      cacheEntries: [
        { email: 'existingmgr@gmail.com', name: 'Existing Mgr', role: 'MANAGER' },
        { email: 'memberofexisting@gmail.com', name: 'Member One', role: 'MEMBER' },
        { email: 'fellow2@gmail.com', name: 'Fellow Two', role: 'MEMBER' },
      ],
    },
  ],
  new Map(),
  []
);

const pMemberAAll = assembledFamily.filter((p) => p.email === 'mau.tk027@example.com');
const pMemberA = pMemberAAll.find((p) => p.browser === 'Chrome');
assert.equal(pMemberA.isFamilyManager, false, 'Member with external MANAGER in cache must NOT be misclassified as manager');
assert.ok(pMemberA.familyMembers.startsWith('Chủ nhóm: mau.tk015@example.com (Mẫu Bốn)'));
assert.ok(!pMemberA.familyMembers.includes('(Quản lý)'), 'External manager must not use legacy (Quản lý) format');
assert.ok(pMemberA.familyMembers.includes('Mẫu Sáu Test (mau.tk013@example.com)'));
const pMemberAEdge = pMemberAAll.find((p) => p.browser === 'Edge');
assert.equal(pMemberAEdge.isFamilyManager, false, 'Secondary browser profile without cache must also clear false-positive manager flag');
assert.equal(pMemberAEdge.familyMembers, 'Chủ nhóm: mau.tk015@example.com (Mẫu Bốn)');

const pManagerA = assembledFamily.find((p) => p.email === 'mau.tk015@example.com');
assert.ok(pManagerA, 'External Family Manager without own profile must be emitted');
assert.equal(pManagerA.service, 'Google / Gmail');
assert.equal(pManagerA.tier, 'Google AI Pro (Family)');
assert.equal(pManagerA.isFamilyManager, true);
assert.equal(pManagerA.note, 'Chủ nhóm Family (Mẫu Bốn · từ cache trình duyệt)');
assert.ok(pManagerA.familyMembers.includes('Mẫu Năm Test (mau.tk027@example.com)'));
assert.ok(pManagerA.familyMembers.includes('Mẫu Sáu Test (mau.tk013@example.com)'));
assert.ok(!pManagerA.familyMembers.includes('mau.tk015@example.com'));

const pMemberB = assembledFamily.find((p) => p.email === 'mau.tk005@example.com');
assert.equal(pMemberB.isFamilyManager, false);
assert.equal(pMemberB.familyMembers, 'Chủ nhóm: mau.tk014@example.com');

const pExistingMgrAll = assembledFamily.filter((p) => p.email === 'existingmgr@gmail.com');
assert.equal(pExistingMgrAll.length, 1, 'Existing manager profile must be enriched in place without duplicating');
assert.equal(pExistingMgrAll[0].isFamilyManager, true);
assert.equal(pExistingMgrAll[0].tier, 'Google AI Pro (Family)');
assert.ok(pExistingMgrAll[0].familyMembers.includes('Member One (memberofexisting@gmail.com)'));
assert.ok(pExistingMgrAll[0].familyMembers.includes('Fellow Two (fellow2@gmail.com)'));
assert.ok(!pExistingMgrAll[0].familyMembers.includes('existingmgr@gmail.com'));

// 24b. Freshest complete cache snapshot takes precedence over stale removed members
const buildFamilyGzipBlock = (entries) => {
  const chunks = [Buffer.from('https://lh3.googleusercontent.com/avatar ')];
  for (const e of entries) {
    const emailBuf = Buffer.from(e.email, 'utf8');
    const lastBuf = Buffer.from(e.lastName || 'User', 'utf8');
    const firstBuf = Buffer.from(e.firstName || 'Test', 'utf8');
    const roleBuf = Buffer.from(
      e.role === 'MANAGER' ? ' Family manager ' : e.role === 'INVITED' ? ' Pending invitation ' : ' Member ',
      'utf8'
    );
    chunks.push(
      Buffer.from([0x22, emailBuf.length]),
      emailBuf,
      Buffer.from([0x2a, lastBuf.length]),
      lastBuf,
      Buffer.from([0x32, firstBuf.length]),
      firstBuf,
      roleBuf
    );
  }
  return zlib.gzipSync(Buffer.concat(chunks));
};

const tmpCacheProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'qlbh-cache-test-'));
const tmpFallbackProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'qlbh-cache-fb-'));
try {
  const cacheDataDir = path.join(tmpCacheProfile, 'Cache', 'Cache_Data');
  fs.mkdirSync(cacheDataDir, { recursive: true });
  const stalePath = path.join(cacheDataDir, 'f_000001');
  const freshPath = path.join(cacheDataDir, 'f_000002');
  const partialNewestPath = path.join(cacheDataDir, 'f_000003');

  fs.writeFileSync(
    stalePath,
    buildFamilyGzipBlock([
      { email: 'mgr@gmail.com', firstName: 'Boss', lastName: 'One', role: 'MANAGER' },
      { email: 'kept1@gmail.com', firstName: 'Kept', lastName: 'One', role: 'MEMBER' },
      { email: 'removed_old@gmail.com', firstName: 'Removed', lastName: 'Old', role: 'MEMBER' },
    ])
  );
  fs.writeFileSync(
    freshPath,
    buildFamilyGzipBlock([
      { email: 'mgr@gmail.com', firstName: 'Boss', lastName: 'One', role: 'MANAGER' },
      { email: 'kept1@gmail.com', firstName: 'Kept', lastName: 'One', role: 'MEMBER' },
      { email: 'kept2@gmail.com', firstName: 'Kept', lastName: 'Two', role: 'MEMBER' },
    ])
  );
  fs.writeFileSync(
    partialNewestPath,
    buildFamilyGzipBlock([
      { email: 'mgr@gmail.com', firstName: 'Boss', lastName: 'One', role: 'MEMBER' },
    ])
  );
  const baseSec = Math.floor(Date.now() / 1000) - 60;
  fs.utimesSync(stalePath, baseSec - 20, baseSec - 20);
  fs.utimesSync(freshPath, baseSec - 10, baseSec - 10);
  fs.utimesSync(partialNewestPath, baseSec, baseSec);

  const scannedFresh = scanProfileFamilyCache(tmpCacheProfile);
  const freshEmails = scannedFresh.map((e) => e.email).sort();
  assert.deepEqual(freshEmails, ['kept1@gmail.com', 'kept2@gmail.com', 'mgr@gmail.com']);
  assert.equal(scannedFresh.find((e) => e.email === 'mgr@gmail.com').role, 'MANAGER');

  // Fallback when no block has a MANAGER entry merges across files
  const fbDir = path.join(tmpFallbackProfile, 'Cache', 'Cache_Data');
  fs.mkdirSync(fbDir, { recursive: true });
  fs.writeFileSync(
    path.join(fbDir, 'f_000010'),
    buildFamilyGzipBlock([{ email: 'part1@gmail.com', firstName: 'Part', lastName: 'One', role: 'MEMBER' }])
  );
  fs.writeFileSync(
    path.join(fbDir, 'f_000011'),
    buildFamilyGzipBlock([{ email: 'part2@gmail.com', firstName: 'Part', lastName: 'Two', role: 'MEMBER' }])
  );
  const scannedFb = scanProfileFamilyCache(tmpFallbackProfile);
  assert.deepEqual(scannedFb.map((e) => e.email).sort(), ['part1@gmail.com', 'part2@gmail.com']);
} finally {
  fs.rmSync(tmpCacheProfile, { recursive: true, force: true });
  fs.rmSync(tmpFallbackProfile, { recursive: true, force: true });
}

// 24c. Cockpit read-only discovery & merge preserves existing profile/tier/password/2FA without exposing tokens
const tmpCockpitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlbh-cockpit-test-'));
try {
  const { DatabaseSync } = require('node:sqlite');
  const dbPath = path.join(tmpCockpitDir, 'antigravity_accounts.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE summaries (
      source INTEGER NOT NULL,
      position INTEGER NOT NULL,
      account_id TEXT NOT NULL,
      email TEXT NOT NULL,
      name TEXT,
      created_at INTEGER NOT NULL,
      last_used INTEGER NOT NULL,
      payload TEXT,
      PRIMARY KEY(source, position)
    );
  `);
  const ins = db.prepare(
    'INSERT INTO summaries (source, position, account_id, email, name, created_at, last_used, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  ins.run(0, 0, 'a1', 'mau.tk035@example.com', 'Mẫu Chín', 1, 1, '{"refresh_token":"MUST_NOT_EXPOSE_1"}');
  ins.run(0, 1, 'a2', 'mau.tk008@example.com', 'Mẫu Mười', 1, 1, '{"access_token":"MUST_NOT_EXPOSE_2"}');
  ins.run(0, 2, 'a3', 'existingchrome@gmail.com', 'Chrome Owner', 1, 1, '{"oauth":"MUST_NOT_EXPOSE_3"}');
  db.close();

  fs.writeFileSync(
    path.join(tmpCockpitDir, 'accounts.json'),
    JSON.stringify({
      version: 1,
      accounts: [
        { id: 'j1', email: 'jsononly@gmail.com', name: 'Json Only', refresh_token: 'MUST_NOT_EXPOSE_4' },
        { id: 'j2', email: 'mau.tk035@example.com', name: '' },
      ],
    }),
    'utf8'
  );

  const cockpitList = scanLocalCockpitAccounts(tmpCockpitDir);
  assert.equal(cockpitList.length, 4);
  for (const item of cockpitList) {
    assert.deepEqual(Object.keys(item).sort(), ['email', 'name'], 'Cockpit reader must ONLY expose email and name');
  }
  assert.equal(cockpitList.find((c) => c.email === 'mau.tk035@example.com').name, 'Mẫu Chín');
  assert.equal(cockpitList.find((c) => c.email === 'jsononly@gmail.com').name, 'Json Only');

  const assembledWithCockpit = assembleScannedProfiles(
    [
      {
        browser: 'Chrome',
        dir: 'Profile 9',
        primaryEmail: 'existingchrome@gmail.com',
        gaiaName: 'Chrome Owner',
        profileLabel: 'Profile 9 · Chrome Owner',
        secondaryAccounts: [],
        savedLogins: [],
        passkey: 'Đã bật Passkey (Chrome Enclave)',
        phone: '',
        recoveryEmail: '',
        historyHints: {
          isFamilyManager: false,
          removedGaiaIds: new Set(),
          memberGaiaIds: [],
          hasGemini: true,
          tierHint: 'Google AI Ultra',
        },
        cacheEntries: [],
      },
    ],
    new Map(),
    cockpitList
  );

  const chromeEntries = assembledWithCockpit.filter((p) => p.email === 'existingchrome@gmail.com');
  assert.equal(chromeEntries.length, 1);
  assert.equal(chromeEntries[0].profileLabel, 'Profile 9 · Chrome Owner');
  assert.equal(chromeEntries[0].tier, 'Google AI Ultra');
  assert.ok(assembledWithCockpit.some((p) => p.email === 'mau.tk035@example.com' && p.browser === 'Cockpit'));
  assert.ok(assembledWithCockpit.some((p) => p.email === 'mau.tk008@example.com' && p.browser === 'Cockpit'));

  const vaultBefore = [
    {
      id: 'v-existing',
      profile: 'Profile 9 · Chrome Owner',
      service: 'Google / Gmail',
      tier: 'Google AI Ultra (Family)',
      username: 'existingchrome@gmail.com',
      password: 'vault-secret-pass-1',
      twoFa: 'JBSWY3DPEHPK3PXP',
      note: 'Vault note',
    },
    {
      id: 'v-ndo',
      profile: 'Custom Profile',
      service: 'Google / Gmail',
      tier: 'Google AI Pro',
      username: 'mau.tk035@example.com',
      password: 'vault-secret-pass-2',
      twoFa: 'GEZDGNBVGY3TQOJQ',
      note: 'Existing ndo note',
    },
  ];
  const mergedVault = mergeDiscoveredAccounts(
    vaultBefore,
    [],
    buildBrowserRecordsForRetrieve(assembledWithCockpit),
    new Set()
  );
  const mChrome = mergedVault.find((a) => a.username === 'existingchrome@gmail.com');
  assert.equal(mChrome.profile, 'Profile 9 · Chrome Owner');
  assert.equal(mChrome.tier, 'Google AI Ultra (Family)');
  assert.equal(mChrome.password, 'vault-secret-pass-1');
  assert.equal(mChrome.twoFa, 'JBSWY3DPEHPK3PXP');

  const mCockpitA = mergedVault.find((a) => a.username === 'mau.tk035@example.com');
  assert.equal(mCockpitA.profile, 'Custom Profile');
  assert.equal(mCockpitA.tier, 'Google AI Pro');
  assert.equal(mCockpitA.password, 'vault-secret-pass-2');
  assert.equal(mCockpitA.twoFa, 'GEZDGNBVGY3TQOJQ');

  const mCockpitB = mergedVault.find((a) => a.username === 'mau.tk008@example.com');
  assert.ok(mCockpitB, 'Cockpit-only account mau.tk008@example.com must be discovered');
  assert.equal(mCockpitB.service, 'Google / Gmail');
  assert.equal(mCockpitB.password, '');
  assert.equal(mCockpitB.twoFa, '');
} finally {
  fs.rmSync(tmpCockpitDir, { recursive: true, force: true });
}

// 25. Encrypted cloud config (PBKDF2 + AES-256-GCM) & 2-way cloud/local order merge
const {
  encryptCloudConfig,
  decryptCloudConfig,
  mergeCloudAndLocalOrders,
} = require('./lib');

const encSample = encryptCloudConfig(
  { gasUrl: 'https://script.google.com/macros/s/TEST_DEPLOYMENT_ID/exec' },
  '654321',
  { iterations: 10000 }
);
assert.equal(encSample.v, 1);
assert.ok(!JSON.stringify(encSample).includes('TEST_DEPLOYMENT_ID'), 'Ciphertext must not leak plaintext URL');
assert.ok(!JSON.stringify(encSample).includes('654321'), 'Ciphertext must not leak plaintext password');
const decOk = decryptCloudConfig(encSample, '654321');
assert.deepEqual(decOk, { gasUrl: 'https://script.google.com/macros/s/TEST_DEPLOYMENT_ID/exec' });
assert.equal(decryptCloudConfig(encSample, 'badao132'), null, 'Wrong/old password must fail AES-GCM auth');
assert.equal(decryptCloudConfig(encSample, '654320'), null, 'Off-by-one password must fail AES-GCM auth');

// 25b. mergeCloudAndLocalOrders replaces stale 142-order mobile cache with live cloud orders while preserving reminder links
const staleLocal = [
  {
    rowNumber: 8,
    stt: '1',
    customerName: 'Khách A',
    product: 'gemini',
    salePrice: '500',
    costPrice: '100',
    buyDate: '01-10-2026',
    buyDateISO: '2026-10-01',
    months: '12',
    endDate: '26-09-2027',
    endDateISO: '2027-09-26',
    syncedOnDay: { eventId: 'ev-8', htmlLink: 'https://cal.example/8' },
  },
];
const liveCloud = [
  {
    rowNumber: 8,
    stt: '1',
    customerName: 'Khách A',
    product: 'gemini',
    salePrice: '500',
    costPrice: '100',
    buyDate: '01-10-2026',
    buyDateISO: '2026-10-01',
    months: '12',
    endDate: '26-09-2027',
    endDateISO: '2027-09-26',
  },
  {
    rowNumber: 236,
    stt: '228',
    customerName: 'Khách Mới',
    product: 'office',
    salePrice: '250',
    costPrice: '50',
    buyDate: '22-12-2026',
    buyDateISO: '2026-12-22',
    months: '12',
    endDate: '17-12-2027',
    endDateISO: '2027-12-17',
  },
];
const syncedClean = mergeCloudAndLocalOrders(liveCloud, staleLocal, {
  hasPendingLocalChanges: false,
  todayISO: '2026-12-25',
});
assert.equal(syncedClean.orders.length, 2, 'Cloud orders replace stale cache');
assert.equal(syncedClean.nextEmptyRow, 237, 'nextEmptyRow reflects highest cloud rowNumber + 1');
assert.equal(syncedClean.orders[0].syncedOnDay.eventId, 'ev-8', 'Preserves existing local calendar reminder link');
assert.equal(syncedClean.orders[1].customerName, 'Khách Mới');

// 25c. Offline pending local order is preserved when hasPendingLocalChanges is true
const offlineLocal = [
  ...staleLocal,
  {
    rowNumber: 237,
    stt: '229',
    customerName: 'Khách Offline',
    product: 'chatgpt',
    salePrice: '300',
    costPrice: '100',
    buyDate: '25-12-2026',
    buyDateISO: '2026-12-25',
    months: '1',
    _localPending: true,
  },
];
const syncedOffline = mergeCloudAndLocalOrders(liveCloud, offlineLocal, {
  hasPendingLocalChanges: true,
  todayISO: '2026-12-25',
});
assert.equal(syncedOffline.orders.length, 3, 'Offline pending local order must not be discarded');
assert.ok(syncedOffline.orders.some((o) => o.customerName === 'Khách Offline'));

// 26. End-date #ERROR! sanitization & strict date validation (lib.js + browser index.html)
const errorCloudOrders = [
  {
    rowNumber: 8,
    stt: '1',
    customerName: 'Khách Tháng',
    product: 'gemini',
    salePrice: '500',
    costPrice: '100',
    buyDate: '22-12-2026',
    buyDateISO: '2026-12-22',
    months: '12',
    endDate: '#ERROR!',
    endDateISO: '#ERROR!',
    daysLeft: null,
  },
  {
    rowNumber: 9,
    stt: '2',
    customerName: 'Khách Ngày',
    product: 'canva',
    salePrice: '100',
    costPrice: '20',
    buyDate: '01-12-2026',
    buyDateISO: '2026-12-01',
    months: '15 ngày',
    endDate: '#ERROR!',
    endDateISO: '#ERROR!',
    daysLeft: null,
  },
  {
    rowNumber: 58,
    stt: '51',
    customerName: 'Khách Thiếu Ngày Mua',
    product: 'office',
    salePrice: '200',
    costPrice: '50',
    buyDate: '',
    buyDateISO: '',
    months: '1',
    endDate: '#ERROR!',
    endDateISO: '#ERROR!',
    daysLeft: null,
  },
];
const libSanitized = mergeCloudAndLocalOrders(errorCloudOrders, [], {
  hasPendingLocalChanges: false,
  todayISO: '2026-12-25',
});
assert.equal(libSanitized.orders[0].endDateISO, '2027-12-17');
assert.equal(libSanitized.orders[0].endDate, '17-12-2027');
assert.equal(libSanitized.orders[0].daysLeft, 357);
assert.equal(libSanitized.orders[1].endDateISO, '2026-12-16');
assert.equal(libSanitized.orders[1].endDate, '16-12-2026');
assert.equal(libSanitized.orders[1].daysLeft, -9);
assert.equal(libSanitized.orders[2].endDateISO, '');
assert.equal(libSanitized.orders[2].endDate, '');
assert.equal(libSanitized.orders[2].daysLeft, null);

// 26b. Browser inline helpers in index.html reject #ERROR! / invalid dates and never emit NaN pills
{
  const browserCtx = vm.createContext({ DAYS_PER_MONTH: 30, parseToVndAmount: () => 0 });
  const extractFn = (name) => {
    const start = htmlText.indexOf('    function ' + name + '(');
    assert.ok(start >= 0, `Missing function ${name} in index.html`);
    const end = htmlText.indexOf('\n    }', start);
    assert.ok(end > start, `Cannot locate closing brace for ${name}`);
    vm.runInContext(htmlText.slice(start, end + 6), browserCtx);
  };
  for (const name of [
    'splitLegacyContactFields',
    'legacyCalendarAddMonthsISO',
    'parseDateToISO',
    'resolveOrderEndISO',
    'calculateDaysDiff',
    'refreshOrderDaysLeft',
    'refreshOrderRenewals',
    'recalculateKPIs',
    'statusPillForOrder',
    'withSafeGasEndDate',
    'mergeCloudAndLocalOrdersBrowser',
  ]) {
    extractFn(name);
  }
  assert.equal(browserCtx.parseDateToISO('#ERROR!'), '');
  assert.equal(browserCtx.parseDateToISO('#VALUE!'), '');
  assert.equal(browserCtx.parseDateToISO('2026-02-30'), '');
  assert.equal(browserCtx.parseDateToISO('17-12-2026'), '2026-12-17');
  assert.equal(browserCtx.parseDateToISO('2026-12-17T00:00:00.000Z'), '2026-12-17');
  assert.equal(browserCtx.calculateDaysDiff('#ERROR!', '2026-12-25'), null);
  assert.equal(browserCtx.statusPillForOrder({ daysLeft: NaN }), '<span class="pill">-</span>');
  assert.equal(browserCtx.statusPillForOrder({ daysLeft: null }), '<span class="pill">-</span>');

  const browserMerged = browserCtx.mergeCloudAndLocalOrdersBrowser(errorCloudOrders, [], {
    hasPendingLocalChanges: false,
    todayISO: '2026-12-25',
  });
  assert.equal(browserMerged.orders[0].endDateISO, '2027-12-17');
  assert.equal(browserMerged.orders[0].endDate, '17-12-2027');
  assert.equal(browserMerged.orders[0].daysLeft, 357);
  assert.equal(browserMerged.orders[1].endDateISO, '2026-12-16');
  assert.equal(browserMerged.orders[1].endDate, '16-12-2026');
  assert.equal(browserMerged.orders[1].daysLeft, -9);
  assert.equal(browserMerged.orders[2].endDateISO, '');
  assert.equal(browserMerged.orders[2].endDate, '');
  assert.equal(browserMerged.orders[2].daysLeft, null);
  assert.equal(browserCtx.statusPillForOrder(browserMerged.orders[2]), '<span class="pill">-</span>');

  const gasSafe = browserCtx.withSafeGasEndDate(browserMerged.orders[0]);
  assert.equal(gasSafe.customEndDate, '2027-12-17');
}

console.log('ALL TESTS PASSED');

// Mục tài khoản người dùng đã tự sửa (có mt) không bị dữ liệu tự dò ghi đè; giá từ 10.000 là tiền đồng.
{
  const { mergeDiscoveredAccounts: mergeAcc, inferOrderPackageTier: inferTier } = require('./lib');
  const [kept] = mergeAcc([{ id: 'a1', username: 'x@example.com', service: 'Netflix', note: 'giữ', mt: '2026-01-01T00:00:00Z' }], [],
    [{ username: 'x@example.com', service: 'Gemini', note: 'tự dò' }], new Set());
  assert.equal(kept.service, 'Netflix');
  assert.equal(kept.note, 'giữ');
  assert.equal(inferTier({ product: 'gemini', salePrice: '50000' }), 'Google AI Pro');
}
for (const f of ['manifest.webmanifest', 'sw.js', 'icon.svg', 'icon-192.png', 'icon-512.png']) {
  assert.ok(fs.readFileSync(path.join(__dirname, f)).equals(fs.readFileSync(path.join(__dirname, 'public', f))), `public/${f} phải giống bản gốc`);
}
