# Kế hoạch Vector Manager 0.1.0

## Mục tiêu và quyết định

NocoBase 2.x, hỗ trợ cả client v1 và v2. Triển khai độc lập tại `docker/production-ha/vector`, không sửa core, plugin upstream hay compose HA đang có thay đổi.

Luồng dữ liệu: Docker stdout/stderr của project `nocobase-portal` → proxy chỉ đọc → Vector → HTTP có token riêng → controller chuẩn hóa/che bí mật → PostgreSQL riêng. Plugin gọi controller qua backend NocoBase có ACL; trình duyệt không giữ token và không truy cập Docker socket. Proxy dùng Docker API 1.47 để tương thích Engine 28.5.1 và bắt buộc lọc theo project. Vector 0.63 đọc token qua secret file, không bật nội suy biến môi trường.

PostgreSQL log tách khỏi DB nghiệp vụ. Log và lịch sử điều khiển đều lưu ở DB này. Đây là backend dữ liệu của plugin, không phải các collection tự động sinh của NocoBase. Vector dùng buffer đĩa 512 MiB, batch và retry; chỉ ACK HTTP sau khi INSERT commit, khóa event_id chống trùng khi gửi lại. Không cam kết exactly-once từ Docker: log đã rotate hoặc phát sinh khi collector dừng có thể không thu được.

## Chức năng bản đầu

- Dashboard: trạng thái container, health API Vector, trạng thái metrics, số log/lỗi trong 24 giờ, log gần nhất và dung lượng DB.
- Log explorer: khoảng thời gian (mặc định 24 giờ, tối đa 31 ngày), severity, service, nội dung; phân trang cursor, xem JSON chi tiết, refresh thủ công/tự động.
- Điều khiển: start, stop, restart đúng một container Vector được cấu hình. Yêu cầu quyền control và xác nhận tại UI; ghi audit trước thao tác, idempotency key chống bấm/gửi lặp.
- Quyền riêng: view (log, health, audit), control (bao gồm view); không mặc định cấp cho mọi người đã đăng nhập.
- Retention log 7 ngày theo thời gian nhận, dọn từng batch; audit giữ 90 ngày. Cấu hình triển khai qua env, không cho nhập lệnh Docker/YAML tùy ý trong UI.
- Bản dịch en-US, zh-CN, vi-VN; hai entry client riêng và component chung không phụ thuộc client v1.

## Trình tự và nghiệm thu

1. Tạo Compose, cấu hình Vector, controller và schema PostgreSQL; sinh secret local không track.
2. Kiểm thử validation, che bí mật, phân trang, auth, giới hạn điều khiển và chống trùng; chạy stack Vector thật, xác nhận log vào DB.
3. Xây plugin server/API/ACL và UI v1/v2; kiểm thử hành vi, lint, build, pack và kiểm tra artifact.
4. Sau khi có gói cụ thể, xin xác nhận cài vào `nocobase-portal-app1-1`/`app2-1` theo AGENTS.local.md; chỉ sau xác nhận mới cấu hình env, cài/enable và rolling restart NocoBase.
5. Test UI và backend qua NocoBase Docker sau cài: quyền view/control, lọc log, audit, start/stop/restart và reload giao diện.

## Phạm vi vận hành

Stack collector này có một Vector/controller trên một Docker host, không phải HA logging. Hai node NocoBase dùng chung controller/DB. Chưa bao gồm editor pipeline, nhiều Docker host, alert notification, SSO riêng, log file ngoài stdout/stderr hay lưu trữ dài hạn. Các mở rộng này triển khai sau khi đo dung lượng thực tế.

Docker socket chỉ nằm trong controller/proxy; mount `:ro` không giới hạn quyền Docker API. Đây là các thành phần tin cậy. Proxy chỉ đọc nằm trên network telemetry, chặn API ghi và chỉ trả log/container của project nguồn; controller giới hạn điều khiển bằng tên + nhãn Compose, không nhận container/lệnh từ người dùng. Port host chỉ bind loopback. Regex che bí mật giảm rủi ro nhưng không thay thế việc ứng dụng ngừng ghi secret vào log; buffer Vector chứa dữ liệu nguồn chưa che.

Tài liệu đối chiếu: [Vector Docker](https://vector.dev/docs/setup/installation/platforms/docker/), [HTTP sink](https://vector.dev/docs/reference/configuration/sinks/http/), [Docker logs](https://vector.dev/docs/reference/configuration/sources/docker_logs/), [Observability API](https://vector.dev/docs/reference/api/). Vector hiện dùng gRPC cho observability, nên bản đầu dùng `/health` và Prometheus metrics thay vì GraphQL cũ.
