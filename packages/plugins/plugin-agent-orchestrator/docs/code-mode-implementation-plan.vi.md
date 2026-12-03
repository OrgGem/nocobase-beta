# Kế hoạch triển khai Code Mode cho worker đọc dữ liệu

Ngày: 2026-12-03. Trạng thái: kế hoạch triển khai, chưa viết runtime hoặc chạy benchmark.

Kế hoạch tiếp nối [nghiên cứu Code Mode](./code-mode-research-2026-12-03.vi.md) và cập nhật yêu cầu mới: người dùng có thể **Allow một lần, sau đó tự approve các tool đọc dữ liệu bên trong Code Mode**. Mọi kiểm tra quyền truy cập vẫn thực hiện ở server cho từng lời gọi.

## 1. Phạm vi và quyết định đã chốt cho bản đầu

- Chỉ sửa `plugin-agent-orchestrator` và `plugin-ai-sandbox`; không sửa source, manifest hoặc installed copy của core/base plugin.
- Code Mode dành cho managed worker role `worker`, chạy backend JavaScript. Root/specialist giữ cơ chế điều phối hiện có.
- Binding có `toolExecutionMode: direct | code`, mặc định `direct`. Binding không có giá trị cũng hiểu là `direct`; chỉ worker được chọn `code`.
- Worker Code Mode chỉ gửi một tool `orchestrator_code` tới provider. Tools nghiệp vụ nằm sau SDK trong sandbox; không cung cấp song song raw tools của chúng cho model.
- Dùng sandbox container hiện có làm nền tảng, thêm protocol RPC hai chiều riêng. Không mở network container, không dùng process NocoBase để chạy code sinh bởi model.
- Cho phép cả backend readers `ALLOW` và `ASK` khi có grant Code Mode hợp lệ. `DENY`, quyền ACL thiếu, write/external, frontend, delegation lồng và yêu cầu người dùng nhập thông tin vẫn bị chặn.
- Grant là opt-in theo **người dùng + root conversation + danh sách binding/worker/tool được cho phép**. Chọn conversation hiện tại làm phạm vi mặc định để đáp ứng “Allow một lần”; không cấp toàn tài khoản hoặc mọi conversation.
- Không tự bật auto-approval chung của chat. Global native auto-approval đang bật cũng không tự tạo grant Code Mode.
- Một execution ngắn không pause giữa chừng. Tác vụ dài hoặc approval/write về sau thuộc NocoBase workflow; không xây workflow engine riêng.

## 2. Luồng Allow một lần và auto-approve

### 2.1 UX đề xuất

Trong menu chat có mục **Code Mode — đọc dữ liệu**. Khi bật lần đầu:

1. Tạo/xác định root conversation thuộc người dùng hiện tại, giữ nguyên draft tin nhắn.
2. Gọi preview phía server để lấy những binding `code` có thể dùng, worker, tool đọc dữ liệu, nguồn/phạm vi dữ liệu và hạn mức.
3. Hiển thị một dialog có nội dung dự kiến: “Cho phép Code Mode dùng các công cụ đọc dữ liệu dưới đây trong cuộc trò chuyện này. Các bước đọc trong phạm vi này sẽ được tự duyệt. Bạn có thể tắt bất cứ lúc nào.”
4. Hai nút: **Cho phép trong cuộc trò chuyện này** và **Hủy**. Không pre-submit, không coi đóng dialog là đồng ý.
5. Server lưu grant sau thao tác Allow, UI hiển thị trạng thái đang cho phép và nút **Thu hồi**. Các execution tiếp theo trong cùng phạm vi không hỏi lại.
6. Reload/tab khác đọc grant từ server. Chat mới không kế thừa. Tắt/thu hồi chặn admission mới và phát lệnh hủy execution hiện có.

Nếu UI gặp cấu hình Code Mode chưa có grant, yêu cầu consent **trước khi gửi công việc mới**; không tạo managed worker rồi chờ approval trong worker. Nếu gọi thẳng API bỏ qua UI, trả lỗi có cấu trúc `CODE_MODE_CONSENT_REQUIRED` trước khi chạy code. Không tự replay một root turn đã chạy một phần để xin grant.

Approval của các native tool không liên quan giữ nguyên. Để trải nghiệm chỉ có một dialog Code Mode, cấu hình routing tools root/specialist `ALLOW` nếu policy nghiệp vụ cho phép; không tự chuyển các routing tool `ASK` thành `ALLOW` bằng grant Code Mode. UI phải phân biệt rõ approval giao việc với permission cho các thao tác đọc bên trong code.

### 2.2 Ngữ nghĩa grant

Grant lưu server-side: owner, root session, root employee, binding path/worker, danh sách tool cụ thể, adapter/schema versions, policy fingerprint, thời điểm cấp/thu hồi và generation. Snapshot lấy từ server; client không được gửi danh sách quyền tùy ý.

`grant` nhận các binding được người dùng chọn và digest của preview; server resolve lại toàn bộ và từ chối nếu digest đã cũ. Không biến digest thành bằng chứng authorization. Schema tham số cụ thể, field/record scope và argument-sensitive policy vẫn được kiểm tại thời điểm gọi.

Grant có hiệu lực trong conversation đến khi thu hồi, session bị xóa hoặc scope không còn hợp lệ. Nếu hệ thống có chính sách expiry ngắn hơn thì áp dụng; không tự mở rộng expiry/scope. Đổi root employee, binding path, tool contract hoặc mở rộng tập tool phải preview/Allow lại. Tool/policy bị thu hồi chặn ngay admission tiếp theo. Những binding không thay đổi vẫn dùng grant cũ của chúng.

Quyết định tự approve được tính ở gateway, không gọi HTTP `updateUserDecision` cho từng inner tool và không tạo interrupt giả của core:

| Trường hợp inner tool | Kết quả |
| --- | --- |
| Reader `ALLOW`, grant hợp lệ, ACL/policy đạt | Chạy; log `approvalSource=code-mode-grant`, permission gốc ALLOW |
| Reader `ASK`, grant hợp lệ, policy cho phép session consent, không cần nhập liệu | Tự approve và chạy; log permission gốc ASK, grant ID/generation |
| `DENY` hoặc không được binding/employee cho phép | Từ chối dù có grant |
| Tool write/external, frontend, workflow có side effect, executor/delegation lồng | Không đưa vào catalog; runtime vẫn từ chối gọi bằng tên trực tiếp |
| Tool cần nhập liệu/review bắt buộc, hoặc policy bắt duyệt từng lần | Từ chối trong bản đầu; không xem grant là câu trả lời cho form |
| Tool/schema/adapter mới sau Allow | Không tự thêm vào grant; yêu cầu refresh consent ngoài execution |
| Grant hết hiệu lực/ACL bị thu hồi giữa run | Dừng admission tiếp theo; không chấp nhận late output chưa được phép công bố |

MCP chỉ được đưa vào sau khi có adapter xử lý đúng user-context credentials, permission của MCP và contract output. Không tự auto-approve toàn bộ MCP chỉ vì tool khai báo read-only.

### 2.3 Tương tác với code hiện có

- `SessionAutoApproval.ts` phục vụ native chat; giữ semantics và collection hiện tại.
- Thêm `CodeModeConsentService`, không dùng boolean `agentSessionAutoApprovals.enabled` làm toàn bộ authorization của Code Mode.
- Tái sử dụng logic xác minh owner/session và nhận diện tool cần input khi phù hợp, không gọi `isAutoApprovalEligible()` cho inner call vì hàm đó yêu cầu native interrupt đã lưu.
- Managed worker hiện không resume approval nội bộ: grant phải sẵn sàng trước dispatch và được kiểm lại trước mỗi execution/call.

## 3. Hợp đồng runtime

```mermaid
sequenceDiagram
  participant U as Người dùng
  participant UI as Chat UI
  participant O as Orchestrator
  participant L as Worker LLM
  participant S as Sandbox broker/guest
  participant G as Tool gateway
  U->>UI: Allow cho conversation
  UI->>O: Preview rồi grant scope
  O-->>UI: Grant đã lưu
  O->>L: Task + một orchestrator_code
  L->>O: Code
  O->>O: Xác minh outer call, grant, tạo execution audit
  O->>S: Chạy code qua kết nối riêng
  loop Mỗi inner call
    S->>G: Tool + args + request ID
    G->>G: ACL/policy/grant/schema/quota + ghi admission
    G->>G: Auto-approve reader đủ điều kiện; chạy adapter
    G-->>S: Dữ liệu hoặc lỗi có cấu trúc
  end
  S-->>O: Kết quả tổng hợp
  O->>O: Lưu completion, gắn evidence do host tạo
  O-->>L: Summary + evidence refs + lỗi từng phần
```

Outer input: `{ code: string }`. Deadline, danh tính, scope, tool allowlist, limits và callback không lấy từ code/model.

SDK guest gồm `catalog.search`, `catalog.describe` và các hàm tool có kiểu. Tập nhỏ đưa declarations gọn vào wrapper; catalog lớn dùng discovery. Search/describe chỉ thấy metadata đã được cấp quyền. SDK không nhận `ctx`, ORM, service token hoặc arbitrary HTTP request capability.

Output outer dự kiến: `{ status, result, evidenceRefs, usage, errors?, truncated? }`. `evidenceRefs`, usage và lỗi host phát hiện do server gắn vào; code chỉ kiểm soát phần result. Khai báo partial rõ nếu có call thất bại và script chọn tiếp tục. Chỉ trace/output đã kiểm ACL được trả cho caller.

Không đưa toàn bộ inner output vào `aiToolMessages`, native conversation history hoặc streaming writer. Native core vẫn lưu outer tool call/result theo pipeline hiện có.

## 4. Data model tối thiểu

| Collection/field đề xuất | Mục đích và khóa |
| --- | --- |
| `orchestratorConfig.toolExecutionMode` | `direct` mặc định, chỉ `worker` được `code`; không thay đổi bindings cũ |
| `agentCodeModeGrants` | Scope đã Allow; unique owner + root session + scope key; generation dùng cho revoke/regrant; snapshot tool/policy; root employee/path |
| `agentCodeModeExecutions` | Audit một outer execution; unique child session + outer toolCallId; code hash, source có retention, owner/root/worker, grant snapshot, limits, timestamps, terminal status |
| `agentCodeModeCalls` | Audit inner calls; unique executionId + requestId; ordinal do host cấp, tool/adapter/schema version, args hash, quyết định quyền/approval, status, duration, byte counts, evidence ref |

Audit executions/calls là nhật ký kỹ thuật của request, không phải queue nghiệp vụ hoặc workflow state machine. Không tự retry/resume arbitrary script sau restart. Record đang chạy bị bỏ dở được đánh dấu interrupted/unknown bằng reconciliation hạ tầng theo lifecycle hiện có.

Thêm index owner/rootSession/createdAt cho query; executionId/ordinal cho calls. Không cho CRUD trực tiếp các collections audit/grant qua generic resource. APIs chỉ trả dữ liệu thuộc owner hoặc role quản trị được cấp riêng; mặc định admin cũng không được tự cấp consent thay người dùng.

Theo AGENTS, collection/column/index mới có thể sync qua `yarn nocobase upgrade`; không cần migration chỉ để tạo mới. Nếu implementation thay đổi kiểu/index cũ hoặc cần data backfill thì thêm migration đúng plugin. Mode null được đọc như direct nên không cần backfill bindings cũ. Kiểm tra đường upgrade trên database có dữ liệu thật trước rollout.

## 5. Gateway: kiểm quyền mỗi call

Pipeline bắt buộc, thứ tự có chủ đích:

1. Resolve execution từ kết nối host-owned. Kiểm native outer identity, owner, root/child, trạng thái active; không tin session/user/toolCallId do guest tự gửi.
2. Nạp grant/generation hiện tại, membership và role đang dùng; kiểm employee và binding path vẫn được phép. Snapshot cũ chỉ là trần quyền, không giữ quyền đã thu hồi.
3. Tính giao của catalog adapter được hỗ trợ, grant snapshot, policy hiện tại và cấu hình employee. `deny` luôn thắng; Ask reader chỉ auto-approve theo bảng ở trên.
4. Resolve entry bằng `getTools(name, {ctx, sessionId})`; kiểm input schema và adapter version. Adapter kiểm collection/action/row/field scope cùng policy phụ thuộc args. Không dùng registry lookup làm bằng chứng ACL.
5. Reserve quota và slot trước thực thi, ghi record `admitted` với grant generation và quyết định approval. Dùng transaction/lock ngắn cho admission so với revoke; không giữ lock qua network call. Nếu audit ghi lỗi, không chạy handler.
6. Tạo context/action state riêng cho call song song; giữ identity do host nạp, không sao chép mutable action params chung. Chạy adapter với signal/deadline và writer đã chuyển hướng vào trace.
7. Chuẩn hóa result/error, kiểm output size và scope công bố. Lưu terminal audit trước khi trả result. Nếu không ghi được completion, dừng execution và báo audit unavailable/unknown; không tự chạy lại tool để khôi phục trace.
8. Thu hồi slot; cập nhật counters. Quota/ACL/consent lỗi là lỗi chặn host-side, script bắt exception cũng không được gọi tiếp vượt quyền.

Revocation có điểm hiệu lực tại admission transaction: call đã admitted có thể đang thực thi; revoke không hoàn tác phép đọc đã xảy ra. Phát abort để dừng chờ; sau revoke chặn call mới và kiểm quyền lại trước giao late results. DB check là nguồn quyết định liên node, pub/sub chỉ giúp hủy nhanh hơn.

Adapter contract dự kiến gồm input/output schema, effect đã audit, authorization theo args, invoke và output normalization. Chọn 2–3 readers có sẵn sau khi đọc handler và test ACL cụ thể; không mặc định mọi tool khai báo `read` là an toàn. Giai đoạn P0 phải ghi tên thật của pilot readers và bằng chứng ACL, không đưa tool giả lập thành production adapter.

## 6. Sandbox protocol và vận hành

Chọn WebSocket riêng `/v1/code` giữa NocoBase và broker; xác thực trước upgrade, protocol version cố định. Đây là endpoint đề xuất mới. Pin dependency WebSocket phù hợp sau khi kiểm version/license và packaging; không giả định runner hiện đã có hỗ trợ.

- NocoBase chủ động mở connection tới runner URL cấu hình sẵn; broker không nhận callback URL từ guest.
- Message types: `start`, `ready`, `tool.request`, `tool.response`, `log`, `result`, `error`, `cancel`; JSON envelopes có version, execution ID, request ID và giới hạn bytes. ID chỉ dùng correlation, không tạo quyền.
- Một connection gắn một execution; runner instance giữ mapping. Duplicate request ID không thực thi lần hai. Khi network mất, abort/cleanup; bản đầu không reconnect-and-replay tự động.
- Guest ↔ broker dùng stdin/stdout có framing; stdout protocol và stderr logs tách biệt, frame kiểm strict schema. Guest giả frame cũng chỉ có quyền của execution đang chạy, không thể đổi principal hay target callback.
- Không dùng helper hiện tại đóng stdin sau một payload. Thêm helper interactive và entry mới, giữ `/v1/run`, `/v1/skill` cùng runtime cũ tương thích.
- Container vẫn `--network=none`, read-only root, UID không đặc quyền, không host mounts, không secrets, cap CPU/memory/PID và cleanup deadline. Chạy Node bên trong container; `node:vm`, AST filter hoặc việc giấu `require` không phải ranh giới isolation.
- Không expose arbitrary package install, Docker options, filesystem host hoặc outbound capability qua RPC.
- Đóng connection, timeout, root cancel hoặc broker shutdown phải hủy tasks và xóa container. Chặn result sau terminal state. Reaper xử lý orphan khi broker phục hồi.
- Hỗ trợ limit frames, backpressure, số pending calls và idle timeout. Kiểm proxy WebSocket upgrade, TLS và timeout trên stack đích trước rollout.
- Shared capacity admission cho `/v1/run`, `/v1/skill`, `/v1/code` để code mode không tạo pool vượt tổng tài nguyên; busy trả lỗi retryable rõ, không queue ngầm hoặc tự retry script.

Limit pilot đề xuất: 20 calls/execution, concurrency 4, 30s wall time, code 32KiB, final output 16KiB, logs 16KiB, tổng inner responses 8MiB, mỗi response 2MiB. Deadline/quota parent chặt hơn luôn thắng. Giới hạn cần benchmark rồi hiệu chỉnh, không phải các default đã triển khai.

Cần giới hạn thêm **toàn worker invocation/root request** để LLM gọi nhiều execution không reset budget: pilot 3 code executions và 40 inner calls/worker invocation, tổng deadline theo binding; số worker/delegation theo policy đang có. Catalog query và denied requests cũng có rate/byte limit riêng. Ghi rõ counter thực tế để không nhầm outer graph steps với inner calls.

## 7. Tích hợp AIEmployee, evidence và UI

- Đăng ký `orchestrator_code` là CUSTOM tool, handler yêu cầu context được runtime tạo. Tool đăng ký toàn app không có nghĩa tự được mọi employee sử dụng.
- `HierarchicalAgentRuntime` lấy original worker tools làm inner allowlist; cấu hình wrapper làm model-facing binding trước khi core dựng skill middleware. Giữ tắt skill/system tool không thuộc phạm vi như managed worker hiện tại.
- Outer wrapper tự chạy sau khi grant được server xác minh. Không sửa persisted autoCall của mọi tool worker. Guard wrapper và guard inner call là hai bước riêng.
- `allowedTools()` hiện kiểm Ask theo session auto-approval chung: thêm nhánh Code Mode theo grant riêng; giữ nhánh direct nguyên trạng.
- `assertCallingTool()` xác minh outer native call. Inner ID do host cấp và kiểm qua execution/call journal, không giả mạo native message để tái dùng hàm.
- `readEvidence()` nhận refs inner call có namespace rõ, reauthorize owner/root/path/tool và quyền đọc artifact. Không đưa raw inner data vào history chỉ để làm evidence.
- `ExecutionSpanService`: project execution/call audit sang cây trace bằng identity ổn định; không phụ thuộc span best-effort làm nguồn sự thật. Child span gồm tool, trạng thái, duration, approval source, arg/output hash, byte counts và failure reason. Thiếu output do crash phải hiển thị unknown.
- UI chỉ summary/progress; có mở rộng xem code, từng call, lý do auto-approved, lỗi từng phần và evidence theo quyền. Tránh log raw secrets/PII; raw args/result chỉ giữ khi capture policy cho phép và có retention.
- CodeMode consent/control viết trong `src/client-v2`, dùng API v2 và Ant Design v5. Nếu client v1 tái sử dụng thì import v1 → v2; không có chiều ngược. Kiểm global chat và embedded chat, owner/session switch, keyboard và screen reader.
- Strings mới qua i18n: ít nhất `en-US`, `zh-CN`; thêm `vi-VN` đồng bộ cho UX đang dùng.

## 8. Work packages và thứ tự triển khai

| Giai đoạn | Công việc/file chính dự kiến | Tiêu chí hoàn thành |
| --- | --- | --- |
| P0 — baseline/contracts | `docs/code-mode-pilot.md`, fixture readers; đọc lại registry, ACL handlers, skill middleware, native hierarchy tests; chốt readers production, schema và payload | Danh mục pilot có ACL/output contracts; baseline counts tái lập; không sửa core |
| P1 — consent/data | Collections mới; field mode trong `orchestrator-config.ts`; `CodeModeConsentService.ts`; resource `agent-code-mode.ts`; routing validation | Grant owner-scoped, stale preview/revoke/race tests pass; direct bindings giữ nguyên |
| P2 — gateway/audit | `CodeModeToolGateway.ts`, adapter registry nhỏ, `CodeModeAuditService.ts`, collection ACL | Mỗi allowed/denied/admitted call có audit; không gọi handler khi ACL/consent/audit fail |
| P3 — sandbox IPC | `plugin-ai-sandbox/src/shared/code-mode-protocol.ts`, `src/server/code-mode-runner.ts`; runner protocol/container entry/WebSocket | Chạy real disposable container với RPC; timeout/disconnect/frame abuse/quota tests pass; old endpoints pass |
| P4 — worker integration | `tools/code-mode.ts`, `CodeModeRuntime.ts`, `HierarchicalAgentRuntime.ts`, evidence/trace projector | Provider chỉ thấy wrapper; sequence/parallel/pagination hoạt động; no fake native inner messages |
| P5 — chat UX | `src/client-v2/code-mode/*`, client entries, `AgentBindingsTab.tsx`, trace view, locales | Một lần Allow cho cùng scope; không auto-approve ngoài Code Mode; revoke và reload hoạt động |
| P6 — test/benchmark | Test files và harness so sánh dưới `src/server/__tests__`, benchmark scripts/artifacts trong plugin | Security matrix đạt; baseline/codemode cùng data/model; số liệu thực có provenance |
| P7 — release/pilot | Version peers, build/pack hai plugin, kiểm artifacts; deployment/rollback guide | Package sạch, tương thích runner; Docker target được user xác nhận rồi mới smoke/UI/API |

Dependency: P0 → P1 → P2; P0 → P3; P1/P2/P3 → P4; P1/P4 → P5; P4/P5 → P6 → P7. Bảng thể hiện phụ thuộc công việc, không yêu cầu tự spawn agent.

Các API đề xuất `agentCodeMode:previewConsent`, `grant`, `getConsent`, `revoke`, `getExecution`, `listCalls`; resource guards phải xác minh owner/role và chống sửa audit trực tiếp. Không đăng ký endpoint `invoke arbitrary tool` public; gateway chỉ chạy từ authenticated sandbox session do runtime sở hữu.

## 9. Test matrix bắt buộc

| Test suite mới dự kiến | Các ca phải có |
| --- | --- |
| `code-mode-consent.test.ts` | Allow một lần; ASK auto-approved đúng scope; không grant từ boolean global; preview stale; regrant generation; chat/user/binding khác; tool thêm sau Allow; revoke nhiều node |
| `code-mode-gateway.test.ts` | ALLOW/ASK/DENY; tool ngoài adapter; row/field ACL; args schema; readonly declaration giả; mandatory input/review; MCP chưa hỗ trợ; mutable context khi parallel |
| `code-mode-audit.test.ts` | Admission trước invoke; persistence lỗi không chạy; completion lỗi báo unknown; duplicate request không gọi lại; evidence giả; retention/capture policy; source IDs không do guest quyết định |
| `code-mode-protocol.test.ts` | JSON frame phân mảnh/gộp; oversized payload; invalid IDs/version; cross-run replay; log flood; pending cap/backpressure; bị mất kết nối |
| `code-mode-container.integration.test.mjs` | Container thật, không network/host mounts/secrets; vòng lặp vô hạn; memory pressure; raw RPC frames; abort/reaper; old run/skill endpoints |
| `code-mode-worker.integration.test.ts` | Chỉ wrapper ở provider request; core middleware không lọc nhầm wrapper; code gọi dependent/parallel/paged readers; ASK chạy không interrupt; không đổi direct mode |
| `code-mode-authorization.integration.test.ts` | Role/policy/tool revoked giữa run; quyền dữ liệu theo args; denied count/quota races; audit DB failure; hai node/tab; owner của root và child |
| `code-mode-cancellation.integration.test.ts` | Stop root/revoke/timeout/network loss; no next calls; late output discarded; executing call không hợp tác abort được ghi đúng trạng thái |
| Client consent/trace tests | Global + embedded chat, chỉ một dialog/scope, reload, session switch, cancel consent giữ draft, no implicit approve, render partial/unknown, a11y/i18n |

Chạy regression đang có: `hierarchical-routing.integration.test.ts`, `native-hierarchy-probe.integration.test.ts`, `hierarchy-invocation-journal.integration.test.ts`, `session-auto-approval.integration.test.ts`, `auto-approval-checkpoint.integration.test.ts`, harness tests; sandbox `runner-client`, `skill-runner`, instruction/tool và runner/container tests liên quan. Server suites chạy tuần tự.

Hard gate: không có unauthorized call, ASK ngoài grant hoặc duplicate dispatch; tất cả calls được chấp nhận có durable audit; không có kết quả partial bị trình bày như complete; không sửa upstream để làm test pass.

## 10. Benchmark công bằng

Ba chế độ trên cùng root/specialist/worker, tool adapters, dataset, quyền và model:

1. Direct tools hiện tại (sequential khi phụ thuộc).
2. Direct tools với native parallel cho những thao tác độc lập.
3. Code Mode, gồm cold catalog/startup và warm catalog tách riêng.

Hai lớp đo:

- **Deterministic integration:** scripted provider + fixture data/latency, ít nhất 30 lần mỗi workload/mode. Đo số generations, tool invocations, bytes/context, latency runtime, kết quả và lỗi. Không gọi tokens ước lượng là billed tokens; fake provider không chứng minh chất lượng model.
- **Live provider:** cùng model/settings, paired tasks thứ tự random, dataset snapshot, cố định load. Mục tiêu 30 paired samples mỗi workload nếu ngân sách cho phép; báo n và độ bất định nếu ít hơn. Lưu usage thật, cached/input/output tách biệt, model/service/version, sandbox image, config, dataset hash và thời điểm. Missing usage = unknown.

Workloads: một read nhỏ; hai reads độc lập; ba reads phụ thuộc; phân trang 10 trang; join/aggregate dữ liệu lớn trả top 10; lỗi một nguồn; schema lỗi cần repair; task cần suy luận ngữ nghĩa giữa các bước; nhiều worker để đo contention.

Đo: correctness, partial/error rate, model generations, inner/outer tool counts, prompt/schema tokens, intermediate bytes tới model, billed usage nếu có, cost theo cấu hình tách khỏi billing, p50/p95 end-to-end, sandbox cold start, DB/broker time và số code repairs.

Approval UX benchmark tách khỏi runtime: cùng ASK readers, direct flow dùng approval hợp lệ; Code Mode Allow một lần. Báo số prompt và thời gian người dùng riêng. Không gán thời gian người dùng chờ bấm nút thành cải thiện tốc độ model.

Tiêu chí pilot đề xuất trước đo: fixtures đúng 100%, security hard gates đạt; trên nhóm nhiều bước, median input tokens giảm ít nhất 25% và p95 end-to-end không tăng quá 10% so với baseline direct tốt nhất; chất lượng live không có regression nghiêm trọng. Báo cả workload không đạt; workload một read không bắt buộc nhanh hơn và giữ direct làm lựa chọn. Các ngưỡng là mục tiêu nghiệm thu, chưa phải số liệu kết quả.

Artifacts dự kiến: JSON/CSV từng sample, script tái lập, `docs/code-mode-benchmark-results.md`; không commit credentials, raw customer records hoặc secrets. Tính cả discovery/code generation/repair, không chỉ final response.

## 11. Build, triển khai và rollback

1. Mỗi phase chạy test đúng phần thay đổi. Trước hoàn thành source: `yarn eslint --fix <touched TS/TSX/JS files>`, typecheck liên quan, giải quyết lỗi/warnings.
2. Build từ repo root bằng PowerShell: `yarn nocobase build plugin-ai-sandbox --no-dts`, sau đó `yarn nocobase build plugin-agent-orchestrator --no-dts`.
3. Kiểm client/client-v2 theo manifest, `dist/server/index.js`, locale và `dist/externalVersion.js`; `npm pack` từng plugin chỉ khi build thành công. Verify package chứa protocol/runner assets cần thiết hoặc image release riêng được pin digest; không mặc định source runner đã nằm trong tarball.
4. Runner release trước hoặc cùng plugin; handshake capability/version phải từ chối Code Mode khi runner cũ. Native/Skill Hub vẫn chạy. Cập nhật peer dependency của orchestrator nếu API sandbox mới yêu cầu version mới.
5. Trước cài Docker đích, xin xác nhận cụ thể package/version, runner image và container/stack. Quy tắc này nằm trong [AGENTS.local.md](../../../../AGENTS.local.md): “Bắt buộc xin xác nhận trước khi thực hiện”. Đây là bước của triển khai tương lai; lập plan không cần chờ approval.
6. Sau xác nhận: upgrade theo quy trình repo, rolling restart chờ healthy; test API owner/grant/deny/revoke và UI thật cho Allow một lần, nhiều inner calls, evidence, stop và refresh. Không dùng `docker compose down -v`.
7. Pilot một binding worker với dataset thử; theo dõi deny/unknown, runner capacity và token/latency. Không chuyển hàng loạt bindings trước kết quả đo.
8. Rollback: chặn admission Code Mode, thu hồi grants, hủy/drain execution rồi chuyển binding về direct. Không tự replay task chưa rõ trạng thái; giữ audit đọc được, không drop tables. Version rollback chỉ sau xác nhận tương thích schema/runner; native tools ngoài Code Mode giữ hoạt động.

## 12. Definition of Done

- Một lần Allow thực sự đủ để các reader ASK trong scope chạy tự động qua nhiều Code Mode executions của cùng chat.
- Grant không mở rộng ACL, không duyệt tool ngoài scope và không bật native auto-approval chung.
- Mỗi inner call có permission check và durable audit; trace/evidence liên kết được root → worker → code execution → tool.
- Worker chỉ nhìn thấy wrapper ở provider boundary; dữ liệu trung gian không tự đi vào model context.
- Protocol/containers giữ cách ly, quotas và cleanup; lỗi/partial/unknown thể hiện đúng.
- Baseline direct, native parallel và Code Mode được đo cùng điều kiện; báo rõ kết quả thực và giới hạn.
- Test, lint, typecheck, build/pack đạt; kiểm API/UI trên stack được user xác nhận; không có thay đổi core/base-plugin.
