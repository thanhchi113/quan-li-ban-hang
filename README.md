# Quản Lý Bán Hàng & Nhắc Hẹn (Google Sheets & Google Calendar)

Hệ thống quản lý bán hàng online, theo dõi gia hạn dịch vụ, đồng bộ 2 chiều với Google Sheets và đặt lịch nhắc hẹn tự động trên Google Calendar.

## 🌐 Truy cập Web Trực Tiếp (GitHub Pages)

- **Địa chỉ Web:** [https://thanhchi113.github.io/quan-li-ban-hang/](https://thanhchi113.github.io/quan-li-ban-hang/)
- **Bảo mật truy cập:** Khi mở link, hệ thống yêu cầu mật khẩu quản trị cá nhân.
- Đổi mật khẩu và nối Google Sheet trong mục **Đồng bộ, Sao lưu & Mật khẩu**. Quên mật khẩu: chạy hàm `xoaMatKhau` trong Apps Script rồi bấm **Quên mật khẩu?** ở màn hình đăng nhập.
- **Dùng như ứng dụng:** trên điện thoại chọn **Thêm vào màn hình chính**. Mất mạng vẫn mở xem và ghi đơn được, có mạng Web tự gửi lên Sheet.

---

## 🌟 Tính năng nổi bật

1. **Giao diện chuẩn hiện đại (Taste Skill frontend):**
   - Hoạt động 100% trên cả máy tính, máy tính bảng và điện thoại (không tràn ngang, responsive).
   - Đầy đủ chế độ **Sáng / Tối (Dark / Light Mode)** và tùy biến bộ màu thương hiệu Thanh Chí Edu.
   - Nút bật nhanh lên đầu trang (Back to top) và cố định tiêu đề bảng (Sticky Header).
   - Nút **[Khóa Web]** trên thanh điều hướng giúp khóa màn hình ngay lập tức khi rời máy.

2. **Quản lý đơn hàng & Thống kê thông minh:**
   - Cửa sổ nhỏ tạo đơn mới linh hoạt, có thể thu gọn / mở rộng.
   - Xem chi tiết khách hàng qua modal dạng popup và cho phép chỉnh sửa thông tin nhanh.
   - **Nhảy nhanh tới ô khách hàng & Chuyển khách trùng thông tin:** Điền email (`Mail khách`, `Mail Fam`), SĐT, tên khách hoặc ghi chú vào ô tìm kiếm để cuộn thẳng tới ô khách hàng tương ứng, làm nổi bật thông tin khớp và hiện nút **Khách khác** chuyển lần lượt giữa nhiều khách trùng thông tin.
   - **Khách chưa nhắc hẹn (Bị trôi lịch):** Tab riêng liệt kê các đơn chưa gia hạn đã đến/quá mốc nhắc 3 ngày, cho phép tích đánh dấu **Đã nhắc**, copy lời nhắn nhắc, gia hạn nhanh hoặc **Xóa** khỏi danh sách nhắc nếu không cần nhắc nữa (giữ nguyên đơn gốc & doanh thu).
   - Thống kê tự động đếm số đơn hàng theo ngày hoặc theo khoảng thời gian tùy chọn.
   - **Tính tiền hoàn khách (Pro-rata) & Mục Hoàn tiền:** Nhập ngày mua và ngày ngưng sử dụng (hoặc số ngày đã dùng) để tính số tiền hoàn tương ứng, lưu vào **Mục Hoàn tiền** (đồng bộ 2 chiều với tab `HoanTien`) và tự trừ vào Doanh thu - Lợi nhuận với nút **Bật / Tắt** nhanh cho toàn mục hoặc từng khoản.

3. **Kho lưu trữ Tài khoản, Mật khẩu, Passkey & 2FA:**
   - Tab riêng **Kho tài khoản & 2FA** để lưu **Hồ sơ trình duyệt** (Chrome/Edge đồng bộ tự động qua `/api/accounts/browser-profiles` với nhãn đã khử ký tự thừa), Dịch vụ, Hạng tài khoản (`Google AI Pro`, `Google AI Pro (5TB)`, `Google AI Ultra`, `Google AI Pro (Family)`, `Google AI Ultra (Family)`, `Microsoft 365 Family`, `ChatGPT Go/Plus`, `Mathpix Pro`, `Netflix Premium`...), Tài khoản, Mật khẩu, **Passkey**, Chuỗi 2FA gốc, **Số điện thoại xác minh**, **Email xác minh / khôi phục**, Ngày kích hoạt, Thời gian sử dụng / Ngày hết hạn, Thành viên nhóm gia đình (tự đồng bộ & liên kết 2 chiều với cột `Mail Fam` của `Sổ đơn hàng`) và Ghi chú ngay sau cổng đăng nhập Web.
   - **Kiểm tra & tạo mã OTP 2FA trực tiếp (TOTP 6 số):** Tự xác thực chuẩn Base32 / `otpauth://`, đếm ngược 30 giây, Copy mã 6 số 1 chạm và nút **Kiểm tra TK & 2FA** để rà soát MK, Passkey, 2FA, SĐT/Email xác minh, gói & hạn sử dụng.
   - **Bật/tắt hiển thị & Cài mặc định:** Công tắc bật/tắt nhanh và lưu mặc định (`Mặc định: Ẩn / Hiện`) cho **MK & 2FA** và **Gói & Hạn dùng** trên cả bảng và hộp thoại sửa (mở hộp thoại không tự bật menu chọn dịch vụ).
   - **Xuất / Nhập Backup (.json):** Nhập file `kho-tai-khoan-2fa-local.json` (đã loại trừ khỏi git công khai để bảo mật) hoặc tự nạp khi chạy qua `server.js` nội bộ, kèm đồng bộ **2 chiều** với tab `KhoTaiKhoan` (16 cột `A:P`) trong [`GoogleAppsScript.js`](GoogleAppsScript.js).

4. **Cơ chế đồng bộ dữ liệu linh hoạt (2 cách):**
   - **Cách 1 (Không cần bật máy tính - khuyên dùng):** Sử dụng Google Apps Script Web App. Chỉ cần sao chép file [`GoogleAppsScript.js`](GoogleAppsScript.js) vào Tiện ích mở rộng -> Apps Script trên Google Sheet của bạn và dán URL vào phần Cài đặt Web.
     - Cập nhật bản mới: dán lại file, lưu, chạy hàm `capQuyen`, rồi chọn Triển khai -> Quản lý các bản triển khai -> bút chì -> Phiên bản mới (link giữ nguyên).
   - **Cách 2 (Máy chủ Node.js & Cloudflare Tunnel):** Chạy `node server.js` hoặc file `start.bat` để đồng bộ lịch Google Calendar 60 ngày và nhận mã OTP về email `badaoqn132@gmail.com`.

---

## 🚀 Hướng dẫn cập nhật mã nguồn lên GitHub

Mỗi khi chỉnh sửa giao diện hoặc code, bạn chỉ cần nhấp đúp file:
```cmd
push-to-github.bat
```
Script sẽ tự động commit và đẩy toàn bộ thay đổi lên GitHub Pages trong vài giây.

---
*Phát triển bởi Thanh Chí.*
