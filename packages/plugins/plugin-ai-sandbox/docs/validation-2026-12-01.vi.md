# AI Sandbox 0.2.1 — kiểm tra triển khai ngày 2026-12-01

> Cập nhật sau triển khai: đã tái hiện và sửa nguyên nhân HTTP 400 tại Nginx, xác minh browser/backend trên cả hai node. Xem [báo cáo sửa SSE/keepalive](../../../../docker/production-ha/http400-sse-connection-fix-2026-12-01.vi.md). Workflow hiện hành là revision `400651897012224`, giữ cùng key/tool; kết quả chỉ còn tổng và số lượng, đã bỏ thông tin chẩn đoán theo yêu cầu người dùng. Nội dung dưới đây giữ bằng chứng của giai đoạn triển khai ban đầu.

## Thay đổi và môi trường

- NocoBase 2.2.52, portal `https://portal.gems.id.vn`, hai node `app1` và `app2`.
- Sửa lỗi `ERR_INVALID_URL` của `aiSandbox:asset`: dựng URL từ protocol/host của request, không dùng accessor `origin` lấy từ header Origin trong runtime hiện tại.
- Triển khai plugin 0.2.1 vào shared plugin storage và khởi động lại lần lượt hai application node. Giữ bản cũ tại `storage/backups/plugin-ai-sandbox-before-0.2.1`.
- Runner 0.2.1 và Docker engine riêng đều healthy. Runtime image giữ phiên bản 0.2.0. Broker dùng client TLS, engine network nội bộ, không mount Docker socket của host hay dữ liệu NocoBase.
- URL/token được nạp từ private env file cho cả hai application node. Không lưu token trong repository, trình duyệt hoặc workflow.
- Đây là daemon riêng trên Docker Desktop, không phải máy chủ vật lý riêng hay microVM.

## Kiểm tra tự động

| Phạm vi | Kết quả |
| --- | --- |
| Protocol, native tool, runner client, workflow instruction, asset HTTP, Skill Hub client | 18/18 pass, chạy tuần tự |
| MicroPython trong Chrome: input/output/file, network isolation, timeout/cancel, interpreter reset | 4/4 pass |
| Runner và container thật trên isolated engine: Python, Node.js, Office/PDF/chart, auth, concurrency, timeout, cleanup, Skill Hub package/files | 14/14 pass, không skip |
| ESLint trên hai file TypeScript thay đổi | Pass |
| TypeScript theo workspace contracts | Pass, 22 file source/test |
| Build client, client-v2, server và kiểm tra artifact/tarball | Pass |

Bộ test HTTP mới được chạy trước bản sửa: cả ba trường hợp Origin vắng mặt, `null`, hoặc origin khác đều thất bại; sau sửa cả ba pass. Kiểm tra live frame/worker/WASM trả HTTP 200 với Origin `null` và đúng MIME.

## End-to-end trên box chat thật

Nhân viên **Atlas**, model **Codex-Minipod**, native AI Chat block tại `/admin/m3z5taiyit9`. Giữ mặc định **Ask**, phê duyệt từng lời gọi trong UI.

### Browser

Atlas gọi `sandbox_run_python_browser` với input `[10,20,30]`, chạy MicroPython thật và tiếp tục trả lời sau khi nhận tool result.

- executionId: `2b43da30431ac45c6a2aca774d50e8aa`.
- result: `{"runtime":"browser","total":60}`.
- stdout: `Sandbox browser OK`.
- Tải `sandbox-browser.csv` qua nút Download, đối chiếu nội dung `total\n60` trên filesystem.
- `aiToolMessages`: status `success`, invokeStatus `confirmed`.

File browser chỉ tồn tại trong tab đến khi tải lại/đóng tab hoặc bị loại khỏi lịch sử 5 lần chạy; bản đã download vẫn còn trên máy.

### Backend qua workflow AI Employee

Đã tạo, bật và gắn vào **Atlas → Tools → Custom tools** workflow [AI Sandbox - Backend Python](https://portal.gems.id.vn/admin/settings/workflow/workflows/400635973337088).

- Workflow ID `400635973337088`, key `e5egecy889w`, native tool `workflowCaller-e5egecy889w`.
- Trigger `ai-employee`, tham số string bắt buộc `values_json`.
- Node `ai-sandbox` ID `400636082388992`, Python, timeout 30000 ms.
- Argument `values_json` dùng variable picker, lưu đúng `{{$context.values_json}}`.
- Mã cố định dùng `json.loads` và pandas để tính tổng/số lượng. AI truyền dữ liệu, không thay mã node.
- Atlas thực sự gọi tool với `values_json="[10,20,30]"`.
- Execution `400636392898560` và job `6702981294589952` đều status `1` (thành công).
- Job result: `{"ok":true,"result":{"total":60,"count":3,"runtime":"backend-python","pandas":"2.2.3"},"stdout":"","stderr":"","files":[]}`.
- Tool status `success`, invokeStatus `confirmed`; Atlas lưu câu trả lời đúng bốn trường kết quả, conversation trở về `idle`.

**Lỗi UI phát hiện trước khi bổ sung override:** lượt đầu giữ chữ “thinking” dù server đã hoàn tất. Sau khi tải lại trang và mở lại conversation, UI hiển thị tên workflow cùng câu trả lời đã lưu. Đã loại trừ khả năng chỉ do metadata công cụ cũ: lượt thứ hai sau reload, với `[7,11,13]`, vẫn gặp cùng hiện tượng.

Lượt thứ hai thực sự chạy runner và Atlas lưu message `6704360222363648`: `total=31`, `count=3`, `runtime=backend-python`, `pandas=2.2.3`. Request `aiConversations:resumeToolCall` trả 200 sau khoảng 3,8 giây; nginx ghi response đã hoàn tất, console nhận `stream_end`, nhưng UI vẫn giữ placeholder “thinking”. Không có request `getMessages` sau resume trong log hai app node; mở lại trang lấy được câu trả lời đã lưu.

Điều tra tiếp tìm được request `POST aiConversations:getMessages` trả 400 ở proxy, trước log xử lý action của app. Đã thêm override trong custom **Agent Orchestrator 1.3.5**: phục hồi một lần bằng GET cho lỗi đọc message dạng này, không chạy lại tool/LLM. Không sửa core/base plugin. E2E bản cuối: browser `[4,8,12]` trả 24; backend `[8,16,32]` trả 56 và `[11,22,44]` trả 77, câu trả lời tự xuất hiện không reload. Xem [bằng chứng, giới hạn và test override](../../plugin-agent-orchestrator/docs/chat-refresh-override-2026-12-01.vi.md). Nguồn phát sinh HTTP 400 ở hạ tầng chưa được xác định tận gốc.

Ngoài workflow chat, đã gọi runner client thật từ app1 (Python) và app2 (Node.js), cùng trả tổng 30. HTTP runner tạo được CSV bằng pandas và XLSX bằng ExcelJS; request thiếu token trả 401. `/v1/skill` được kiểm tra bằng suite container thật; chưa coi đây là kiểm thử một conversation Skill Hub riêng.

## Cách dùng tiếp

- Tính toán nhẹ ngay trong chat: yêu cầu Atlas dùng **Run Python in browser**, duyệt code, bấm Run, xem **Browser results** và tải file.
- Python/pandas backend: yêu cầu Atlas dùng **AI Sandbox - Backend Python**, cung cấp danh sách số; duyệt lời gọi workflow. Ví dụ: “Dùng AI Sandbox - Backend Python tính tổng [10,20,30]”. Agent Orchestrator 1.3.5 bổ sung phục hồi lỗi đọc message sau tool; các lượt E2E cuối đã tự hiển thị kết quả.
- Nghiệp vụ backend khác: cấu hình workflow AI Employee với node AI Sandbox và tham số phù hợp, rồi thêm workflow đó vào Custom tools của nhân viên cần sử dụng. File backend cần bước storage riêng nếu muốn giữ lâu dài.
- [Hướng dẫn vận hành runner](../../../../docker/production-ha/ai-sandbox/README.md) ghi lại cách nạp image, env file, rolling restart và kiểm tra thực thi.
