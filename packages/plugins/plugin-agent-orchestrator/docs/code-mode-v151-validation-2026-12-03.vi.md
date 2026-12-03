# Code Mode 1.5.1 — sửa stream, Cancel và delegation

## Thay đổi

- Heartbeat JSON SSE mỗi 15 giây trong conversation có Code Mode, chỉ sau khi native action mở stream. Tắt buffering bằng header; dừng timer khi đóng/hoàn tất, không ghi khi backpressure. Không đưa heartbeat vào lịch sử LLM hoặc audit.
- Cancel consent xóa đúng placeholder và trạng thái loading của request đang chờ; giữ trạng thái của request mới hơn. Gắn Axios config vào CanceledError để native client tôn trọng `skipNotify`.
- Buộc tool ở lượt model đầu của worker Code Mode và specialist chỉ có worker Code Mode. Delegation chỉ được đánh dấu hoàn tất khi có bằng chứng tool đọc thành công; thiếu bằng chứng trả `CODE_MODE_READ_EVIDENCE_REQUIRED`. Không thay đổi specialist dùng direct/mixed tools.
- Không sửa core. Sandbox plugin/runner/runtime giữ 0.5.0.

## Test tự động

54 tests pass: integration hierarchy 28, heartbeat 4, consent 5, session auto-approval 17. Integration chạy với PostgreSQL riêng và sandbox runtime thật; model được mô phỏng để kiểm chứng xác định.

Ba negative cases mới: specialist chỉ hứa, worker chỉ hứa, code trả kết quả mà không gọi reader. Đối chứng direct tuần tự / native parallel / Code Mode dùng cùng hierarchy và 60 dòng: đều tổng 1830; worker cần lần lượt 4 / 2 / 2 model calls. Code Mode chỉ đưa compact result về model. Lượt đối chứng này chạy một sample mỗi cách, không dùng để kết luận tốc độ LLM thật.

TypeScript check 17 files, ESLint, build và pack pass. Có warning React `act()` trong suite auto-approval và log thiếu Global Loop Control trong fixture integration; không làm fail test. Database test riêng đã xóa.

## Triển khai

Đã build và pack `plugin-agent-orchestrator-1.5.1.tgz`, SHA-256 `c52052096b677135f4e6781e764ef2de0514e9d6ba5e47d9e231066bbc2aab96`.

Cài shared storage và restart rolling app1 rồi app2, chờ readiness 200 trước node kế tiếp. Backup trước nâng cấp: `/tmp/code-mode-pre-1.5.1-backup.tgz` trong app1. Bundle client-v2 phục vụ HTTP 200 và hash khớp build. Cả hai node xác nhận orchestrator 1.5.1 / sandbox 0.5.0.

## API và model thật

Model `codex-minipod`, service hiện có; không đổi provider credential. Chỉ dùng collections `cm_fix_*` giả, amount 10–60. Reader role giới hạn amount <=30, fields id/amount; collection thứ hai bị cấm.

- App1: trước Allow HTTP 409, sau Allow đọc hai trang; tổng 60, 3 dòng, không có secret. Toàn lượt 171,1 giây. Model đã chạy hai code executions không gọi reader trước execution đọc thật; cả delegation chỉ thành công sau khi có read evidence. Câu trả lời có thêm lời dẫn ngoài JSON.
- App2: cùng grant, stream 129,1 giây; 8 heartbeat, khoảng cách chunk lớn nhất 15 giây, có `stream_end`, `X-Accel-Buffering: no`. Một reader thành công và một reader bị `CODE_MODE_PERMISSION_DENIED`, không có result bytes ở call bị chặn.
- Trace có wrapper liên kết hierarchy và hai child calls mỗi execution đọc; `approvalSource=code-mode-grant`, generation và hashes. Call thành công có permission ASK; call bị chặn trước khi duyệt có permission null và mã lỗi ACL.
- Đối chứng API ACL cả hai node: reader thấy 3 dòng, tổng 60, không có secret; collection cấm trả reader 403 / admin 200.
- Thu hồi grant trên app2; gửi tiếp ở app1 và app2 đều HTTP 409.

Timing hai executions đọc API: tạo container 100,7 / 110,7 ms; runner round trip 2057 / 1360 ms. Không thể quy toàn bộ thời gian lượt LLM cho sandbox startup.

## UI

Kiểm thử qua `https://portal.gems.id.vn`, client v2 embedded chat. Cancel trước Allow đã xóa spinner, trả lại nút gửi và không có toast `canceled` hay console error. Allow một lần cho chạy; lượt sau không hỏi lại. Trace UI hiển thị specialist → worker → orchestrator_code → hai dataSourceQuery.

Lượt UI đầu dùng từ `total` mà không nói rõ SUM(amount); model cộng `page.total` thành 12 với rowCount 6. Mã đã thực sự đọc dữ liệu nhưng đây không phải phép tính SUM(amount), nên không tính lượt này là kiểm chứng tổng tiền. Lượt tiếp theo yêu cầu SUM(amount) rõ ràng để đối chiếu.

Lượt UI tiếp theo trả đúng `{"total":210,"rowCount":6}`; worker, code result và root answer khớp nhau. Hai executions dùng cùng generation, mỗi execution hai reader calls thành công. Không xuất hiện dialog Allow lần hai hoặc lỗi console. Sau reload và mở lại conversation, câu trả lời còn nguyên và menu hiện Revoke Code Mode. Revoke xong gửi lại xuất hiện Allow; Cancel không để spinner, không toast lỗi và không tạo execution thứ ba.

## Cleanup và healthcheck cuối

Đã revoke cả hai sessions, disable employee/binding test, xóa API key 66, role/membership/scope và hai collections giả; token đã xóa khỏi máy và trả 401 trên cả hai node. Giữ audit và profile để truy nguyên. Không sửa model/service nghiệp vụ.

Lúc 22:43:47 ngày 03/12/2026 (UTC+7), app1/app2 đều Docker healthy; readiness, liveness và app:getInfo đều 200. Sandbox runner/engine healthy. StartedAt không đổi ngoài hai lần rolling restart đã chủ động thực hiện. Không tái hiện readiness 503 trong lượt kiểm thử này; kết quả không chứng minh đã giải quyết mọi race lúc cả cluster khởi động đồng thời.

[Bằng chứng JSON](code-mode-v151-evidence-2026-12-03.json) chứa trace, timing, kết quả API/UI, cleanup và healthcheck, không chứa token. Heartbeat đã được kiểm chứng với model thật; chưa có benchmark tốc độ direct so với Code Mode trên model thật và không khẳng định Code Mode luôn nhanh hơn.
