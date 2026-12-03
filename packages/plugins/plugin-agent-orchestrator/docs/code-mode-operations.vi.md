# Code Mode cho worker đọc dữ liệu

Phiên bản: `plugin-agent-orchestrator@1.5.0`, `plugin-ai-sandbox@0.5.0`. Không thay đổi core NocoBase. Adapter v2 đổi hợp đồng SDK: grant từ adapter v1 hết hiệu lực và cần Allow lại một lần; direct mode không đổi.

## Kích hoạt

1. Build/cài hai plugin và chạy `yarn nocobase upgrade` để đồng bộ ba collection audit/grant mới và cột `orchestratorConfig.toolExecutionMode`.
2. Build cả image broker từ `plugin-ai-sandbox/runner` và image thực thi từ `plugin-ai-sandbox/runner/runtime`, cùng tag `0.5.0`. Cập nhật đồng bộ hai plugin, broker và runtime; runtime mới có `code-task.cjs` và `code-errors.cjs`. Nạp image vào đúng Docker engine mà broker sử dụng. Không dùng grant cũ để tiếp tục generated code theo hợp đồng v1.
3. Giữ `AI_SANDBOX_RUNNER_URL` và `AI_SANDBOX_RUNNER_TOKEN` ở NocoBase, `SANDBOX_TOKEN` cùng giá trị ở broker. Token tối thiểu 32 ký tự. Dùng endpoint nội bộ/TLS theo hạ tầng hiện tại. Không đặt token trong code hoặc container thực thi. Broker cần Docker CLI kết nối engine sandbox như cấu hình hiện có.
4. Trên binding specialist → worker, bật routing, chọn role `worker`, `Tool execution mode = Code Mode — read data`. Binding cũ hoặc không có trường mode vẫn là `direct`.
5. Cấu hình tool cho employee và published harness: `dataSourceQuery`, `dataSourceCounting`, `dataQuery`. Mỗi reader phải được cấu hình trên employee, nằm trong `tools.allow` hoặc `tools.ask`, và có `tools.effects[name] = read`. Quyền DENY luôn thắng. Bản đầu không mở catalog tự do, MCP, frontend, write, nested executor hoặc delegation.
6. Gửi chat: dialog hiển thị đường điều phối và các reader trước request gửi tin nhắn. Chọn **Cho phép trong cuộc trò chuyện này** một lần. Menu **Code Mode — đọc dữ liệu** cho phép xem phạm vi/thu hồi. Cấu hình root/specialist routing tools ALLOW nếu muốn tránh dialog native cho giao việc; grant Code Mode không thay đổi native approval.

## Hợp đồng thực thi

Worker chỉ thấy `orchestrator_code({ code })`. System prompt chứa catalog SDK và JSON Schema tham số, hỗ trợ schema native Zod 3, Zod 4 và JSON Schema qua bộ chuyển đổi của LangChain.

```js
const pages = await Promise.all([0, 20, 40].map(offset =>
  tools.dataSourceQuery({
    datasource: 'main', collectionName: 'orders',
    fields: ['id', 'amount'], appends: [], filter: {},
    sort: ['id'], offset, limit: 20
  })
));
const rows = pages.flatMap(page => page.rows);
return {
  total: rows.reduce((sum, row) => sum + Number(row.amount ?? 0), 0),
  partial: pages.at(-1).hasMore
};
```

Đầu vào là **thân hàm JavaScript**, hỗ trợ top-level `await` và `return`, không phải một khai báo hàm hay Markdown. Phải `return` tường minh; chỉ `console.log` sẽ lỗi `CODE_MODE_MISSING_RETURN`. Mỗi execution mới hoàn toàn, không giữ biến như REPL.

| Reader | Kết quả SDK v2 |
| --- | --- |
| `dataSourceQuery` | `{rows: Record<string, JsonValue>[], total, offset, limit, returned, hasMore, nextOffset}`; cột chỉ lấy từ dữ liệu native đã lọc ACL; relation giữ nguyên JSON native |
| `dataSourceCounting` | `number` nguyên không âm |
| `dataQuery` | `Record<string, JsonValue>[]`, key theo alias aggregate/dimension; giá trị số có thể là chuỗi theo datasource |

Không đọc `.content`, `.status` hoặc `JSON.parse` kết quả SDK v2. Chuỗi dài vẫn chịu giới hạn của native reader. Dùng `hasMore`/`nextOffset` cho phân trang; tổng từ một số trang chưa chắc là tổng toàn bộ dữ liệu. Ưu tiên count/aggregate nếu phù hợp với câu hỏi và quyền.

Call lỗi ném `Error` với `error.code` cố định, ví dụ `CODE_MODE_PERMISSION_DENIED`, `CODE_MODE_INVALID_ARGUMENTS`, `CODE_MODE_LIMIT_EXCEEDED`. Không dùng regex thông báo để nhận biết ACL. Không coi truy vấn bị từ chối là kết quả rỗng hoặc tổng bằng 0. Nội dung exception, SQL, stack hoặc rows không được chuyển tiếp từ host; mã lỗi chỉ dùng chẩn đoán, không phải bằng chứng quyền.

Wrapper trả `{executionId, result, evidence, callSummary}`. `callSummary` do host tính, gồm `total`, `succeeded`, `failed`, `failures: [{callId,toolName,code}]`, kể cả lỗi đã được guest catch. Execution `success` nghĩa là code hoàn tất; chỉ khi `callSummary.failed === 0` mới có nghĩa không có call bị lỗi. `evidence` vẫn chỉ tham chiếu các call thành công.

Mọi promise của tool phải được await. SDK xếp hàng tối đa 4 lời gọi đồng thời. Không mặc định song song các bước phụ thuộc nhau; code có thể await tuần tự rồi xử lý kết quả hoặc tạo batch tiếp theo mà không cần một vòng LLM ở giữa.

Hạn mức: 3 execution/worker, 40 inner calls/worker, 20 calls/execution, 30 giây/execution, code 32 KiB, final result 16 KiB, logs 16 KiB, kết quả mỗi reader 2 MiB, tổng kết quả reader 8 MiB. Deadline/cancel của worker có thể kết thúc execution sớm hơn. Broker chia sẻ giới hạn container với `/v1/run` và `/v1/skill`.

Code chạy trong container OCI không network, read-only root, non-root, cap-drop, giới hạn CPU/RAM/PID và tmpfs. Node được dùng trong guest; process NocoBase không eval code. Guest không phải ranh giới authorization: kể cả giả mạo frame IPC cũng phải qua gateway. Không reconnect hoặc replay execution/call ID đã dùng.

## Grant, quyền và thu hồi

Grant tách biệt với `agentSessionAutoApprovals`: owner + root conversation + đường binding + fingerprint policy/tool/schema/adapter. Server tạo scope, tính lại digest khi Allow, lưu generation mới. Không nhận danh sách quyền tự do từ client. Chat mới, đổi root employee hoặc thay scope cần consent mới.

Trước mỗi call, gateway kiểm lại employee/membership/binding/profile/model, grant/generation và schema. Mỗi call có Context riêng, nạp user và roles hiện tại; native reader áp dụng ACL hàng/cột và filter. Gateway kiểm thay đổi authority trước khi trả kết quả, trước final result và trước worker answer. Allow tự duyệt reader ASK nhưng không cấp thêm ACL hoặc trả lời thay form nhập liệu.

Thu hồi ghi DB; call mới bị chặn ngay tại admission. Execution đang chạy kiểm grant định kỳ 250 ms giữa các call, đóng kết nối và hủy container. Query DB đã bắt đầu không có cơ chế cancel thống nhất trong native readers: nó có thể hoàn tất ở backend, nhưng late result bị chặn. Mất kết nối/crash không tự replay; reaper của broker dọn container hết hạn.

## Audit và điều tra

Ba collection nội bộ không cho truy cập generic CRUD:

- `agentCodeModeGrants`: owner/session/path, policy snapshot, digest, generation, thời điểm Allow/revoke.
- `agentCodeModeExecutions`: execution ID, native wrapper call/session, code digest, trạng thái, deadline, thời gian, bytes, lỗi, digest output/log.
- `agentCodeModeCalls`: host call ID, guest correlation ID, tool, schema/argument validation outcome, args digest, authority digest, permission gốc ALLOW/ASK, `approvalSource=code-mode-grant`, generation, trạng thái, duration, bytes/result digest.

Audit được ghi trước invoke và trước khi công bố kết quả; lỗi ghi audit dừng execution. Projection `source=code-mode` vào `agentExecutionSpans` dùng cho cây trace hiện có. Ledger riêng là nguồn audit chính nếu projection không ghi được. Không tạo `aiToolMessages` giả cho inner calls. Native wrapper vẫn có message thật.

API owner-scoped (POST): `agentCodeMode:preview`, `:grant`, `:revoke`, `:trace`. Trace cần `sessionId`, trả tối đa 100 execution mới nhất cùng calls; ledger giữ các execution còn lại. Execution còn running quá deadline + thời gian dọn được trình bày là `uncertain`, không được xem là thành công. Evidence ID/digest do host cấp, được đối chiếu ledger và grant khi đưa lên specialist/root.

Audit/trace không lưu raw intermediate rows, console nội dung hay raw arguments; chỉ giữ digest và metadata. Kết quả tổng hợp có giới hạn được trả cho model. Source code của wrapper nằm trong native tool call theo cơ chế core; Code Mode audit chỉ giữ code digest.

Span wrapper có `metadata.callSummary` và `metadata.timings`: `firstCallMs` tính từ khi bắt đầu execution trên app đến call đầu tiên; `runnerRoundTripMs` bao gồm transport, container, tools và cleanup. Broker đo `containerCreateMs` (lệnh create), `containerRunMs` (start/attach, Node, RPC/tool và code), `containerCleanupMs` (remove). Guest không được cung cấp các số đo này. Các khoảng có phần bao nhau, không cộng tất cả; `containerRunMs` không phải thời gian CPU thuần hay cold start thuần. Timing hiện có trên execution hoàn tất, không phải đầy đủ mọi lỗi/crash; ledger vẫn ghi duration/errorCode.

## Kiểm thử và benchmark

- `yarn test packages/plugins/plugin-ai-sandbox/src/server/__tests__/code-runner.test.ts --run`
- `SANDBOX_TEST_IMAGE=nocobase-ai-sandbox-runtime:0.5.0 node --test --test-concurrency=1 packages/plugins/plugin-ai-sandbox/runner/__tests__/code-container.integration.test.mjs`
- `yarn test packages/plugins/plugin-agent-orchestrator/src/client-v2/code-mode/__tests__/consent.test.tsx --run`
- Chạy `hierarchical-routing.integration.test.ts` với PostgreSQL test riêng, `SANDBOX_TEST_IMAGE` và `CODE_MODE_BENCHMARK_SAMPLES=30`. `CODE_MODE_BENCHMARK_OUTPUT` chọn file JSON kết quả. Server tests chạy tuần tự. Không trỏ test vào DB ứng dụng.
- `node packages/plugins/plugin-agent-orchestrator/scripts/typecheck-code-mode.mjs`

Benchmark dùng deterministic provider, cùng hierarchy/reader/dataset, ba chế độ: direct tuần tự, native parallel, Code Mode. Đo model calls, thời gian và bytes đưa vào context. Token và chi phí thực là `null`, không suy ra từ bytes. Không diễn giải thời gian của provider giả lập thành độ trễ production hoặc khả năng reasoning của model thật.

## Tắt và rollback

Thu hồi grant rồi đổi binding về `direct`. Worker mới dùng đường cũ; không tự fallback sang direct khi sandbox/grant/ACL lỗi. Giữ bảng audit cho điều tra. Không cần sửa hoặc rollback core. Cài lên Docker ứng dụng thật và UI/backend smoke test trên đó là bước triển khai riêng cần xác nhận theo `AGENTS.local.md`.
