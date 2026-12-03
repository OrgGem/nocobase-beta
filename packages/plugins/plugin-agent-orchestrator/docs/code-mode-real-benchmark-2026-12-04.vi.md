# Benchmark direct, parallel và Code Mode — 04/12/2026

Trạng thái: **chưa hoàn tất 12 lượt dự kiến vì upstream LLM gián đoạn**. Đã thực hiện 7 lượt trên Agent Orchestrator 1.5.4: 5 lượt trả lời hoàn tất, 1 lượt chạm deadline client và 1 lượt được hủy khi upstream trả 503 liên tục. Năm lượt còn lại chưa chạy. Fixture và khóa thử đã được dọn; không còn benchmark chạy nền.

Phát hiện chính: thời gian lớn nằm ở LLM/gateway và retry. Tạo container chỉ khoảng 90 ms trong hai lượt Code Mode hoàn tất trên 1.5.4. Code Mode giảm số lượt model và dung lượng request ở worker, nhưng chưa có đủ mẫu cân bằng để kết luận tốc độ hoặc chi phí thực tế tốt hơn bao nhiêu.

## Kết quả trên cùng bản 1.5.4

Core 2.2.52; sandbox runner/runtime 0.5.0. Cả hai node có cùng server/shared tree SHA-256 `8cb06de016026bfd0f5333a5ff6d264409704bc78342957401aa45c2e6fb6d16`. Các lượt hoàn tất trong bảng đều giữ nguyên deployment trong suốt lượt đo. Một đợt rolling restart xen giữa các lượt được ghi riêng; phiên bản và tree hash sau restart vẫn khớp.

**Median dưới đây chỉ tính các lượt trả lời hoàn tất, kể cả câu trả lời sai.** Các lượt không hoàn tất được báo riêng, không bị biến thành thời gian thành công hoặc bỏ khỏi số lần thử.

| Mode | Hoàn tất / đã thử | Median thời gian | Khoảng thời gian hoàn tất | Đúng / hoàn tất | Lượt không hoàn tất |
| --- | ---: | ---: | ---: | ---: | --- |
| Direct | 1/2 | 177,4 s | 177,4 s | 1/1 | 1 lượt chạm ngưỡng client 600 s |
| Parallel | 2/2 | 110,1 s | 55,3–164,8 s | 1/2 | Không |
| Code Mode | 2/3 | 96,1 s | 47,9–144,4 s | 2/2 | 1 lượt hủy sau 346,3 s vì upstream 503 |

Không dùng bảng này để tuyên bố Code Mode nhanh hơn parallel một tỷ lệ cố định: số mẫu ít, chưa cân bằng và latency provider biến động rất lớn. Các lượt direct không có lỗi gateway trong đợt chính chưa có mẫu nào hoàn tất để tạo baseline sạch.

| Index | Node | Mode | Thời gian | Kết quả | Lỗi gateway |
| --- | --- | --- | ---: | --- | --- |
| 18 | app1 | Direct | 177,431 s | Đúng | 1 × 504, 105,290 s |
| 19 | app2 | Parallel | 55,326 s | Đúng | Không |
| 20 | app1 | Code Mode | 47,876 s | Đúng | Không |
| 21 | app2 | Direct | Chờ tới ngưỡng 600 s | Không có câu trả lời hoàn tất | 7 request lỗi; gồm 504 và 500 |
| 22 | app1 | Parallel | 164,821 s | Sai tổng C và maxAmount | 1 × 504, 105,281 s |
| 23 | app2 | Code Mode | 144,352 s | Đúng | Không |
| 24 | app1 | Code Mode | 346,258 s tới khi hủy | Không có câu trả lời hoàn tất | 1 × 500 và 13 × 503 |

Ở index 21, lỗi thu trace của một hội thoại con khiến transport timing chính xác không được lưu. Ngưỡng 600 s là deadline đã cấu hình và quan sát từ lượt chờ, không phải latency chính xác dùng để tính median. Script đã được bổ sung lưu transport trước bước thu trace để giữ được phép đo khi một child conversation không còn truy cập được. Index 24 có transport timing được lưu, nhưng bị chủ động hủy nên cũng không phải latency hoàn thành.

Index 22 đọc đúng đủ 60 dòng với đúng tham số. LLM trả `total=2846`, `C=933`, `maxAmount=96`, trong khi dữ liệu tool cho `2943`, `1030`, `97`. Sai số nằm ở bước tổng hợp câu trả lời. Hai lượt Code Mode hoàn tất tính trong JavaScript và đều khớp chuẩn.

## Token và dung lượng đưa qua model

Median theo các lượt hoàn tất, cộng cả root/specialist/worker:

| Mode | Input token đã ghi nhận | Output token đã ghi nhận | Cached input đã ghi nhận | Response có input=0 / tổng response |
| --- | ---: | ---: | ---: | ---: |
| Direct | 295 848 | 2 246 | 228 352 | 4/8 |
| Parallel | 161 512 | 1 924 | 115 648 | 5/12 |
| Code Mode | 163 698,5 | 2 380 | 109 312 | 4/12 |

**13/32 response của năm lượt hoàn tất báo input token bằng 0 dù request không rỗng.** Đã đối chiếu native ledger và gateway; không được cộng cached input thêm một lần vào input. Số token này chưa đủ tin cậy để kết luận billable usage hoặc mức tiết kiệm tiền. Token của các lượt không hoàn tất cũng không có coverage đầy đủ và không được trộn vào median trên.

Đối chiếu payload đã ghi tại gateway cho các request thành công của worker:

| Mode | Lượt model ở worker / toàn hierarchy | Median tổng bytes messages + tool schema của worker | Bytes kết quả tool lưu trong hội thoại |
| --- | ---: | ---: | ---: |
| Direct | 4 / 8 | 52 423 | 10 690 |
| Parallel | 2 / 6 | 26 227,5 | 10 690 |
| Code Mode | 2 / 6 | 10 199 | 867 |

Code Mode giảm khoảng 61% payload worker so với parallel trong các mẫu này; đây là bytes JSON được ghi nhận, **không phải token hoặc toàn bộ bytes trên wire**. Chỉ cộng request thành công có đối chiếu response ID, không gán các retry chưa có employee identity vào worker. Cột kết quả tool là serialized persisted content: native có envelope/string khác object của Code Mode nên không dùng nó thay cho phép đo token.

## Phần nào còn chậm

1. **Upstream và retry là ưu tiên đầu tiên.** Các timeout thường mất 105–109 s. Index 24 chuyển từ một lỗi 500 kéo dài 105 s sang 13 lỗi 503 liên tiếp. App1/app2, sandbox và container LiteLLM vẫn healthy; health container không bảo đảm model backend đang phục vụ được.
2. **Request thành công cũng có latency lớn.** Ở index 23, request đầu của worker mất 72,375 s (first-token 72,350 s), request đầu của root mất 42,307 s. Không có lỗi gateway. Đồng hồ này bao gồm queue/network/provider, chưa tách được inference thuần.
3. **Timeout delegation và kết thúc request upstream không trùng nhau.** Index 21 có span delegation kết thúc sau khoảng 300 s, trong khi request gateway cũ kết thúc sau đó và root đã phát lượt tiếp. Source có truyền AbortSignal vào `agent.invoke` và dùng `Promise.race` trong `withAbort`; dữ liệu hiện tại chưa chỉ ra lớp cụ thể làm cancellation không dừng upstream ngay. Cần kiểm tra retry/cancellation xuyên suốt SDK → gateway → backend và áp ngân sách thời gian tổng cho root để tránh lặp delegation sau timeout.
4. **Root/specialist vẫn tốn bốn lượt model.** Root được quảng bá 32 tool, specialist 2 tool, worker 1 tool. Nên xem xét giới hạn tool của root cho tác vụ đã có tuyến đọc xác định và giảm những lượt chỉ chuyển tiếp kết quả qua extension của plugin. Đây là hướng tinh chỉnh, chưa được triển khai trong benchmark.
5. **Sandbox không phải phần chi phối trong mẫu đã đo.** Hai lượt Code Mode hoàn tất có container-create 89,5/91,5 ms; runner round-trip 1,362/1,579 s; native wrapper tool 1,821/2,518 s. Ba reader qua Code Mode chiếm 0,869/0,947 s wall time, so với 0,202–0,305 s ở native. Bridge/kiểm quyền/trace có overhead thực, nhưng nhỏ hơn độ trễ model và retry. Chưa có instrumentation để tách riêng DB, ACL và RPC trong từng reader.

Trong năm lượt hoàn tất, khoảng thời gian request nằm trong gateway chiếm 88–96% end-to-end. Phần ngoài gateway và worker tool còn khoảng 3,9–8,2 s, bao gồm harness/persistence/transport. Không suy diễn toàn bộ phần dư này thành một lỗi cụ thể của plugin.

Thứ tự xử lý phù hợp: khôi phục độ ổn định upstream và giới hạn retry/deadline; sửa coverage token; sau đó benchmark lại đủ mẫu trước khi quyết định tối ưu root routing hoặc bridge. Chưa có bằng chứng cần ưu tiên prewarm container trong điều kiện engine/image đã sẵn có của phép đo này.

## Tính toàn vẹn, quyền và dọn dẹp

- Đã đối chiếu chính xác 32 response ID của năm lượt hoàn tất với gateway, 15 query với tham số chuẩn và dữ liệu thực trả về.
- Sáu tool call trong hai execution Code Mode hoàn tất đều có `permission=ASK`, `approvalSource=code-mode-grant`, authority/generation, argument/result digest và thời gian bắt đầu/kết thúc. Allow được cấp một lần trước đồng hồ đo; kiểm quyền từng call vẫn giữ nguyên. Benchmark này xác minh đường chạy thành công và trace, không thay thế bộ test ACL từ chối.
- Bảy lượt hoàn tất trên 1.5.2/1.5.3 được giữ riêng làm thăm dò. Bốn lượt bị restart ngắt và một request bị giới hạn hội thoại đồng thời từ chối không được trộn vào bảng chính.
- Đã thu hồi grant của 19 hội thoại; tắt employee/binding thử; xóa API key, role/membership và collection tổng hợp. Key cũ trả 401 trên cả hai node; file token tạm đã xóa.
- Kiểm tra cuối lúc **02:32:33 ngày 04/12/2026, Asia/Bangkok**: readiness, liveness và `app:getInfo` đều 200 trên app1/app2; hai node và sandbox healthy.
- Bốn script benchmark đã qua ESLint và kiểm tra cú pháp Node. Kiểm chứng dữ liệu, tổng các pha thời gian, model, query arguments, trace quyền và cleanup đều đạt. Không sửa core hay triển khai production code trong tác vụ này.

Chứng cứ: [analysis.json](benchmarks/2026-12-04-real-llm/analysis.json), [gateway.json](benchmarks/2026-12-04-real-llm/gateway.json), [verification.json](benchmarks/2026-12-04-real-llm/verification.json), [outcomes.json](benchmarks/2026-12-04-real-llm/outcomes.json), [cleanup.json](benchmarks/2026-12-04-real-llm/cleanup.json), [health.json](benchmarks/2026-12-04-real-llm/health.json).

## Thiết kế phép đo

- Đích: `nocobase-portal-app1-1` và `nocobase-portal-app2-1`; gọi Backend API trực tiếp trong container, không đo trình duyệt hoặc reverse proxy.
- Cùng LLM thật: `codex-minipod`, cùng cấu hình service cho root, specialist và worker. Không thay khóa, tham số sampling hoặc cấu hình cache của provider.
- Cùng hierarchy root → specialist → worker. Root và specialist chỉ chuyển yêu cầu rồi chuyển tiếp kết quả; chi phí của hai tầng này được tính vào end-to-end.
- Cùng bộ dữ liệu tổng hợp 60 dòng, cùng ba truy vấn: offsets 0/20/40, limit 20, sort id, fields id/amount/category, filter rỗng, không appends. Chỉ dẫn chiến lược thực thi khác nhau giữa ba mode.
- Direct: ba native tool calls ở ba lượt model riêng. Parallel: ba native tool calls trong cùng một lượt model. Code Mode: một `orchestrator_code`, gọi ba reader bằng `Promise.all`, tổng hợp trong JavaScript.
- Mỗi lượt có hội thoại mới. Các request benchmark chạy tuần tự; thứ tự mode/node luân phiên. Không có thống kê p95 hoặc kiểm định ý nghĩa từ số mẫu nhỏ này.
- Thiết lập fixture, tạo hội thoại và thao tác Allow một lần nằm ngoài đồng hồ đo. Đồng hồ bắt đầu ngay trước request `sendMessages` và kết thúc khi response body đóng.
- Không sửa core, không triển khai hoặc restart node trong tác vụ benchmark này.

Kết quả chuẩn, được tính độc lập từ dữ liệu fixture:

```json
{"rowCount":60,"total":2943,"byCategory":{"A":932,"B":981,"C":1030},"maxAmount":97}
```

Role dùng để đo chỉ được đọc collection thử nghiệm và ba trường nêu trên. Field `secret` tổng hợp không được cấp quyền. Code Mode dùng policy `ASK` và grant theo hội thoại; mỗi tool call phải có trace quyền riêng. Không tắt kiểm quyền để tăng tốc.

## Tiêu chí và nguồn chứng cứ

1. **Thời gian:** đồng hồ HTTP, trace hierarchy, timestamps native tool và ledger Code Mode. Union các khoảng thời gian được dùng cho batch song song; không cộng các khoảng chồng lấp như thời gian thực.
2. **LLM/gateway:** đối chiếu response ID đã hash với `LiteLLM_SpendLogs`, chỉ đọc các request của fixture. Các request thất bại không có response ID được ghép bằng khoảng thời gian của lượt đo tuần tự và dấu hiệu fixture duy nhất.
3. **Token:** số provider báo và native usage ledger; tách input/output/cached input. Có request không rỗng nhưng provider báo input bằng 0, vì vậy đây là token *đã ghi nhận*, không phải chi phí thực tế đã được kiểm chứng. Không diễn giải 0 là miễn phí và không ước lượng token bằng số ký tự để bù.
4. **Độ chính xác:** so sánh đủ sáu giá trị tổng hợp với chuẩn; JSON-only được ghi riêng. Với native tools, giải mã dữ liệu tool độc lập để phân biệt lỗi đọc với lỗi tính toán của LLM.
5. **Chiến lược:** kiểm tra số tool call trong mỗi model turn và khoảng timestamp thực, không chỉ dựa vào prompt hoặc cờ `parallel_tool_calls` của response.
6. **Công bằng dữ liệu:** đối chiếu SHA-256 của tham số từng tool với ba query chuẩn. Với Code Mode dùng `argsDigest` từ ledger, không lấy raw arguments trái với thiết kế trace.
7. **Ổn định triển khai:** ghi phiên bản plugin/core, hash đệ quy `dist/server` và `dist/shared`, image/container ID, StartedAt và health trước/sau lượt đo. Một hash entrypoint `dist/server/index.js` riêng lẻ không đủ chứng minh hai bản giống nhau.

Chỉ các index được khai báo cho đợt chính, không restart trong lượt đo, cùng phiên bản/hash server/core với baseline mới được đưa vào bảng chính. Lượt bị ngắt, bị từ chối trước LLM hoặc chạy phiên bản khác được giữ làm chứng cứ vận hành riêng. Lỗi trả lời và lỗi upstream trong một lượt hợp lệ vẫn được báo, không bỏ để làm đẹp kết quả.

Các khoảng `rootOutsideDelegation`, `specialistOutsideWorker`, `workerOutsideTools` bao gồm model, queue/network và overhead harness/persistence. Chúng không phải đồng hồ inference thuần. `containerCreateMs` chỉ đo tạo container trên engine/image đã sẵn có, không đo tải image hoặc khởi động lại toàn bộ sandbox engine.

## Cách chạy và dữ liệu

Các script nằm trong `../scripts/`:

- `benchmark-real-code-mode.cjs`: fixture, baseline, từng lượt, thu trace và cleanup.
- `benchmark-api.cjs`: transport dùng CLI login đã có, đưa token qua stdin khi gọi Docker.
- `collect-real-code-mode-gateway.cjs`: truy vấn gateway read-only; không lấy khóa, headers, prompt hoặc response text.
- `analyze-real-code-mode.cjs`: tính chỉ số và tách cohort chính.

Thư mục dữ liệu mặc định là `%TEMP%/code-mode-real-bench-20261204`; có thể đặt `CODE_MODE_BENCH_DIR`. Bộ script này dành cho deployment và fixture có tên cụ thể trong báo cáo, không phải bộ load test tổng quát. `setup` chỉ dùng khi chưa có fixture; khi tiếp tục một fixture còn hoạt động dùng manifest hiện có, không tạo lại. Đợt này đã cleanup: không chạy tiếp bằng reader key cũ. Để đo lại cần fixture/prefix mới, khai báo `primaryComparisonIndices` và xóa nguyên nhân dừng chỉ sau khi upstream phục hồi.

```powershell
node packages/plugins/plugin-agent-orchestrator/scripts/benchmark-real-code-mode.cjs baseline
node packages/plugins/plugin-agent-orchestrator/scripts/benchmark-real-code-mode.cjs run <index>
node packages/plugins/plugin-agent-orchestrator/scripts/collect-real-code-mode-gateway.cjs
node packages/plugins/plugin-agent-orchestrator/scripts/analyze-real-code-mode.cjs
node packages/plugins/plugin-agent-orchestrator/scripts/benchmark-real-code-mode.cjs cleanup
```

Sau đo: thu hồi grant của các hội thoại fixture; tắt employee/binding thử; xóa API key, role/membership và collection tổng hợp; kiểm tra key cũ bị từ chối trên cả hai node. Giữ audit/trace để kiểm chứng. Không đưa file token vào báo cáo hoặc git.

## Các lượt thăm dò trước 1.5.4

Các con số dưới đây thuộc bảy lượt hoàn tất trên 1.5.2/1.5.3, không nằm trong median của đợt chính phía trên. Chúng được giữ để đối chiếu hiện tượng, không dùng bổ sung cho các ô còn thiếu của ma trận 1.5.4.

- Hai lượt Code Mode hoàn tất có container-create khoảng 66–120 ms, wrapper tool khoảng 2,5–3,6 giây; tổng request khoảng 97–106 giây. Khởi tạo container không giải thích phần lớn thời gian chờ trong các lượt này.
- Có bốn request upstream lỗi 504, mỗi lần khoảng 105–108 giây, trong hai lượt direct thăm dò. Đây là độ trễ gateway/upstream, không phải tool đọc dữ liệu.
- Direct dùng bốn lượt model ở worker; parallel và Code Mode dùng hai. Cả ba còn bốn lượt model ở root/specialist trong các lượt hoàn tất quan sát được.
- Đã thấy câu trả lời native sai tổng dù cả ba query đúng và dữ liệu tool đủ 60 dòng. Phải báo độ chính xác song song với tốc độ.
- Có request bị core từ chối vì giới hạn hội thoại đồng thời theo tài khoản, trước khi gọi LLM. Không tính 258 ms của request bị từ chối này như thời gian hoàn thành tác vụ.

Chưa đủ mẫu cùng phiên bản trên cả hai node để kết luận mode nào nhanh nhất hoặc tiết kiệm token thực tế bao nhiêu.
