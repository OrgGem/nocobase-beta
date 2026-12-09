# Hướng dẫn Vector Manager 0.4.0

Bản **0.4.0** nâng cấp `plugin-vector-manager` thành trung tâm quản trị đội ngũ **Vector Agent đa môi trường / đa máy chủ**, đồng thời tích hợp **Thiết kế Pipeline Trực quan ánh xạ 1:1 sang cấu hình gốc của Vector** (`sources` → `transforms`/VRL → `sinks` như S3/MinIO, NocoBase, Loki, Elasticsearch, Webhook).

## 1. Quản trị Đa Môi trường & Đa Kết nối (Mỗi Server 1 Vector Agent)

1. Mở **Settings → Vector Manager → Cấu hình**.
2. Dùng ô **Chọn Vector Agent** ở góc phải trên hoặc bấm **`+ Thêm Vector Agent`** để đăng ký từng server chạy Vector:
   - **Mã định danh Agent (`slug`):** ví dụ `prod-app-01`, `prod-rpa-worker`, `staging-app-x`.
   - **Môi trường (`Environment`):** ví dụ `production`, `staging`, `uat`, `dev`.
   - **Chế độ kết nối mạng:**
     - *Kết nối trực tiếp (`:8686/:9598`) + Agent đẩy log*: dùng khi NocoBase thông mạng nội bộ/VPN tới container Vector.
     - *Agent chỉ gọi chiều ra (`Outbound-only`)*: dùng khi Vector đặt trên server khác mạng / sau NAT / Firewall (không cần mở cổng trên server đích).
   - **Token Agent (`Ingest token`):** Mỗi server có một token riêng tối thiểu 32 ký tự (bấm **Tạo token ngẫu nhiên** để sinh nhanh chuỗi 64 ký tự).
3. Bấm **Mẫu Docker Compose** để lấy file `compose.agent.yml` điền sẵn thông tin kết nối cho server đó.

## 2. Thiết kế Pipeline Trực quan 1:1 với Vector (Lọc App/Regex & Đẩy S3 Định kỳ)

Trong thẻ **YAML của Vector**, chọn chế độ **`Thiết kế trực quan (1:1 Vector)`**:

1. **Bước 1 — Nguồn thu thập log (`Sources`):**
   - Thêm nguồn **File log** (khai báo đường dẫn `include`/`exclude`, đọc dòng mới `end`, gộp dòng stacktrace bằng `Multiline regex`), **Docker container** (lọc theo label project/service hoặc tên container), hoặc **Systemd Journal**.
   - Có thể gắn **Nhãn ứng dụng / service mặc định** (ví dụ `app-x`) ngay trên nguồn.
2. **Bước 2 — Quy tắc lọc & phân luồng (`Transforms / VRL Filters`):**
   - Tạo một hoặc nhiều bộ lọc theo: **Ứng dụng (`service`)**, **Mức độ (`warn`, `error`, `fatal`...)**, **Từ khóa (`contains` / `not contains`)**, hoặc **Regex (`match` / loại bỏ dòng nhiễu như `GET /health`)**.
   - Giao diện hiển thị trực tiếp biểu thức **VRL** gốc mà Vector sẽ thực thi.
3. **Bước 3 — Đích nhận log & Định kỳ đẩy (`Sinks`):**
   - Bật chạy song song nhiều đích và chọn đầu vào riêng cho từng đích (ví dụ: đích **AWS S3 / MinIO** nhận *Tất cả log đã chuẩn hóa* và xuất file nén `gzip` **mỗi 5 phút (`300s`)** hoặc khi đủ `10 MiB` theo phân vùng `logs/env=prod/service={{ service }}/dt=%Y-%m-%d/`; trong khi đích **NocoBase Log Viewer** chỉ nhận nhánh bộ lọc `warn/error` với chu kỳ `1–5 giây`).
   - Toàn bộ secret (`Access Key`, `Secret Key`, `Bearer Token`) đều bắt buộc dùng tham chiếu `${AWS_ACCESS_KEY_ID}` hoặc `SECRET[local....]`, không lưu lộ khóa trần trong YAML.
4. Khung **Xem trước trực tiếp (`Live preview`)** bên phải hiển thị chính xác nội dung `vector.yaml` sinh ra. Bấm **Kiểm tra cú pháp YAML** rồi chọn:
   - **Lưu phiên bản:** Lưu bản nháp/lịch sử vào NocoBase.
   - **Lưu & phát hành xuống Agent:** Phát hành cho sidecar `vector-sync` trên server đích tự kéo về qua `ETag` và kích hoạt `vector --watch-config` hot-reload tự động.

## 3. Tra cứu Log Tập trung theo Môi trường & Server

Mở **Settings → Vector Manager → Xem log**:
- Dùng 2 bộ chọn **Môi trường** và **Vector Agent** trên thanh tiêu đề để xem tổng hợp toàn hệ thống, lọc riêng môi trường `production`/`staging`, hoặc soi chi tiết từng máy chủ.
- Tab **Trạng thái trực tiếp (`Runtime`)** liệt kê toàn bộ đội ngũ Vector Agent, trạng thái đồng bộ cấu hình (`Đã đồng bộ`, `Chờ Agent kéo về`, `Nạp cấu hình lỗi`), thời điểm nhận heartbeat và nhận log gần nhất.
