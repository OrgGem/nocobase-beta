# Triển khai Code Mode 1.5.0 / sandbox 0.5.0

Kiểm thử UI tiếp theo đã thực hiện ngày 03/12/2026: xem [báo cáo UI/API bổ sung](code-mode-ui-validation-2026-12-03.vi.md). Báo cáo dưới đây giữ nguyên kết quả và giới hạn của lượt deployment ban đầu.

Đã cài hai plugin vào shared storage của app1/app2, nâng runner và nạp runtime 0.5.0 vào engine DinD. Restart từng app, chờ readiness 200 trước node tiếp theo. Không sửa core. Bản plugin trước nâng cấp được sao lưu tại `/tmp/code-mode-pre-1.5-backup.tgz` trong app1. Compose sandbox đã cập nhật tag 0.5.0.

## Kết quả thực tế

- Hai app xác nhận orchestrator 1.5.0 và sandbox 0.5.0. Readiness/liveness/app:getInfo đều 200, Docker healthy; runner và engine healthy.
- Model thật `codex-minipod`, service hiện có, chỉ dùng collection giả với sáu dòng amount 10–60. Role chỉ đọc amount <=30, fields id/amount. Không đổi credential provider.
- Trước Allow: HTTP 409. Sau Allow một lần, cùng conversation/generation được dùng trên app1 và app2.
- App1: kết quả `{total:60,rows:3,hasSecret:false}`. Hai call ASK có `approvalSource=code-mode-grant`, cả hai thành công. Toàn lượt 201.551 ms; execution 1.456 ms.
- App2: cùng grant, code đọc collection hợp lệ rồi thử collection cấm; kết quả `{goodRows:3,denied:true}`. Call thứ hai lỗi `CODE_MODE_PERMISSION_DENIED`, không result bytes; host `callSummary={total:2,succeeded:1,failed:1}`. Toàn lượt 116.643 ms. Đây là execution hoàn tất có lỗi tool đã được bắt, không phải mọi tool thành công.
- Đối chứng ACL: collection cấm trả reader 403 và admin 200 trên cả hai node.
- Trace có wrapper liên kết hierarchy, hai child spans mỗi execution; hashes, generation, permission và mã lỗi được đối chiếu với ledger. Timing app1: create 97,9 ms; run 1.054,9 ms; cleanup 32,6 ms; runner round trip 1.193 ms. Run bao gồm Node/RPC/tool/code, không phải cold start thuần.
- Revoke ở app2, gửi tiếp ở app1: HTTP 409, không gọi LLM tiếp.

Session: `62b99e6f-3e9c-4224-824c-cf1e038a0131`. Execution app1: `b4066019-36b8-4332-b6c2-200f3f108f36`; app2: `3b351633-6faf-4688-8677-569aa652a1cd`.

## UI chưa hoàn tất

Hai bundle client-v2 phục vụ HTTP 200 và SHA-256 khớp bản build. Tuy nhiên Chrome đang mở bị công cụ điều khiển timeout khi đọc cửa sổ (hai lần); trình duyệt mới chuyển sang Authentik và hiện **Redirect URI Error** cho callback localhost. Không sửa OIDC hoặc giảm bảo vệ đăng nhập để vượt lỗi. Vì vậy chưa xác minh thao tác dialog Allow và màn hình trace trực tiếp trên UI bản 1.5.0; không tính test UI ở bản 1.4.0 hay unit tests thành UI E2E mới.

## Dọn fixture và bằng chứng

Đã revoke grant, disable ba employee/hai binding, xóa API key 64, role/membership/scope và hai collection giả. Key trả 401 trên cả hai node; file token tạm đã xóa. Giữ profile và audit để truy nguyên. Model/service nghiệp vụ không thay đổi. Healthcheck cuối tiếp tục xanh và StartedAt hai app không đổi ngoài lượt rolling đã thực hiện.

[Bằng chứng JSON](code-mode-v15-deployment-evidence-2026-12-03.json) chứa kết quả API, LLM thật, trace, timing, cleanup và healthcheck; không chứa token. Đây không phải benchmark direct so với Code Mode trên model thật. Phần còn lại là UI E2E sau khi trình duyệt/đăng nhập hoạt động.
