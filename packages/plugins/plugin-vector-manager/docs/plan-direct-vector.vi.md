# Kế hoạch chuyển Vector Manager sang kết nối trực tiếp với Vector

Phạm vi áp dụng là plugin `plugin-vector-manager` 0.2.0 trên NocoBase 2.x, gồm server và hai client v1/v2. Phiên bản Vector cần nghiệm thu là `timberio/vector:0.62.0-debian` theo môi trường người dùng và 0.63.0 theo stack hiện có. Đây là kế hoạch triển khai, chưa thay đổi môi trường đang chạy.

## Kiến trúc đích

| Luồng | Trách nhiệm |
| --- | --- |
| Trình duyệt → backend NocoBase | Xem tổng quan, tìm log, soạn và xuất YAML theo quyền NocoBase. |
| Backend NocoBase → Vector | Đọc HTTP health và Prometheus metrics trên mạng riêng. Địa chỉ cấu hình theo triển khai. |
| Vector → backend NocoBase | HTTP sink gửi batch log đến action ingest qua địa chỉ chung của các node NocoBase. |
| Backend NocoBase → database NocoBase | Lưu cấu hình kết nối, log, phiên bản YAML và lịch sử chỉnh sửa dùng chung cho các node. |

Chỉ Vector cần chạy phía collector. Phần chuyển YAML đến máy chạy Vector, tích hợp rclone và xác nhận reload thuộc giai đoạn sau. Bản này có thể lưu và xuất YAML ngay cả khi Vector offline. Trạng thái phiên bản trong UI là **Đã lưu**.

## 1. Chốt hợp đồng API và dữ liệu trước khi thay backend

- Kiểm kê caller của các action trong `src/server/plugin.ts`, `configuration.ts`, hai trang shared, client v1/v2 và các ACL snippet. Giữ tên resource `vectorManager`, bộ lọc, cursor và dạng phản hồi hiện tại của `logs` và `audit` khi còn phù hợp.
- Thay cặp controller URL/token bằng Vector API URL và Metrics URL. Lưu hai endpoint và revision trên database chung. Dùng cập nhật có kiểm tra revision để tránh hai quản trị viên ghi đè. URL cũ trỏ đến controller và token cũ chỉ phục vụ rollback trong thời gian chuyển đổi. Yêu cầu nhập endpoint mới rõ ràng, không suy ra địa chỉ Vector từ địa chỉ controller.
- Bổ sung collection log có khóa duy nhất theo định danh sự kiện, timestamp, service, container, level, stream, message và metadata đã lọc. Tạo index theo truy vấn thời gian và phân trang ổn định. Bổ sung phiên bản YAML có nội dung, revision, người lưu và thời điểm. Ghi lịch sử thay đổi trong cùng transaction với thay đổi tương ứng.
- Đề xuất giữ cửa sổ lưu log mặc định 7 ngày như stack cũ. Dọn theo lô nhỏ, phối hợp giữa các node và chỉ tác động tới collection của plugin. Dùng cơ chế sync collection của repo khi thêm bảng mới và viết migration cho thay đổi cấu trúc hoặc dữ liệu cũ khi cần. Chặn truy cập collection trực tiếp có thể bỏ qua ACL của resource.

**Điểm nghiệm thu:** nâng cấp từ DB 0.2.0 và cài mới đều mở được plugin. Kết nối mới chưa cấu hình hiển thị trạng thái yêu cầu thiết lập. Nâng cấp giữ nguyên dữ liệu cũ.

## 2. Thay controller client bằng truy vấn trực tiếp

- Chuyển `overview` sang đọc health và metrics độc lập. Với cấu hình mẫu, dùng `http://vector:8686/health` và `http://vector:9598/metrics`. Tái sử dụng logic chọn metrics hiện có và tính thống kê log từ các bảng của plugin.
- Tái sử dụng kiểm tra origin được phép ở backend, giới hạn timeout, kích thước response và chặn redirect. Cấu hình allowlist theo endpoint mới. Token ingest chỉ dùng cho chiều Vector gửi đến NocoBase.
- Trả kết quả riêng cho từng phần. Ví dụ health thành công và metrics timeout vẫn cho xem health và log lịch sử. Khi mất kết nối, UI báo không liên lạc được. Bỏ trạng thái Docker, restart count, nút điều khiển và action `control`. Không đếm dung lượng toàn bộ DB NocoBase như dung lượng log.

**Điểm nghiệm thu:** cả client v1 và v2 xem được overview khi không tồn tại DNS `controller` và backend NocoBase không có Docker socket.

## 3. Nhận và tra cứu log ngay trong plugin

- Định nghĩa `POST /api/vectorManager:ingestLogs` làm địa chỉ đề xuất, điều chỉnh prefix theo instance. Dùng token máy riêng cho ingest trên tất cả node, chỉ cấp quyền gửi. Tách xác thực máy khỏi phiên người dùng và quyền đọc/quản trị. Kiểm tra qua HTTP thật rằng middleware NocoBase chuyển đúng header và body tới handler.
- Tương thích HTTP sink hiện tại, gồm NDJSON, batch tối đa 100 event và 256 KiB theo cấu hình gửi. Giới hạn body thực tế trước khi đưa vào bộ nhớ, kiểm tra cả batch trước khi ghi và trả lỗi rõ cho payload sai. Giữ chuẩn hóa dữ liệu, lọc secret và khóa `event_id` ổn định hiện có. Kiểm tra proxy và access log không ghi token hoặc toàn bộ batch.
- Ghi batch theo transaction, xử lý trùng bằng unique constraint của DB và trả 2xx sau commit. Mô phỏng gửi lại khi mất phản hồi và khi batch đến node thứ hai. Bảo toàn disk buffer hiện tại của Vector trong cutover. Loại trừ log truy cập của chính endpoint ingest khỏi luồng thu nếu chúng tạo vòng lặp.
- Chuyển tìm log sang collection mới. Giữ lọc theo thời gian, service, level, từ khóa và phân trang cursor. Viewer chỉ đọc qua action có ACL. Lỗi ghi DB phải cho phép HTTP sink retry theo chính sách của nó.

**Điểm nghiệm thu:** gửi một sự kiện có mã nhận diện từ nguồn thật, tìm được trong UI, gửi lại qua node còn lại vẫn chỉ có một bản ghi. Khi DB gián đoạn ngắn, batch trong buffer được xử lý sau phục hồi.

## 4. Quản lý YAML, ACL và UI

- Thay các action proxy validate/apply/rollback bằng đọc phiên bản, kiểm tra cú pháp YAML, lưu phiên bản và xuất file. Chỉ báo kết quả kiểm tra cú pháp. Kiểm tra topology bằng binary Vector và xác nhận phiên bản đã được Vector nạp thuộc quy trình triển khai file về sau.
- Khi khôi phục nội dung từ lịch sử, tạo một phiên bản mới. Kiểm tra revision khi lưu và trả xung đột nếu có người sửa trước. Tránh ghi secret vào YAML, thông báo lỗi và audit. Khuyến khích dùng tham chiếu secret của Vector.
- Sửa `src/shared/Dashboard.tsx`, `Configuration.tsx`, các entry v1/v2 và các locale vi-VN, en-US, zh-CN. Bảo toàn đường dẫn trang đã lưu bằng cách dẫn trang điều khiển cũ về tổng quan. Viewer đọc, người có quyền Configure quản lý kết nối và YAML. Vai trò từng có quyền Control giữ phần đọc đã có, không tự nâng thành Configure. Thu hồi route/action thay đổi vòng đời container trên server.

**Điểm nghiệm thu:** lưu, xuất, mở lại và khôi phục nội dung phiên bản trước hoạt động khi Vector offline. Hai client có cùng kết quả ACL. Không có thao tác ghi file hoặc restart trên máy chạy Vector.

## 5. Chuẩn bị cấu hình Vector độc lập và bảo toàn lịch sử

- Với Vector đang thu log được, giữ sources, transforms, sinks nghiệp vụ và volume buffer. Bổ sung nhánh HTTP sink gửi log cần tra cứu sang NocoBase. Bật API và `internal_metrics → prometheus_exporter` nếu cần; chỉ cho backend truy cập qua mạng tin cậy.
- Với stack mẫu của repo, `docker/production-ha/vector/vector.yaml` hiện lấy log qua `docker-reader:2375`. Trước khi gỡ proxy, chọn nguồn phù hợp trên host thực tế. Ưu tiên nguồn file có mount chỉ đọc nếu ứng dụng đã xuất file. Nếu bắt buộc dùng `docker_logs`, đánh giá riêng quyền truy cập Docker Engine cho Vector và giữ bộ lọc đúng nguồn. Không cấp socket cho NocoBase. Chỉ nghiệm thu khi có sự kiện thực từ các nguồn cần giữ.
- Viết hướng dẫn Compose cho cấu hình chỉ chạy Vector, chỉ ra network, secret ingest và volume buffer. Tách hướng dẫn cài mới khỏi chuyển đổi stack đang có. YAML khởi tạo trong repo và YAML thực tế trên named volume có thể khác nhau; xuất và dùng bản đang hoạt động làm đầu vào.
- Trước cutover, sao lưu PostgreSQL của controller, YAML đang chạy và revision/audit. Chuẩn bị nhập lịch sử theo lô, tiếp tục được sau gián đoạn, đối chiếu theo khoảng thời gian và định danh. Giữ lại actor, thời điểm và trạng thái gốc. Chỉ ánh xạ phiên bản cũ sang lịch sử triển khai cũ; giữ riêng trạng thái bản nháp mới. Kiểm thử nhập trên bản sao. Tránh job retention xóa dữ liệu đang đối chiếu.

**Điểm nghiệm thu:** Compose đích chỉ cần Vector bên ngoài NocoBase, đúng nguồn log vẫn hoạt động, log và lịch sử thuộc phạm vi giữ lại có thể truy vấn hoặc được bảo toàn trong bản lưu đã kiểm tra.

## 6. Kiểm thử, build và chuyển đổi

1. Chạy tuần tự các test server liên quan. Bổ sung case ingest qua HTTP thật, NDJSON từ sink, sai token, giới hạn batch, retry đa node, lỗi transaction, SSRF/redirect, quyền đọc/ghi và xung đột revision. Chạy test client cho hai runtime, bao gồm trạng thái metrics lỗi, Vector offline và cấu hình cũ.
2. Trên stack cô lập, thử Vector 0.62.0 và 0.63.0 với database và môi trường proxy tương ứng. Kiểm tra health, metrics, một batch thật qua sink, tra cứu lịch sử và xử lý khi NocoBase tạm dừng. Đo tốc độ ingest, backlog, độ trễ tra cứu và dung lượng tăng theo tải đại diện trước khi chọn giới hạn production.
3. Chạy ESLint trên file đã sửa, build plugin với `yarn nocobase build plugin-vector-manager --no-dts`, kiểm tra bundle của hai client, server, locale và externalVersion rồi mới pack. Cập nhật README, manifest và hướng dẫn nâng cấp. Xin xác nhận trước khi cài gói vào Docker NocoBase thực tế theo quy tắc repo.
4. Chuẩn bị bản sao và đường lui. Triển khai các node lần lượt, đợi healthy và xác nhận cả hai node hỗ trợ ingest trước khi chuyển lưu lượng. Giữ stack cũ trong giai đoạn kiểm chứng. Đối chiếu sự kiện thử, số log theo cửa sổ thời gian, duplicate, backlog, retention và việc tìm dữ liệu cũ.
5. Khi các kiểm tra đạt, dừng các service companion cũ, gỡ phụ thuộc controller khỏi Compose, override, healthcheck, secret và tài liệu vận hành. Giữ volume và bản sao theo chính sách lưu dữ liệu. Nếu kiểm chứng thất bại, phục hồi sink và cấu hình Vector đã sao lưu, đưa plugin cũ cùng cấu hình kết nối cũ trở lại; bảo toàn log mới và đối chiếu phần phát sinh trong khoảng chuyển đổi.

**Hoàn thành khi** NocoBase đọc được health/metrics, nhận và tìm được log từ Vector, quản lý được phiên bản YAML, đồng thời toàn bộ bài kiểm tra trên chạy thành công khi controller và docker-reader đã dừng. Phát hành kèm kết quả test, các phiên bản đã xác minh, kết quả đối chiếu dữ liệu và hướng dẫn rollback.
