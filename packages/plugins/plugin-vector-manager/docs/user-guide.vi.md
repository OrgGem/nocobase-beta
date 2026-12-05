# Hướng dẫn Vector Manager 0.3.2

Bản **0.3.2** kết nối trực tiếp giữa NocoBase và Vector (hỗ trợ `timberio/vector:0.62.0-debian` và `ghcr.io/vectordotdev/vector:0.63.0-debian`), không còn phụ thuộc companion `controller`, `docker-reader`, Docker socket hay biến môi trường Docker `VECTOR_*` trên NocoBase.

## Tìm log và xem trạng thái trực tiếp

1. Mở **Settings → Vector Manager → Xem log**.
2. Thẻ trên cùng hiển thị **Sức khỏe Vector** (đọc trực tiếp `/health`), số log/lỗi trong 24 giờ và **Dung lượng log (MiB)** tính riêng trên bảng `vectorManagerLogs` của plugin.
3. Khi kết nối mới chưa thiết lập hoặc Vector tạm mất liên lạc, giao diện hiển thị cảnh báo rõ nhưng toàn bộ log lịch sử đã lưu trong NocoBase vẫn tìm kiếm và xem chi tiết bình thường. Nếu `/health` sống nhưng `/metrics` timeout, giao diện vẫn hiển thị health và lịch sử log.
4. Lọc theo khoảng thời gian (mặc định 24 giờ, tối đa 31 ngày), **Mức độ**, **Dịch vụ** chính xác và từ khóa con trong **Nội dung**; dùng **Cũ hơn / Mới nhất** để phân trang cursor.

## Phân quyền theo role

Trong **Users & Permissions → Roles & Permissions → System → Plugin settings → Vector Manager**:

| Role | Xem log (`.view`) | Cấu hình (`.configure`) |
| --- | --- | --- |
| Log Viewer | Bật | Tắt |
| Vector Config Admin | Bật | Bật |
| Người dùng thông thường | Tắt | Tắt |

- Chức năng điều khiển vòng đời container (`Start`/`Stop`/`Restart`) đã được gỡ bỏ hoàn toàn trên cả giao diện lẫn API server.
- Các role cũ từng được gán `pm.plugin-vector-manager.control` ở bản 0.2.0 vẫn giữ quyền đọc log/tổng quan hiện có, **không** tự động nâng thành quyền `Cấu hình`. Đường dẫn bookmark cũ `/admin/settings/vector-manager/control` tự chuyển hướng về trang tổng quan.

## Kết nối trực tiếp và biến môi trường NocoBase (`Variables and secrets`)

Không cần khai báo bất kỳ biến môi trường Docker `VECTOR_*` hay file `nocobase.override.yml` nào trên các node NocoBase. Ngay khi cài đặt, bật hoặc khởi động plugin, hệ thống **tự động khởi tạo sẵn 4 biến** trong `Settings → Variables and secrets` nếu chưa tồn tại (không bao giờ ghi đè biến đã có): `VECTOR_API_URL` (`http://vector:8686/health`), `VECTOR_METRICS_URL` (`http://vector:9598/metrics`), `VECTOR_RETENTION_DAYS` (`7`) và biến kiểu **Secret** `VECTOR_INGEST_TOKEN` (chuỗi ngẫu nhiên 64 ký tự). Bạn có thể chỉnh sửa theo một trong hai cách (tự đồng bộ hai chiều trên mọi node HA):

1. **Qua NocoBase Variables and secrets (`Settings → Variables and secrets`):** tạo các biến `VECTOR_API_URL` (`http://vector:8686/health`), `VECTOR_METRICS_URL` (`http://vector:9598/metrics`), `VECTOR_RETENTION_DAYS` (`7`) và biến kiểu **Secret** `VECTOR_INGEST_TOKEN` (tối thiểu 32 ký tự, khớp với file secret của Vector).
2. **Qua `Settings → Vector Manager → Configuration`:** nhập trực tiếp địa chỉ / ingest token (khi bấm **Lưu kết nối**, plugin sẽ tự đồng bộ vào `Variables and secrets` của NocoBase, mã hóa `VECTOR_INGEST_TOKEN` dạng `secret`), hoặc nhập tham chiếu `{{$env.TEN_BIEN}}` bất kỳ.

## Quản lý phiên bản YAML (trạng thái `Đã lưu`)

1. Mở **Configuration → YAML của Vector**.
2. Chỉnh sửa cấu hình, lưu ý dùng tham chiếu `SECRET[local.vector_ingest]` thay vì dán secret trực tiếp vào YAML.
3. Bấm **Kiểm tra cú pháp YAML** (kiểm tra cú pháp YAML, giới hạn batch và chặn literal secret).
4. Bấm **Lưu phiên bản** để tạo phiên bản mới trong database NocoBase với nhãn **`Đã lưu`** — hoạt động ngay cả khi Vector đang offline.
5. Bấm **Xuất file YAML** để tải file `vector-r<N>.yaml` phục vụ triển khai sang máy chạy Vector (ví dụ đồng bộ qua `rclone` ở quy trình triển khai riêng).
6. Trong **Lịch sử phiên bản YAML**, có thể xuất bất kỳ bản cũ nào hoặc bấm **Khôi phục phiên bản** để tạo một phiên bản `Đã lưu` mới từ nội dung lịch sử. Các bản nhập từ 0.2.0 giữ nguyên nhãn lịch sử cũ (`Đã áp dụng (cũ)`), tách biệt rõ với bản `Đã lưu` mới.
