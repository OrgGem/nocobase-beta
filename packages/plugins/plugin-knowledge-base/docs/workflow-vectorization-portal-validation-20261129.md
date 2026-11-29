# Kiểm thử Knowledge Base workflow trên nocobase-portal — 2026-11-29

## Phiên bản triển khai

- `plugin-knowledge-base` **1.3.1**; tar SHA-1 `0fc9f5601e87f6f115f07207f702ab4b6f5bc85c`.
- `plugin-workflow-knowledge-base` **0.1.1**; tar SHA-1 `3f1cbee5e8d74415b4b84021b493dc1bfbc19d9b`.
- Image ứng dụng hiện hành `nocobase-ocr:2.2.49`; hai node `nocobase-portal-app1-1` và `nocobase-portal-app2-1`.
- Giao diện thực tế: `https://portal.gems.id.vn/v/admin/settings/ai-knowledge-base/knowledge-base`.
- Managed workflow `400280780865536`, key `workflow-knowledge-base-managed`, gồm prepare → extract → split → loop/batch → activate → finalize.

## Lỗi phát hiện và đã sửa trong lần kiểm thử này

1. **Khóa worker tồn tại gần 2 giờ sau restart.** Tái hiện bằng việc giữ phản hồi embedding trên app2 rồi restart container; Redis còn khoảng 7.147.510 ms. Domain 1.3.1 thay khóa này bằng lease 30 giây, gia hạn mỗi 10 giây và xác nhận ownership trước khi nhận/ghi kết quả. Bổ sung test lời gọi provider kéo dài, mất ownership và worker bị treo quá lease.
2. **Tranh chấp khóa reconciliation làm lỗi startup.** App2 không healthy khi `afterStart` ném `LockAcquireError`. Adapter 0.1.1 coi contention là bỏ qua một lượt scan; lỗi Redis khác vẫn được ném ra. Test thực tế giữ một reconciliation lease riêng: app2 và app1 đều healthy trong khi lease còn lần lượt 206.906 ms và 151.631 ms. Lease kiểm thử đã được giải phóng bằng compare-delete đúng owner.

## Kết quả runtime

| Tình huống | app1 | app2 | Bằng chứng |
| --- | --- | --- | --- |
| Vectorization nhiều batch | Đạt | Đạt | Mỗi tài liệu 178 chunks, 6 batch, native execution resolved |
| Nhập văn bản bằng UI, lưu và tải lại | Đạt | Đạt | `UI-app1-validation`, `UI-app2-validation` được index thành công |
| Lỗi ghi Qdrant và tự retry | Đạt | Đạt | Attempt 1 lỗi; attempt 2 thành công; mỗi chunk chỉ embedding một lần |
| Restart giữa batch, sau checkpoint đầu | Đạt | Đạt | Giữ nguyên execution/revision/attempt 1; mỗi run kết thúc 80 chunks, 3 batch |
| Hủy khi embedding chưa trả lời | Đạt qua API | Đạt qua UI | Native status -3, run cancelled, artifact rỗng, không active index |
| Provider trả muộn sau hủy | Đạt | Đạt | Qdrant count=0 cho cả hai tài liệu, không có upsert muộn |
| Chạy lại tài liệu đã hủy | Đạt | Đạt | Tạo run/revision mới qua API app1 và nút Reprocess trên UI app2 |
| API riêng tư và managed graph | Đạt | Đạt | Generic run/request CRUD trả 404; sửa managed workflow trả 403 |
| Native execution/job không chứa nguồn hoặc credential | Đạt | Đạt | Kiểm tra qua HTTP API với phiên quản trị hiện hành |

Các request kiểm thử được định tuyến tường minh và đối chiếu upstream nginx: app1 `172.18.0.4:13000`, app2 `172.18.0.6:13000`. Khi kiểm tra UI, upstream mặc định được ghim lần lượt vào mỗi node.

Hai run restart: `hysiy243rvv` / execution `400283662352384` và `opwozbq9wkv` / execution `400284142534656`. So sánh hash input embedding xác nhận 32 chunks của batch đã checkpoint không được embedding lại. Qdrant có đúng 80 điểm cho mỗi tài liệu; batch đang dở có thể embedding lại sau crash.

Run hủy sau bản sửa: `sgy4qsgwceh` (app1) và `lm5nlw0ii4a` (app2). Run `cvsks6krqcx` dùng tái hiện lỗi lease cũ được hủy riêng; khóa cũ chỉ được xóa sau khi run/execution đã cancelled. Đây không được tính là ca phục hồi đạt.

## Validation local

- 101 test domain và 12 test workflow native đạt; 4 test external provider opt-in không chạy trong suite local.
- TypeScript 5.6.3: 16 root files trong scope kiểm tra, 0 diagnostics.
- `yarn eslint --fix` trên source/test đã sửa: đạt.
- Build/pack cả hai gói thành công; archive inspector xác nhận đủ client, client-v2, server, locale và externalVersion.

## Phạm vi và giới hạn

- Dùng Qdrant thật trong container riêng và dịch vụ embedding mô phỏng tương thích OpenAI qua HTTP để chủ động gây lỗi/giữ phản hồi. Dịch vụ LiteLLM đã cấu hình không quảng bá model embedding khi gọi `ai:listModels`; chưa chứng minh chất lượng semantic retrieval hoặc model embedding thực của người dùng.
- Reconciliation lease vẫn là 120 giây. Nếu worker chết đúng lúc giữ khóa này, scan có thể chờ lease hết hạn; contention không còn làm node lỗi startup.
- Console UI có cảnh báo đăng ký trùng FlowEngine của stack. Điều hướng Back có một lỗi WebSocket do Back-Forward Cache; kết nối tự thiết lập lại. Không thấy lỗi bundle/modal riêng của hai plugin.
- Cam kết không lưu payload riêng tư đã kiểm tra ở **native execution/job**. HTTP action logger hiện hành của stack vẫn ghi request body của một số API; không thay logger/core trong phạm vi triển khai này.

## Vị trí bằng chứng và rollback

Backup trước triển khai và kết quả kiểm thử: `C:\Users\Gem\nocobase-portal\backup-knowledge-base-20261129` (database.dump, plugin cũ, nginx gốc, routing log, snapshots checkpoint/cancellation/startup).

Trạng thái cuối: hai node healthy, `app:getInfo` trả 200, cả hai plugin enabled và managed workflow enabled. Không còn run active hoặc artifact riêng tư; 13 run kiểm thử gồm 10 succeeded và 3 cancelled. Hai execution lỗi là các lần gây lỗi Qdrant có chủ đích, sau đó đã retry thành công. Từ lần khởi động bản cuối không còn lỗi reconciliation/recording của plugin.

Đã sao lưu fixture tổng hợp vào `synthetic-fixtures-before-cleanup.json`, rồi dọn đúng 11 tài liệu kiểm thử và 10 version, KB/store/database/LLM fixture bằng transaction có kiểm tra identity và trạng thái run. Giữ lại metadata run/request và native history làm audit; không giữ source trong native history. Hai container fixture đã được gỡ, trang kiểm thử đã đóng và route/header kiểm thử đã gỡ. Nginx khôi phục đúng byte/hash trước triển khai: SHA-256 `3BDCAE2DE57794041090471032D7C1A01FA66C02A7DE46C169A0572B6E879F5A`.

Các tệp bằng chứng chính: `runs-final.json`, `api-routing.log`, `retry-results.json`, `restart-checkpoints.json`, `startup-contention.json`, `cancellation-after-late-results.json`, `final-health.json`. Chưa tạo commit.
