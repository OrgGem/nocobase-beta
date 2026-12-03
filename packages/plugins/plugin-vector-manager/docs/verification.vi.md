# Nghiệm thu Vector Manager — 04/12/2026

## Trạng thái triển khai

Đã cài và bật **plugin-vector-manager 0.1.2** trên stack NocoBase 2.2.52 sau xác nhận của người dùng. Hai node `nocobase-portal-app1-1` và `nocobase-portal-app2-1` đã restart lần lượt, chờ node trước healthy trước khi restart node sau. HTTP trực tiếp từng node trả 200, `vectorHealthy=true`, `canControl=true`; package và bản ghi `applicationPlugins` đều là 0.1.2, enabled/installed.

- Client v1: https://portal.gems.id.vn/admin/settings/vector-manager
- Client v2: https://portal.gems.id.vn/v/admin/settings/vector-manager
- Stack log độc lập `nocobase-vector`: Vector 0.63.0, PostgreSQL 16, controller và Docker proxy chỉ đọc.
- Image Vector khóa digest `sha256:66a72f7c2ba5e0a8a188cf8d5ea50eb7f9802b24150190fed33e577eb60bba54` từ mirror GHCR chính thức.
- Cả hai app node có cùng `VECTOR_MANAGER_URL=http://vector-controller:8790` và management token. Biến môi trường được lưu trong Compose hiện hành, không phụ thuộc việc nhớ truyền thêm override khi deploy lại.
- Backup cấu hình: `C:/Users/Gem/nocobase-portal/backup-vector-manager-2026-12-03T17-10-23-529Z`. Thư mục chứa secret, giữ local.
- Health controller: `http://127.0.0.1:18790/health`. DB, Vector API/metrics và Docker proxy không mở port host.
- Log/audit nằm trong PostgreSQL riêng; không tạo collection hay thay đổi schema NocoBase. Retention log 7 ngày, audit 90 ngày.

## Kiểm thử tự động

- 13 kiểm thử controller/proxy: token ingest/manage tách biệt, che credential, query parameterized, commit trước ACK, audit trước control, idempotency, fail-closed, giới hạn project/container, chặn Docker writes và loại env khỏi inspect.
- 7 kiểm thử server/ACL của plugin đã pass. Không thay đổi server plugin trong đợt cài đặt.
- 2 kiểm thử UI pass trên bản cuối: đọc envelope phân trang thật của NocoBase, truyền cursor, mở chi tiết, khóa nút với viewer, xác nhận và gửi đúng HTTP body điều khiển.
- TypeScript riêng 11 file source/test theo source contract trong workspace: pass. Không tuyên bố kiểm tra toàn dependency graph của repository; lệnh tsc toàn repo có lỗi baseline declaration với TypeScript 5.1.
- ESLint `--fix`: pass; file `.mjs` dùng thêm `--no-ignore` vì cấu hình repo mặc định bỏ qua Docker.
- Build `--no-dts`, npm pack và inspect archive: pass, đủ client v1/v2, server, externalVersion và locale en-US/vi-VN/zh-CN.
- `vector validate --skip-healthchecks`: pass ở bước thiết lập.
- Smoke mới nhất bắt đầu `2026-12-03T17:22:12Z` (00:22 ngày 04/12 giờ Bangkok): Docker → Vector → PostgreSQL, che secret, gửi lại batch không trùng, phân trang ID theo số, stop/start/restart và chống thực thi lại cùng request ID đều pass. Kết thúc Vector healthy, metrics có dữ liệu, 10.872 log trong 24 giờ tại thời điểm đó.

## Backend API thực tế qua NocoBase

| Trường hợp | Kết quả |
| --- | --- |
| Root đọc overview/logs/audit | 200, dữ liệu thật từ controller/DB |
| Không đăng nhập đọc log | 401 |
| Role Member đọc log | 403 |
| User fixture chỉ có snippet view | overview 200, canControl=false |
| User fixture gửi control | 403 |
| Operation không hợp lệ hoặc cursor vượt bigint | 400 |
| Root gửi Start hai lần cùng request ID | Cả hai 200, succeeded, đúng một audit |
| Caller truyền actor/container khác | Actor vẫn là user ID 1; target do deployment cấu hình |

Tài khoản và role fixture đã xóa, không còn record. Token kiểm thử quản trị chỉ dùng tạm và được sign-out khi kết thúc.

## UI thực tế

SSO đăng nhập thành công vào portal. DOM tải đúng `dist/client/index.js` cho v1 và `dist/client-v2/index.js` cho v2, không có lỗi console ở lượt kiểm thử cuối.

- V1: bảng log, tìm theo service/message, JSON drawer, runtime/metrics, xác nhận Restart và audit succeeded. Request ID UI: `3862b19d-55ec-426b-bf6c-733cec953547` (00:24:53).
- V2: log, Older/Newest, JSON drawer, runtime, xác nhận Start và audit succeeded. Request ID UI: `31b74591-22fc-40ac-ad4e-ec5c7c59c862` (00:25:57).
- Cả hai thao tác ghi actor `1`. Vector trở lại Healthy sau restart. Dashboard v2 ghi nhận 11.983 log lúc kiểm tra; số liệu tiếp tục tăng.

## Lỗi tìm thấy và sửa khi nghiệm thu

1. NocoBase đổi `{ rows, nextCursor }` thành `{ data: [...], meta: { nextCursor } }`: sửa client để hiển thị log/audit và phân trang đúng.
2. Đăng ký tài nguyên ngôn ngữ trực tiếp trong mỗi client runtime để nhãn không rơi về key.
3. `apiClient.request` cần HTTP body phẳng `{ operation, requestId }`, khác tham số `values` của resource SDK: sửa nút điều khiển và thêm regression test.
4. PostgreSQL `ORDER BY id` từng trỏ vào `id::text`: đổi sang `ORDER BY vector_logs.id` để log mới và cursor dùng thứ tự số; kiểm tra DB thật qua hai trang.

## Giới hạn vận hành

Controller/collector hiện chạy một instance. Chỉ điều khiển container Vector đã cấu hình, không sửa config hay chạy Docker exec từ UI. Che secret là best-effort; nguồn log vẫn cần tránh ghi dữ liệu nhạy cảm. Dừng collector hoặc Docker xoay log có thể làm mất dữ liệu nguồn; không có bảo đảm exactly-once từ Docker đến DB. Khi khởi động NocoBase có thể có phản hồi maintenance tạm thời; kết quả cuối đã được kiểm tra trực tiếp trên cả hai node.
