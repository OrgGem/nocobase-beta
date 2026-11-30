# Khôi phục câu trả lời sau tool trong native chat

Custom plugin: `plugin-agent-orchestrator` 1.3.5. Host kiểm thử: NocoBase 2.2.52, hai app node HA tại `portal.gems.id.vn`.

## Bằng chứng và phạm vi

Atlas đã chạy thành công workflow AI Sandbox, backend đã lưu câu trả lời và gửi `stream_end`, nhưng UI đôi lúc giữ “Atlas is thinking…”. Log nginx của lượt `[5,10,20]` ghi `POST aiConversations:getMessages` trả 400, `$body_bytes_sent=5`; chưa xác minh payload body thực tế. Không có request tương ứng trong log xử lý action của app. Các lượt đọc `unreadCounts` cũng có lỗi 400 gián đoạn. Chưa xác định thành phần hạ tầng nào phát sinh 400.

Thử đóng reader tại `stream_end` không giải quyết ổn định. Cách đó đã được loại bỏ khỏi bản cuối.

Override nằm trong Axios interceptor của provider có sẵn, được đăng ký từ cả client v1 và client v2. Khi **chỉ** request POST `aiConversations:getMessages` nhận 400 với body dạng chuỗi, thử lại **một lần bằng GET**, giữ nguyên query, auth/role/app headers và AbortSignal, bỏ body cùng các header mô tả body. Native chat nhận response và tự cập nhật message như bình thường.

- Không gọi lại tool, workflow, runner hoặc LLM; không tự phê duyệt tool.
- Không sửa core/base plugin, prototype, DOM hoặc chat store.
- Không retry lỗi 401/403, lỗi validation JSON, request bị hủy hay GET đã thất bại.
- Giữ hành vi thông báo lỗi sẵn có; chỉ bỏ thông báo của lần POST đang được phục hồi. Lỗi cuối vẫn được chuyển cho native handler.
- Provider unmount sẽ gỡ interceptor.
- `unreadCounts` không thuộc phạm vi bản sửa này.

## Xác minh

Test hồi quy kiểm tra GET fallback, query/AbortSignal, cleanup, không chạy lại tool, không retry lỗi quyền/validation, và không lặp vô hạn khi GET cũng lỗi. Các test duyệt tool hiện có được chạy cùng suite.

Đã đạt **17/17 test** trong `session-auto-approval.test.tsx`, ESLint, typecheck riêng hai file thay đổi (0 diagnostics), build client v1/v2 và server, pack `plugin-agent-orchestrator-1.3.5.tgz`. Kiểm tra archive đủ các runtime artifact; có cảnh báo declaration do build `--no-dts`, không coi gói này là gói SDK TypeScript.

Đã triển khai trên hai node `nocobase-portal-app1-1` / `nocobase-portal-app2-1`, rolling restart và kiểm tra healthy. Giữ backup bản 1.3.4 ở `/app/nocobase/storage/backups/plugin-agent-orchestrator-before-1.3.5`.

E2E native AI Chat block `/admin/m3z5taiyit9`, Atlas / Codex-Minipod, session `51e1d55e-3892-4454-a64b-e50dd82acb9f`, vẫn duyệt từng tool:

| Đường | Input | Kết quả tự xuất hiện, không reload |
| --- | --- | --- |
| Backend workflow | `[8,16,32]` | total 56, count 3, backend-python, pandas 2.2.3 |
| Browser MicroPython | `[4,8,12]` | total 24, browser |
| Backend workflow | `[11,22,44]` | total 77, count 3, backend-python, pandas 2.2.3 |

Backend executions tương ứng `400641742733312` và `400642235564032`, status 1; mỗi input đúng một execution. Message cuối 77 được lưu với ID `6714691212548096`; message browser 24 là `6714496240326656`.

Một lượt `[9,18,36]` ở giữa bị ngắt bởi app node restart ngoài lần rolling deployment của bản sửa: nginx ghi `upstream prematurely closed connection`, UI hiện `network error`. Tool đã chạy thành công (execution `400641845493760`, total 63), LLM chưa lưu câu trả lời. Không tự chạy lại lời gọi này. Đây là giới hạn khi node chết giữa stream, không phải kết quả đạt của E2E.

Các lượt E2E cuối không phát sinh lại 400 ở `getMessages`; nhánh 400 → GET được xác minh bằng test Axios có response lỗi mô phỏng, không tuyên bố đã quan sát nhánh fallback trên production. Hai client entry được kiểm tra đăng ký bằng test; UI thật kiểm tra trên native chat block nêu trên. Không sửa upstream hoặc cấu hình nginx để tạo lỗi giả.

## Gỡ workaround

Khi hạ tầng hoặc upstream đã sửa lỗi đọc kết quả, kiểm thử nhiều lượt tool liên tiếp trên cả app node, rồi bỏ riêng nhánh fallback và predicate trong `AutoApprovalBridge.tsx`. Không cần đổi schema hay migration.

## Nguyên nhân hạ tầng đã được sửa

Lượt điều tra sau đã tái hiện lỗi Connection close/keep-alive trên upstream pool và sửa Nginx. Cấu hình cũ lỗi 20/20, cấu hình mới đạt 100/100 cặp SSE/POST không retry. Browser và backend đã chạy trên cả app1/app2; không kích hoạt GET fallback. Fallback vẫn được giữ để phòng thủ, không coi là bản sửa nguyên nhân. Xem [bằng chứng sửa HTTP 400](../../../../docker/production-ha/http400-sse-connection-fix-2026-12-01.vi.md), bao gồm giới hạn về câu trả lời đầu của model ở một lượt browser.
