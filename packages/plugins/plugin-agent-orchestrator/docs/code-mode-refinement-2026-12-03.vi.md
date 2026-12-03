# Đối chiếu và tinh chỉnh Code Mode — 03/12/2026

Triển khai ban đầu đã đúng kiến trúc cốt lõi: model sinh một chương trình, chương trình gọi nhiều reader qua gateway, xử lý kết quả trung gian trong sandbox và chỉ gửi tóm tắt về model. Tuy nhiên hợp đồng dữ liệu/lỗi chưa đủ rõ cho model thật. Bản tinh chỉnh là `plugin-agent-orchestrator@1.5.0`, `plugin-ai-sandbox@0.5.0`, broker/runtime `0.5.0`; chỉ sửa custom plugins.

## Đối chiếu nguồn chính thức

**Claude Code:** hiện đã có Code Mode thử nghiệm, tắt mặc định. JavaScript có thể kết hợp tool, chạy song song và xử lý đầu ra. Permission rules và PreToolUse vẫn áp dụng cho tool thật; ở auto mode, classifier xét code trước khi chạy, không kiểm từng giá trị được tính động. Trace có execution cha và tool con. Sandbox shell của Claude Code không cô lập toàn bộ JavaScript/MCP/network. Vì vậy plugin áp dụng cách phối hợp tool và trace, giữ gateway kiểm ACL từng call và container riêng cho code. [Tài liệu Claude Code](https://code.claude.com/docs/en/code-mode).

**Cloudflare:** executor, connector và durable runtime là các lớp riêng. Executor chạy code trong worker mới; connector đưa capability vào qua RPC và giữ credentials ngoài guest. SDK mô tả cả input/output type. Runtime durable có approval/pause/replay; replay cần xác định thứ tự, không thể lấy Promise.all áp dụng vô điều kiện cho đoạn có thể pause. Worker đọc dữ liệu của plugin hợp với execution stateless và grant trước chạy: không cần bổ sung replay hoặc trạng thái xuyên execution. [Kiến trúc Code Mode](https://developers.cloudflare.com/agents/tools/codemode/how-it-works/).

API `createCodeTool` stateless loại tool có `needsApproval`; nhánh connector/durable hỗ trợ duyệt riêng. Đây không phải cơ chế tự bỏ approval cho mọi tool. Plugin chỉ tự duyệt reader ASK đã thuộc grant hợp lệ; DENY/ACL vẫn chặn. [Tích hợp AI SDK](https://developers.cloudflare.com/agents/tools/codemode/ai-sdk/).

**Anthropic Programmatic Tool Calling:** là khả năng của Messages API, khác với Claude Code. Code trong container gọi tool và xử lý dữ liệu trước khi trả về model. Tài liệu nhấn mạnh mô tả chính xác cấu trúc trả về vì chương trình phải truy cập dữ liệu theo cấu trúc đó. Lợi ích đến từ giảm lượt model và lượng dữ liệu trung gian; chi phí sinh/chạy code vẫn tồn tại. Plugin áp dụng nguyên tắc này với JavaScript và provider hiện có, không phụ thuộc API hay model riêng của Anthropic. [Tài liệu PTC](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling).

## Điểm đã sửa dựa trên bằng chứng trong plugin

| Vấn đề đã quan sát | Tinh chỉnh |
| --- | --- |
| Model đoán `status=ok`, coi content là object/array, hoặc không biết records là mảng descriptor | Adapter SDK v2 trả page có `rows` là object, count là số, aggregate là mảng object; catalog mô tả kết quả và pagination rõ ràng |
| Model chỉ console.log, execution thành công nhưng result null | Thiếu return thành lỗi có mã và gợi ý sửa; `return null` tường minh vẫn hợp lệ |
| Gateway gộp lỗi thành CODE_MODE_CALL_REJECTED; model dùng regex nhận biết quyền sai | Mã lỗi hữu hạn xuyên app → broker → guest; kiểm args/quyền/giới hạn có mã riêng, không chuyển raw exception |
| Test native aggregate phát hiện gateway snapshot `query` trong khi native reader thực sự kiểm `view` | Dùng đúng `allowManager.query` + ACL `view`; snapshot cả quyền các collection liên quan trong measures/dimensions/orders để phát hiện thay đổi trước delivery |
| Guest catch lỗi; wrapper báo success và chỉ có evidence của call thành công | Host bổ sung callSummary kể cả call thất bại; trace/audit lưu cùng mã; success của execution không đồng nghĩa mọi call thành công |
| Không đủ số đo để tách overhead container | Thêm timing do app/broker đo vào span, không tin timing từ guest |

Nguồn hiện trạng: [test LLM thật trước tinh chỉnh](code-mode-real-llm-validation-2026-12-03.vi.md) và [evidence đã khử thông tin nhạy cảm](code-mode-real-llm-evidence-2026-12-03.json). Các lần thành công trước đó mất khoảng 50,8 s / 178 s toàn hierarchy, nhưng Code Mode chỉ 1,73 s / 1,89 s. Đây không phải phép so sánh cùng model giữa direct và Code Mode; không quy toàn bộ độ chậm cho sandbox.

## Thiết kế được giữ lại

- Một tool ngoài `orchestrator_code`; tối đa ba native reader đã được lọc theo employee/harness. Catalog nhỏ nên đưa trực tiếp schema phù hợp hơn thêm một lượt search/describe. Chỉ xem xét discovery nếu mở catalog lớn hơn sau này.
- Allow một lần theo user, root conversation, đường binding và digest/generation. Adapter tăng từ v1 lên v2 nằm trong fingerprint nên phải Allow lại khi nâng cấp.
- Kiểm quyền/generation/schema từng call, Context riêng cho call song song, native row/field ACL, kiểm lại trước giao kết quả và worker answer. Không cache bỏ kiểm quyền để lấy tốc độ.
- Native `dataSourceQuery`/`dataSourceCounting` dùng `list`; `dataQuery` dùng `allowManager.query`, rồi `applyQueryPermission` kiểm `view` cho collection gốc và relation. Test thực tế bao phủ cả ba reader; adapter không query database lần hai để tái tạo dữ liệu.
- Container networkless/non-root, host giữ credentials; `AsyncFunction` chạy trong guest, không phải ranh giới cô lập. Node trong guest vẫn có process/filesystem của container; không coi nó giống Dynamic Worker của Cloudflare.
- Không replay/fallback tự động, không mở tool ghi hay tự trả lời form. Giữ 20 call/execution, 4 song song, 30 giây và hạn mức bytes hiện tại. Một container xử lý cả batch, không tạo container cho từng tool.
- Không thêm warm pool lúc này: chưa có bằng chứng nó là nút thắt chính của LLM thật, và reuse cần thiết kế reset/isolation riêng. Chọn direct/native parallel cho ít call nhỏ; Code Mode cho phân trang, vòng lặp, phụ thuộc có thể xử lý bằng code và dữ liệu cần tổng hợp trước khi đưa vào LLM.

## Kiểm chứng

Đã pass **113 test khác nhau**: adapter/authority 12; hierarchy và Code Mode integration 25; routing validation 12; sandbox server/transport 26; runner/container thật 18; UI consent 3; UI native auto-approval 17. Test server chạy tuần tự, PostgreSQL riêng `codex-code-mode-review-db`; container runtime cuối cùng dùng image `0.5.0` build từ Dockerfile chuẩn. Các test runner ban đầu dùng image kiểm thử có cùng code trên base 0.4.0 trong khi chờ build đầy đủ, sau đó đã chạy lại toàn bộ 18 ca trên 0.5.0, không skip.

Test bao phủ native query/count/aggregate với row/field ACL, collection bị cấm, mã lỗi guest/audit, snapshot `view` và relation permissions, late delivery, revoke, audit failure, schema sai, tool giả mạo, thiếu return, network/token isolation và cleanup. Unit test UI không thay thế test browser trên app1/app2. Fixture có cảnh báo Loop Control chưa cấu hình và React act/deprecation có sẵn; các test vẫn pass.

ESLint `--fix`, kiểm TypeScript 15 file, build hai plugin với `--no-dts`, build hai Docker image và `npm pack` đều thành công. Đã kiểm bundle client v1/v2, server, locale, externalVersion và archive có code mới. Kiểm giao thức cho thấy 15 mã lỗi khớp giữa gateway, transport và runtime. Orchestrator còn cảnh báo declaration shim chưa có generated `index.d.ts` khi build `--no-dts`; không coi đây là bản phát hành TypeScript SDK đầy đủ.

Benchmark mới dùng cùng hierarchy, provider xác định, một reader, 60 hàng/3 trang, tổng kiểm chứng 1830; 10 mẫu mỗi chế độ. `durationMs` đo từ HTTP send đến response, **không gồm assertion hậu kiểm**, khác artifact benchmark 1.4.0 trước đó.

| Chế độ | Worker model calls | Tool-result bytes vào worker | Median | p95 |
| --- | ---: | ---: | ---: | ---: |
| Direct tuần tự | 4 | 22.619 | 952,5 ms | 1.074,6 ms |
| Native parallel | 2 | 22.628 | 782,0 ms | 841,6 ms |
| Code Mode | 2 | 994 | 2.498,8 ms | 2.900,8 ms |

Code Mode giảm **95,6% tool-result bytes** so với direct, giữ kết quả đúng và trace riêng cho ba call ASK qua cùng grant. Nó vẫn chậm hơn khi provider không tốn thời gian suy luận. Không suy ra token, chi phí, mức cải thiện trên model thật hoặc tốc độ 1.5.0 so với 1.4.0 từ các phép đo khác điều kiện.

Median Code Mode: `containerCreateMs=198,2`, `containerRunMs=742,9`, `containerCleanupMs=141,9`, `runnerRoundTripMs=1.186`, `firstCallMs=666`. Lệnh create chỉ là một phần khởi động; run bao gồm start/Node/RPC/tools/code. Round trip bao các pha container; không cộng các median chồng lấn. Số đo mới giúp phân biệt overhead này với LLM/hierarchy thay vì quy toàn bộ thời gian cho cold start.

Dữ liệu: [30 mẫu benchmark](code-mode-benchmark-v1.5-2026-12-03.json), [SHA-256 của tarball và ID Docker image](code-mode-refinement-artifacts-2026-12-03.json). Chưa deploy 1.5.0/0.5.0 lên app1/app2 và chưa chạy lại LLM thật với bản mới. Không coi provider xác định trong integration test là LLM thật.

## Vận hành

Hợp đồng SDK v2 và hướng dẫn nâng cấp/rollback nằm trong [code-mode-operations.vi.md](code-mode-operations.vi.md). Cập nhật đồng bộ hai plugin và hai image; generated code cũ dùng `.content` phải chuyển sang `.rows`/giá trị đã giải mã. Không đổi schema database trong lần tinh chỉnh này. Source core và base plugins chỉ được đọc để xác minh hợp đồng.
