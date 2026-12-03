# Hướng dẫn Vector Manager

Cập nhật 04/12/2026 (Asia/Bangkok). Portal đã chạy **Vector Manager 0.2.0** trên cả hai node NocoBase, cùng companion controller **0.2.0**. Đã kiểm thử UI v1/v2, API và phân quyền; xem [báo cáo nghiệm thu](verification-0.2.0.vi.md). Hướng dẫn cài đặt, bảng biến môi trường và cấu hình HA có trong [README](../README.md).

## Tìm log lỗi

1. Mở **Settings → Vector Manager**. Portal v2: https://portal.gems.id.vn/v/admin/settings/vector-manager.
2. Mở **View logs → Logs**.
3. Chọn khoảng giờ xảy ra lỗi. Mặc định tìm 24 giờ gần nhất, tối đa một khoảng 31 ngày và chỉ trong log còn được lưu.
4. Chọn **Level = Error**, nhập **Service = app1** hoặc **app2** nếu biết node lỗi; để trống để xem mọi service. Tên service phải khớp chính xác.
5. Nhập từ khóa như `timeout`, mã request hoặc tên chức năng, rồi **Search**. Đây là tìm chuỗi con, không phải regex.
6. Bấm **View** để mở message/metadata; **Older** để đọc log cũ hơn.
7. Tìm thêm một lượt **Fatal**. Nếu chưa thấy, bỏ Level và tìm từ khóa vì log không có level chuẩn có thể ở nhóm `unknown`.

Giờ hiển thị theo trình duyệt, bộ lọc gửi ISO tới server. Thứ tự là thời điểm ghi vào DB; log đến muộn có thể có timestamp cũ. Có thể bật tự làm mới 15 giây ở trang đầu. Retention mặc định 7 ngày tính từ lúc nhận. Plugin thu stdout/stderr của project Docker được chọn, không tự đọc mọi file log trong container.

## Phân quyền theo role — bản 0.2.0

Vào **Settings → Users & Permissions → Roles & Permissions**, tạo/chọn role, mở **Permissions → System → Plugin settings**, mở nhóm **Vector Manager**.

| Role đề xuất | View logs | Control Vector | Configuration |
| --- | --- | --- | --- |
| Log Viewer | Bật | Tắt | Tắt |
| Vector Operator | Bật | Bật | Tắt |
| Vector Config Admin | Bật | Bật | Bật |
| Người dùng thông thường | Tắt | Tắt | Tắt |

Cho phép truy cập cấu hình plugin để vào trang này, rồi giới hạn plugin truy cập bằng bảng quyền. Viewer không cần quyền cài/xóa plugin hay sửa giao diện. Checkbox dòng cha có thể thay đổi toàn bộ quyền con: mở nhóm và kiểm tra từng dòng theo bảng. Sau đó mở tab **Users** để gán người dùng, chuyển sang đúng role hoặc đăng nhập lại và kiểm tra.

Mã quyền: `pm.plugin-vector-manager.view`, `.control`, `.configure`. Dòng cha `.access` không cấp API nào. Backend từ chối control/config của Viewer ngay cả khi gọi API trực tiếp. Operator được start/stop/restart nhưng không sửa kết nối/YAML. Configuration có thể đổi nguồn log chung và restart khi apply/rollback, kể cả khi chưa cấp quyền control độc lập; chỉ giao cho quản trị viên vận hành.

**Giới hạn:** xem log hiện áp dụng cho toàn bộ nguồn Docker cấu hình. Bộ lọc `service=app1` không ngăn người dùng xem `app2`. Chưa phân vùng theo tenant/service riêng cho từng role. Role đang có wildcard `pm.*` cần rà soát khi nâng cấp vì có thể kế thừa quyền mới.

Nếu môi trường khác vẫn chạy **0.1.2**, giao diện chỉ có một dòng Vector Manager. Ba lựa chọn riêng trên cần nâng plugin và controller lên 0.2.0.

## Điều khiển Vector

Mở **Control Vector** hoặc tab **Runtime**, chọn **Start**, **Stop**, **Restart** rồi xác nhận. Sau đó Refresh, kiểm tra Vector health, trạng thái container và thời gian log mới nhất. **Audit** ghi user ID, thao tác, thời điểm và kết quả.

Stop ngừng thu log mới nhưng vẫn xem được dữ liệu PostgreSQL cũ. Docker hoàn tất restart chưa có nghĩa pipeline đã khỏe. Nếu timeout/unknown, xem trạng thái và audit trước khi gửi lệnh khác. Log có thể mất nếu bản gốc đã bị Docker xoay/xóa khi Vector dừng.

## Kết nối động — bản 0.2.0

Trong **Configuration → Controller connection**:

1. Nhập URL **companion controller**, ví dụ `http://vector-controller:8790`, không phải API Vector `8686`.
2. URL phải thuộc **Allowed origins**, khai báo bằng `VECTOR_MANAGER_ALLOWED_ORIGINS` trên cả hai node NocoBase. Dùng dấu phẩy cho nhiều origin; origin của `VECTOR_MANAGER_URL` luôn được phép.
3. Nhập **management token** tối thiểu 32 ký tự, không dùng ingest token. Cùng origin thì để trống để giữ token hiện tại; đổi origin phải nhập token mới.
4. Bấm **Test connection**, rồi **Save connection** và xác nhận. Save kiểm tra lại, lưu token mã hóa và tải YAML từ controller mới; bản nháp YAML chưa lưu bị thay thế.

Kết nối dùng chung cho mọi role và node HA, thay đổi có hiệu lực mà không restart NocoBase. Token không trả lại trình duyệt. Đổi controller thay đổi nguồn log/dashboard/control được truy cập, không sao chép log giữa các DB.

Hai node phải dùng cùng `VECTOR_MANAGER_ENCRYPTION_KEY` tối thiểu 32 ký tự hoặc cùng `APP_KEY` đủ dài. Backup khóa cùng DB; đổi khóa cần nhập lại management token. Dùng HTTPS cho controller ở máy khác. Controller từ xa quản lý Docker/Vector/DB của chính nó.

## Sửa YAML, áp dụng và khôi phục — bản 0.2.0

1. Mở **Configuration → Vector YAML** để tải file và mã phiên bản hiện tại.
2. Sửa, ví dụ giảm `sinks.log_database.batch.max_events` từ `100` thành `50`.
3. Bấm **Validate YAML**. Apply chỉ bật khi kiểm tra thành công; sửa tiếp sẽ yêu cầu Validate lại.
4. Bấm **Apply configuration**, xác nhận restart Vector. Backend luôn kiểm tra lại trước khi áp dụng.
5. Xem **Configuration history** có trạng thái `applied`, rồi kiểm tra Runtime/Logs vẫn nhận log mới.
6. Muốn quay lại, chọn **Restore revision** ở bản đã áp dụng (có cả cấu hình ban đầu), xác nhận. Thao tác tạo một bản ghi lịch sử mới.

Được sửa: transform `remap`/`filter` inline, inputs của sink log, batch, buffer, request và chu kỳ internal metrics. Địa chỉ sink, nguồn Docker/proxy, data directory, API và secret provider được bảo vệ. Không hỗ trợ destination ngoài, source/exec/Lua mới hoặc đọc file/secret từ transform. Không dán token vào YAML; thay đổi hạ tầng này cần cập nhật cấu hình triển khai ngoài editor.

Validate dùng đúng image ID của Vector trong container tạm không có mạng/secret với `vector validate --no-environment`. Đây là kiểm tra cú pháp/topology, chưa kiểm tra sink thật. Apply lưu phiên bản/audit, thay file, restart rồi kiểm tra endpoint sức khỏe; vẫn cần kiểm tra log thực tế sau đó.

Health check thất bại: controller khôi phục file trước và restart. `rolled_back` nghĩa là đã khôi phục và health check thành công; `rollback_failed` cần quản trị kiểm tra Docker. Controller bị tắt đột ngột: khởi động sau sẽ khôi phục file và báo `recovery_required`, không khẳng định tiến trình đã nạp lại. Xem lịch sử rồi apply/restore một bản để xác nhận lại.

Hai người cùng sửa: bản lưu dựa trên mã phiên bản cũ bị từ chối. Timeout/xung đột: **Reload configuration** (bỏ bản nháp), xem lịch sử trước khi thử lại; không bấm Apply liên tục. UI hiển thị 20 bản mới nhất, DB giữ lịch sử cấu hình để phục hồi.

## Triển khai

0.2.0 cần controller 0.2.0 và volume `vector-config`; chạy NocoBase upgrade để tạo collection lưu kết nối. File `vector.yaml` trong repo là mẫu khởi tạo/chính sách bảo vệ. Khi volume đã có cấu hình, sửa mẫu không tự ghi đè file đang chạy.

Portal đã được nâng cấp và nghiệm thu sau khi người dùng đồng ý. Với môi trường khác, xem [README](../README.md) để chuẩn bị env, backup, cài plugin và restart rolling; kiểm thử local không thay thế nghiệm thu trên đích mới.
