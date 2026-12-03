# Code Mode cho Agent Orchestrator

Ngày nghiên cứu: 2026-12-03. Trạng thái: đề xuất thiết kế, chưa triển khai hoặc benchmark.
Đối chiếu working tree của `main`, HEAD `09c8cffac0`, manifest orchestrator `1.3.5`. Kết luận về repo dựa trên source, không phải xác nhận tính năng đã chạy trên Docker đích.

**Cập nhật yêu cầu:** [Kế hoạch triển khai](./code-mode-implementation-plan.vi.md) thay thế đề xuất ban đầu “chỉ ALLOW, chưa ASK” bên dưới bằng consent Code Mode một lần theo conversation/scope. Reader ASK đủ điều kiện được tự approve sau consent; ACL, deny và kiểm tra từng tool vẫn giữ nguyên. Phần còn lại của tài liệu này lưu lại căn cứ nghiên cứu.

**Quyết định đề xuất**

Thêm Code Mode vào worker đọc dữ liệu của managed hierarchy trước: LLM gọi một tool `orchestrator_code`, code chạy trong sandbox riêng và gọi các tool backend đã được cấp quyền qua một cầu nối do server kiểm soát. Giữ runtime AI Employee/LangGraph hiện có. Không cần sửa core hoặc đổi nhà cung cấp LLM để thực hiện pattern này.

Code Mode tối ưu việc phối hợp tool bên trong một agent. Nó không tự thay thế phân vai root/specialist/worker, không giảm số API nghiệp vụ phải gọi, và không tự tạo cơ chế authorization hay resume.

**Nghiên cứu nguồn chính thức**

Cloudflare mô tả pattern chuyển tools thành API có kiểu để LLM viết chương trình gọi chúng. Giá trị chính là bỏ những lượt suy luận chỉ để chuyển output của tool trước thành input của tool sau. Code có thể thể hiện phụ thuộc dữ liệu, vòng lặp, điều kiện và xử lý kết quả. [Cloudflare, bài gốc 2025-09-26](https://blog.cloudflare.com/code-mode/).

Anthropic mô tả cùng hướng dưới tên code execution with MCP: tải định nghĩa theo nhu cầu và xử lý dữ liệu trung gian trong môi trường chạy code. Ví dụ của họ giảm context từ 150.000 xuống 2.000 token; đây là số liệu của ví dụ đó, không phải cam kết tiết kiệm cho NocoBase. [Anthropic, 2025-11-04](https://www.anthropic.com/research/code-execution-with-mcp).

Có nhiều hình thức giao diện. Cloudflare hướng dẫn cả một tool `code` chứa type declarations của tập tool nhỏ, lẫn hai tool `search`/`execute` cho catalog lớn. Wrapper MCP đơn giản không tự cung cấp durable approval cho từng thao tác bên trong. [Hướng dẫn Code Mode MCP](https://developers.cloudflare.com/agents/model-context-protocol/guides/build-codemode-mcp-server/).

Runtime Code Mode hiện hành của Cloudflare còn hỗ trợ discovery, connector và execution log. Approval sử dụng abort/replay; họ yêu cầu thứ tự lời gọi ổn định và cảnh báo `Promise.all()` có thể làm replay lệch thứ tự. Đây là tính chất của implementation đó, không phải mọi Code Mode đều phải dùng replay. SDK hiện vẫn được đánh dấu experimental. [How Code Mode works](https://developers.cloudflare.com/agents/tools/codemode/how-it-works/).

Anthropic cung cấp Programmatic Tool Calling: Claude viết Python; ứng dụng vẫn thực thi custom tool và gửi kết quả về container, nhưng không cần một lượt suy luận mới giữa từng tool. Nó có điều kiện tương thích model/API và không hỗ trợ trực tiếp tools của hosted MCP connector theo tài liệu hiện tại. Đây là một lựa chọn triển khai gắn với provider. [Programmatic Tool Calling](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling).

Cần phân biệt ba khái niệm:

| Cơ chế | Giải quyết vấn đề nào? | Hạn chế còn lại |
| --- | --- | --- |
| Tool search | Giảm số schema phải đưa vào context | Kết quả mỗi tool vẫn có thể quay lại LLM |
| Parallel/batch tool calls | Chạy các thao tác độc lập cùng lúc | Không tự xử lý chuỗi phụ thuộc, phân trang, join và lọc kết quả |
| Code Mode | Code biểu diễn chuỗi thao tác và xử lý dữ liệu trung gian | Phải có sandbox, discovery phù hợp và kiểm soát mỗi lời gọi |

“Một tool” không đồng nghĩa “một lần gọi LLM cho toàn bộ công việc”. Khi chưa biết schema, model vẫn cần xem kết quả discovery rồi viết code ở lượt sau. Khi cần đánh giá ngữ nghĩa mới hoặc sửa lỗi, nó cũng cần thêm lượt suy luận. Code không tự hiểu các tài liệu mới như một LLM.

**Đối chiếu với code hiện có**

| Thành phần | Có thể tận dụng | Khoảng trống cần xử lý |
| --- | --- | --- |
| [ToolsManager](../../../core/ai/src/tools-manager/index.ts) | Registry, discovery động có `ctx`/`sessionId` | Registry không phải danh sách đã được authorize cho employee; không được expose toàn bộ |
| [ToolsOptions](../../../core/ai/src/tools-manager/types.ts) | Input schema, permission, execution type, handler | Chưa có output schema chuẩn cho mọi tool; cần adapter rõ shape cho nhóm tool đầu tiên |
| [RestrictedAIEmployee](../src/server/services/HierarchicalAgentRuntime.ts) | Lọc tool trước khi tạo agent, guard mỗi tool, timeout, cancellation | Guard/evidence hiện giả định mỗi tool call là bản ghi native `aiToolMessages` |
| [Core skill middleware](../../@nocobase/plugin-ai/src/server/ai-employees/middleware/skill-tools.ts) | Kiểm soát tool model nhìn thấy và được gọi | Nếu chỉ thay tools ở `createAgent`, wrapper mới có thể bị middleware lọc mất |
| [Core tool middleware](../../@nocobase/plugin-ai/src/server/ai-employees/middleware/tools.ts) | Ask/Allow, trạng thái và persistence của outer call | Không tự bao các lời gọi `entry.invoke()` diễn ra bên trong outer call |
| [ExecutionSpanService](../src/server/services/ExecutionSpanService.ts) | Cây trace, metadata, liên kết session/run | Hiện là telemetry best effort; không đủ để làm approval/replay ledger bắt buộc |
| [WorkflowSandboxRunner](../src/server/skill-hub/services/WorkflowSandboxRunner.ts) | Skill Hub dùng sandbox qua workflow | Code skill được chuẩn bị trước, chưa phải chương trình động phối hợp arbitrary tool |
| [Container runner](../../plugin-ai-sandbox/runner/container.mjs) | Container riêng, không network, giới hạn tài nguyên và cleanup | Protocol một input/one-shot output, đóng stdin; chưa có host-tool RPC hai chiều |
| [Browser sandbox](../../plugin-ai-sandbox/src/server/browser-tools.ts) | RPC/UI riêng cho frontend | Không phải runtime backend cho managed worker; hierarchy hiện loại frontend tool |

Các điểm source đáng chú ý:

- `HierarchicalAgentRuntime.ts:969` chọn tool worker theo profile, effect `read`, binding và permission; `:262` xác minh native tool-call identity; `:888` dựng evidence từ `aiToolMessages`.
- `RestrictedAIEmployee.createAgent()` ở `:148` là điểm giới hạn model-facing tool phù hợp trong custom plugin.
- Core `buildTool()` trong `plugin-ai/src/server/utils.ts:135` bọc handler thành LangChain tool. Approval/status nằm ở middleware khác; gọi thẳng handler không tương đương chạy toàn bộ pipeline này.
- Container runner `:17` giữ `--network=none`, `:67` kết thúc stdin, `:94` parse một JSON output. Backend RPC mới cần protocol riêng, không thể chỉ thêm hàm JavaScript vào payload.
- Node task hiện chạy code trong container và cho dùng `require()`. Ranh giới cách ly là container; không được bê cách thực thi này vào process NocoBase rồi xem đó là sandbox.

**Kiến trúc áp dụng đề xuất**

```mermaid
flowchart TD
  R[Root / Specialist: giao việc như hiện tại] --> W[Worker AIEmployee]
  W --> O[Tool duy nhất: orchestrator_code]
  O --> S[Sandbox code executor]
  S -->|RPC: tool name + args| G[Tool gateway trong orchestrator]
  G --> P[Kiểm quyền + schema + hạn mức]
  P --> T[Tool backend đã được duyệt]
  T -->|Dữ liệu trung gian| S
  G --> A[Trace từng lời gọi + evidence do host tạo]
  S -->|Kết quả đã lọc / tổng hợp| O
  A --> O
  O --> W
```

Một lần `orchestrator_code` có thể gọi nhiều tool. Từng inner call vẫn là một operation riêng để kiểm quyền, tính hạn mức, quan sát lỗi và truy vết. Không tính “20 inner calls” thành “1 tool call” trong budget.

Giao diện minh họa, chưa tồn tại trong repo:

```ts
// Tool model nhìn thấy:
orchestrator_code({ code: "...JavaScript async function..." });

// SDK bên trong sandbox, contract dự kiến:
declare const catalog: {
  search(query: string): Promise<Array<{ name: string; description: string }>>;
  describe(names: string[]): Promise<string>;
};
// Các hàm tools được tạo từ catalog ĐÃ LỌC theo quyền.
// Name, input và output thực tế lấy từ adapter, không do model tự định nghĩa.
```

Với worker chỉ có ít tool, đưa declarations gọn vào description của wrapper để giảm lượt discovery. Khi catalog lớn, dùng `catalog.search/describe` bên trong cùng outer tool. Discovery cũng chỉ được trả metadata người dùng/employee hiện có quyền thấy. Chưa cần thêm vector search cho bản đầu.

Ví dụ sau dùng tên API giả định để giải thích cách chạy; không phải snippet có thể chạy ngay trên NocoBase:

```js
async () => {
  const [orders, refunds] = await Promise.all([
    tools.listOrders({ period: "2026-11", status: "paid" }),
    tools.listRefunds({ period: "2026-11" }),
  ]);
  const refunded = new Map(refunds.items.map((r) => [r.orderId, r.amount]));
  const byCustomer = new Map();
  for (const order of orders.items) {
    const net = order.amount - (refunded.get(order.id) ?? 0);
    byCustomer.set(order.customerId, (byCustomer.get(order.customerId) ?? 0) + net);
  }
  return [...byCustomer.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([customerId, revenue]) => ({ customerId, revenue }));
}
```

Adapter thật phải quy định pagination, currency/precision, refund aggregation và giới hạn dữ liệu. Không lấy một page rồi gọi là tổng doanh thu. Đẩy aggregate/filter xuống datasource nếu API đã hỗ trợ; Code Mode không phải lý do kéo toàn bộ database vào container.

**Điểm sửa cụ thể, chỉ trong custom plugins**

1. `plugin-agent-orchestrator/src/server/tools/code-mode.ts` — đăng ký outer tool `CUSTOM`, nhận code có giới hạn kích thước; từ chối nếu thiếu execution context do host tạo. Không dùng `GENERAL` để tự xuất hiện cho mọi employee.
2. `services/CodeModeRuntime.ts` — điều phối một execution, timeout, cancellation, output, liên kết outer call và inner trace. Đây là nội bộ một request ngắn; chưa cần queue hoặc state machine mới.
3. `services/CodeModeToolGateway.ts` — catalog và invocation có kiểm soát. Bản đầu chỉ có adapter cho một nhóm backend readers đã kiểm tra ACL và output. Không tự động biến mọi entry trong registry thành callable capability.
4. `HierarchicalAgentRuntime.ts` — tách hai tập: tool outer model nhìn thấy và tool inner gateway được chạy. Khởi tạo wrapper trong tool binding trước khi core tạo middleware; chặn raw tools trong model-facing list. Không chỉ thêm wrapper bên cạnh toàn bộ tool cũ.
5. Cùng file — kiểm tra outer call bằng native identity; inner calls nhận ID do host tạo, gắn vào outer call. Phần `authorizeTool/readEvidence` cần nhánh nhận dạng inner call hợp lệ, không giả định inner ID xuất hiện trong message do LLM sinh.
6. `ExecutionSpanService` và evidence reader — một span cho code execution, child span cho từng tool; summary/evidence refs do host gắn sau khi code kết thúc. Không chấp nhận refs do code tự khai. Không chèn các tool messages giả vào hội thoại native chỉ để tái sử dụng guard cũ.
7. `plugin-ai-sandbox/runner` — entry/protocol riêng cho Code Mode có IPC hai chiều. Giữ API `/v1/run` và `/v1/skill` hiện tại tương thích. Đây là phần runtime mới phải làm, chưa có sẵn.

Cần integration test chứng minh request thật gửi tới provider chỉ có wrapper ở worker được bật Code Mode; inspection ở registry chưa đủ vì system tools, skills và middleware có thể thay đổi danh sách sau đó. Root và specialist vẫn có tool giao việc của chúng; “một tool” áp dụng cho worker được chọn, không phải toàn bộ cây agent.

**Cầu nối sandbox và quyền truy cập**

Đề xuất tự host: guest container không có network; dùng pipe/IPC cho guest ↔ runner broker. NocoBase mở kết nối hai chiều có xác thực tới broker để nhận tool requests và trả tool responses. Broker giữ mapping execution↔connection; guest không được chỉ định callback URL hay user/session tùy ý. Cần thiết kế và thử riêng protocol framing, quota, backpressure, disconnect và cleanup trên hạ tầng Docker hiện tại.

Không truyền `ctx`, ORM, token NocoBase, thông tin đăng nhập MCP hoặc Docker credentials vào guest. Gateway lấy principal, employee, session và harness từ context server. Kể cả guest tự chế RPC frame thay vì dùng SDK, nó vẫn chỉ có cùng tập quyền bị giới hạn ở gateway.

Pipeline mỗi inner call dự kiến:

1. Xác minh execution đang active và thuộc đúng outer tool call; mã định danh nhánh do host cấp.
2. Resolve tool với `ctx`/`sessionId` đúng; kiểm tra quyền employee, policy và quyền hiện tại. Policy thay đổi theo hướng mở rộng không tự cấp thêm quyền giữa run; thu hồi phải chặn lần gọi tiếp theo.
3. Validate args bằng schema. Adapter áp dụng ACL collection/record/field và điều kiện theo argument; việc tìm được một `ToolsEntry` không chứng minh quyền đọc dữ liệu.
4. Reserve số lần gọi/concurrency trước `await`; áp dụng timeout. Mỗi call có context/action state riêng khi chạy song song để tránh một tool ghi đè params của tool khác.
5. Thực thi adapter đã kiểm tra; chuẩn hóa kết quả và lỗi. `writer` đi vào trace collector có giới hạn, không đẩy raw output trung gian vào chat hoặc stream tới LLM.
6. Ghi metadata/evidence có kiểm soát quyền; trả dữ liệu cho code. Chỉ aggregate và refs được host xác minh đi vào outer result.

Profile `read` là khai báo policy, không phải bằng chứng handler chỉ đọc. Adapter được đưa vào bản đầu phải được kiểm tra hành vi; loại tool có write ẩn hoặc output/authorization không rõ. Không cấp raw SQL/HTTP gateway vô hạn chỉ để triển khai nhanh.

**Approval và lỗi từng phần**

Bản đầu chỉ cho backend reader đã `ALLOW`; không tự đưa tool `ASK` vào Code Mode kể cả wrapper được approve. Frontend tools, delegation, code executor lồng nhau, workflow có side effect và MCP chưa có adapter kiểm quyền đầy đủ nằm ngoài tập hỗ trợ ban đầu. Đây là phạm vi đề xuất chặt hơn một số tùy chọn auto-approval hiện có của hierarchy.

Nếu code gọi tool chưa được phép, gateway trả lỗi định danh rõ; không tự đổi sang tool khác hoặc tự xin quyền rộng hơn. Model có thể chuyển sang đường native phù hợp ở lượt sau. `Promise.allSettled()` có thể dùng cho các phép đọc độc lập; output phải nêu rõ nguồn nào thất bại, không báo kết quả đầy đủ khi chỉ đọc được một phần.

Giai đoạn sau mới hỗ trợ write/ASK. Approval phải gắn với operation, args cụ thể, principal, policy version và execution; approve outer code không phải approve mọi hành động tương lai. Các tác vụ có human wait hoặc nghiệp vụ kéo dài dùng NocoBase workflow/Manual task theo quy ước repo. Execution journal, nếu cần cho replay, là dữ liệu kỹ thuật của workflow job chứ không phải một hệ workflow cạnh tranh.

Checkpoint của LangGraph không tự lưu program counter và heap JavaScript trong sandbox. Resume cần continuation thật hoặc replay có journal chống lặp. Không dùng lại code từ đầu sau approval rồi hy vọng write không lặp. Với external write bị mất kết nối sau khi đã gửi, phải có idempotency/reconciliation hoặc đánh dấu kết quả chưa xác định; không retry mù.

Song song cho reads không có pause là phạm vi bản đầu. Khi bổ sung pause/replay, phải chốt thuật toán định danh/thứ tự call trước; không mặc định thứ tự hoàn tất Promise ổn định. Trace hiện tại có thể thất bại mà không làm run thất bại, nên không dùng nó làm nguồn xác nhận “write đã áp dụng” duy nhất.

**Lựa chọn runtime**

| Lựa chọn | Đánh giá cho repo này |
| --- | --- |
| Mở rộng `plugin-ai-sandbox` | Đề xuất ưu tiên: tận dụng vận hành container hiện có, dữ liệu nội bộ, đa provider. Phải xây tool RPC và đo cold start; runner hiện chưa đủ chức năng |
| Cloudflare Code Mode | Lựa chọn khác nếu chấp nhận triển khai remote executor. Runtime chuẩn cần Worker Loader/Durable Object; không phải cài npm vào NocoBase là có ngay. Cần bridge có quyền giới hạn về NocoBase |
| Anthropic PTC | Phù hợp thử nghiệm riêng nếu dùng Claude. Sẽ cần xử lý protocol/provider tương ứng; không đáp ứng mục tiêu chung cho mọi provider của NocoBase |

Yêu cầu triển khai Worker Loader và Durable Object của runtime Cloudflare được nêu trong [durable runtime guide](https://developers.cloudflare.com/agents/tools/codemode/durable-runtime/). Việc chọn tự host ở trên là đánh giá theo hạ tầng repo, chưa phải kết quả benchmark giữa hai runtime.

Không mở network guest chỉ để gọi NocoBase. Không dùng kiểm tra AST/regex làm ranh giới bảo mật duy nhất. Nếu muốn SDK JS hẹp không có `require`, cần entry/runtime phù hợp; hidden globals hoặc đổi tên biến không đủ chứng minh sự cách ly. Container hiện có vẫn là nền tảng isolation phải giữ và kiểm tra.

**Hạn mức thử nghiệm đề xuất, chưa phải default đang có**

- Một code execution: tối đa 20 tool calls, 4 calls đang chạy, 30 giây wall time; giới hạn ngắn hơn của parent vẫn thắng.
- Code input tối đa 32 KiB; output tới LLM tối đa 16 KiB. Giới hạn riêng tổng bytes của inner results và console logs; dữ liệu lớn dùng artifact có ACL và retention, không chỉ cắt text âm thầm.
- Giữ memory/CPU/PID cap container. Broker và gateway đều kiểm số calls/bytes; code không được tự tăng quota. Timeout giết execution, chặn gọi tiếp và không chấp nhận kết quả đến muộn; backend không hỗ trợ abort có thể vẫn đang hoàn tất phép đọc.
- Đo và giới hạn aggregate concurrency theo user và node. Runner hiện có capacity nhỏ; gọi song song trong sandbox không đồng nghĩa tăng vô hạn số container hoặc DB connections.

Giới hạn mới chỉ có hiệu lực ở runtime/gateway được triển khai. Không quảng cáo chúng như global native harness gate. Code có thể trả lại dữ liệu nhạy cảm mà nó đọc được; giảm lượng dữ liệu mặc định tới LLM không thay thế output policy, ACL hoặc redaction.

**Kế hoạch triển khai và bằng chứng nghiệm thu**

1. Spike IPC trong sandbox: hai reader giả lập, sequence, parallel, lỗi, timeout và cleanup. Chứng minh guest không có quyền host ngoài RPC được giới hạn.
2. Tích hợp một managed worker với nhóm readers nhỏ có input/output contract và ACL được kiểm tra. Lọc tool ở provider boundary; giữ trace và evidence cho từng inner call.
3. Đối chiếu với direct native tools ở cùng model/tác vụ và cùng hierarchy. Thêm baseline native parallel tools để không gán lợi ích song song vốn đã có cho Code Mode.
4. Chỉ sau khi read-only đạt yêu cầu mới mở catalog rộng hơn hoặc thiết kế workflow approval/write.

| Nhóm test | Điều phải chứng minh |
| --- | --- |
| Kết quả | Dependency chain, pagination, join và aggregate đúng; lỗi một nguồn không biến thành báo cáo đầy đủ |
| ACL | Không thấy/gọi được tool khác employee; không đọc field/record ngoài quyền; thay role giữa run bị chặn |
| Approval | Tool ASK vẫn không chạy sau khi approve outer wrapper; code không nâng quyền qua alias/dynamic name |
| Isolation | Không host secrets, filesystem host hoặc outbound tùy ý; RPC frame giả/cross-run bị chặn |
| Cancellation | Dừng/hết hạn không cho call mới, cleanup container; late result không được ghi thành thành công |
| Concurrency | 20 lời gọi đồng thời không vượt quota nhờ race; context của các call độc lập |
| Observability | Mỗi inner call có identity/status/source; model chỉ nhận summary; evidence không thể giả mạo |
| Provider integration | Worker thực sự chỉ thấy wrapper và wrapper không bị skill middleware loại |
| Regression | Native chat, hierarchy cũ, Skill Hub và `/v1/run`/`/v1/skill` giữ hành vi |

Benchmark tối thiểu: một read nhỏ; hai reads độc lập; chuỗi ba reads phụ thuộc; dữ liệu phân trang nhiều trang; aggregate lớn trả kết quả nhỏ; truy vấn cần đánh giá ngữ nghĩa giữa các bước. Đo input/output/cached tokens thực, số lượt model, số tool calls, p50/p95 latency, sandbox startup, bytes gửi tới LLM, lỗi/repair và độ đúng câu trả lời. Không tính missing usage là zero.

Với chuỗi ba reads đã biết schema và không có lỗi, direct tuần tự có thể cần bốn lượt sinh model (ba quyết định gọi + trả lời), còn Code Mode có thể cần hai (viết code + trả lời). Đây là mô hình minh họa, không phải số đo; discovery/repair hoặc native parallel sẽ làm so sánh thay đổi.

Nguồn Cloudflare công bố giảm 99,9% context schema cho API catalog của họ; số này không phải mức giảm tổng chi phí hoặc độ trễ của ứng dụng này. [Cloudflare API Code Mode, 2026-02-20](https://blog.cloudflare.com/code-mode-mcp/). Chỉ triển khai rộng khi workload nhiều bước thực sự cải thiện và các test quyền/approval/isolation đều đạt; tác vụ nhỏ có thể tốn hơn vì startup và code generation.
