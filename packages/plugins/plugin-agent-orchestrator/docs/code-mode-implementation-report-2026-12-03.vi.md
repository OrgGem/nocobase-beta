# Kết quả triển khai Code Mode — 03/12/2026

Đã triển khai trong `plugin-agent-orchestrator@1.4.0` và `plugin-ai-sandbox@0.4.0`. Không thay đổi source core hoặc base plugin. Chưa cài bản này vào NocoBase Docker đang phục vụ người dùng; bước đó cần xác nhận theo `AGENTS.local.md`.

## Hành vi đã triển khai

- Binding specialist → worker có `toolExecutionMode=code`; binding cũ mặc định `direct`. Chỉ worker đọc dữ liệu được bật Code Mode.
- Worker nhận duy nhất `orchestrator_code` cùng catalog/schema của các reader hợp lệ. JavaScript dùng `await`, `Promise.all`, vòng lặp, lọc và tổng hợp dữ liệu trong container. Root/specialist vẫn dùng cơ chế điều phối hiện có.
- Dùng `plugin-ai-sandbox` qua plugin manager và API `runCode`; không chạy generated code trong tiến trình NocoBase. WebSocket broker chuyển call về gateway trên app; container không có mạng hoặc token broker.
- Allow một lần cho **user + root conversation + đường điều phối + snapshot policy/tool**. Dialog xuất hiện trước HTTP send, không replay turn đã chạy một phần. Native auto-approval không bị bật theo. Có menu thu hồi.
- Reader `ASK` được tự duyệt trong phạm vi grant. `DENY`, employee/model access, membership, binding, profile, schema và ACL vẫn được kiểm lại. Không đưa write/frontend/MCP/nested executor/form tương tác vào catalog.
- Ba native reader được xét: `dataSourceQuery`, `dataSourceCounting`, `dataQuery`. Mỗi call có Context riêng và dùng native reader để áp dụng ACL hàng/cột/filter. Tool ngoài danh sách bị gateway từ chối kể cả khi guest giả mạo frame.
- Kiểm lại quyền trước invoke, trước giao dữ liệu, trước final result và trước worker answer. Thu hồi grant trong DB được execution đang chạy kiểm định kỳ 250 ms. Không tự fallback/replay khi lỗi.
- Audit riêng cho grant, execution và từng call; ghi trước invoke và trước công bố kết quả. Lỗi ghi call audit làm hủy execution, kể cả khi guest bắt exception. Hash/metadata được lưu thay raw rows/arguments/logs. Evidence ID do host cấp và đối chiếu ledger.
- Cây trace có span wrapper và từng inner call, liên kết hierarchy. Native history chỉ có message thật của wrapper, không tạo message giả cho inner calls. Projection trace là best effort; ledger là nguồn audit chính.

Giới hạn hiện tại: 30 giây/execution, tối đa 20 call/execution, 4 call đồng thời, 3 execution và 40 call/worker; code 32 KiB; kết quả tổng hợp 16 KiB; dữ liệu reader 2 MiB/call và 8 MiB/execution. Container dùng uid 65532, root filesystem chỉ đọc, không network, giới hạn CPU/memory/PID, timeout và cleanup/reaper.

## Kết quả so sánh

Fixture dùng PostgreSQL test riêng, native reader thật, transport thật và container Docker thật. Provider LLM là deterministic script. Cùng hierarchy root → specialist → worker, 60 hàng, ba trang dữ liệu, tổng amount xác minh độc lập bằng 1830. Direct/parallel dùng reader ALLOW; Code Mode dùng reader ASK với một grant được tái sử dụng qua 30 turn, nhằm kiểm cả auto-approval trong phạm vi.

| Chế độ | Mẫu | Lượt model worker | Lượt model root/specialist | Tool-result bytes vào worker | Median thời gian | p95 |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| Direct tuần tự | 30 | 4 | 2 / 2 | 22.619 | 1.400,2 ms | 2.099,8 ms |
| Native parallel | 30 | 2 | 2 / 2 | 22.628 | 1.119,9 ms | 1.690,2 ms |
| Code Mode | 30 | 2 | 2 / 2 | 919 | 2.933,3 ms | 4.152,5 ms |

Code Mode giảm khoảng **95,9% tool-result bytes** so với tuần tự và giảm worker model calls từ 4 xuống 2. Với tác vụ ba truy vấn độc lập này, native parallel cũng chỉ cần 2 lượt model; lợi ích riêng của Code Mode là xử lý trung gian và giảm dữ liệu chuyển vào LLM.

Code Mode chậm hơn trong benchmark này vì có container startup, RPC và kiểm quyền/audit, trong khi provider giả lập không có thời gian suy luận hoặc mạng. Thời gian đo tích hợp có bao gồm các assertion đọc hậu điều kiện; không coi là latency production. Mỗi mode dùng một root conversation qua 30 turn nên lịch sử root tăng dần; worker conversation được tạo mới từng lượt. `totalPromptBytes` trong JSON có bao gồm lịch sử này. Không quy đổi bytes thành token. `actualTokens` và `actualCost` là `null`. Chưa benchmark reasoning, token, chi phí hoặc latency trên model thật.

Dữ liệu đầy đủ: [code-mode-benchmark-2026-12-03.json](./code-mode-benchmark-2026-12-03.json).

## Kiểm thử và xác minh

| Nhóm | Kết quả |
| --- | --- |
| Hierarchy + Code Mode, PostgreSQL riêng, runner Docker thật | 25/25 pass; gồm 20 ca hierarchy hiện có và 5 ca Code Mode |
| Routing binding validation | 12/12 pass |
| Sandbox server, transport và các tính năng hiện có | 24/24 pass |
| Runner Node tests, gồm workflow/skill và Code Mode trong container thật | 17/17 pass, không skip |
| UI consent Allow/Cancel/abort/reuse | 3/3 pass |
| UI native session auto-approval hồi quy | 17/17 pass |
| TypeScript mục tiêu | 13 file pass |
| ESLint các file source/test đã sửa | Pass với `--fix` |
| Build hai plugin, client v1/v2 + server + locales + externalVersion | Pass |
| Pack `.tgz` và kiểm cấu trúc archive | Pass |

Tổng 98 test khác nhau pass, ngoài 90 lượt benchmark. Đã xác minh grant sai owner/stale snapshot/new conversation/revoke; chặn generic CRUD của grant/audit; ACL hàng/cột; schema sai; giả mạo tool ghi; thay ACL và thu hồi grant giữa execution; kiểm quyền lại trước worker answer; audit failure; sandbox không mạng/secret; timeout/cleanup; unawaited/duplicate calls; cây trace và chỉ một native wrapper message.

Lệnh tái chạy chính:

```powershell
# DB_* phải trỏ vào PostgreSQL TEST riêng.
$env:SANDBOX_TEST_IMAGE = 'nocobase-ai-sandbox-runtime:0.4.0'
yarn test packages/plugins/plugin-agent-orchestrator/src/server/__tests__/hierarchical-routing.integration.test.ts --run
yarn test packages/plugins/plugin-agent-orchestrator/src/server/__tests__/routing-binding-validation.test.ts --run
yarn test packages/plugins/plugin-ai-sandbox --run
node --test --test-concurrency=1 packages/plugins/plugin-ai-sandbox/runner/__tests__/runner.test.mjs packages/plugins/plugin-ai-sandbox/runner/__tests__/skill.test.mjs packages/plugins/plugin-ai-sandbox/runner/__tests__/container.integration.test.mjs packages/plugins/plugin-ai-sandbox/runner/__tests__/code-container.integration.test.mjs
yarn test packages/plugins/plugin-agent-orchestrator/src/client-v2/code-mode/__tests__/consent.test.tsx --run
yarn test packages/plugins/plugin-agent-orchestrator/src/client-v2/auto-approval/__tests__/session-auto-approval.test.tsx --run
node packages/plugins/plugin-agent-orchestrator/scripts/typecheck-code-mode.mjs
```

Server suites chạy tuần tự. Test fixture có log poll của Loop Control chưa cấu hình và các cảnh báo React act/deprecation có sẵn; test vẫn pass. Build dùng `--no-dts` theo quy tắc repository, nên trình kiểm archive báo các declaration shim hiện có chưa có generated `index.d.ts`; bundle runtime được xác minh đầy đủ, không báo đã phát hành SDK declaration hoàn chỉnh.

## Artifact và triển khai tiếp

- `packages/plugins/plugin-agent-orchestrator/plugin-agent-orchestrator-1.4.0.tgz`
- `packages/plugins/plugin-ai-sandbox/plugin-ai-sandbox-0.4.0.tgz`
- Docker image local: `nocobase-ai-sandbox-runner:0.4.0`, `nocobase-ai-sandbox-runtime:0.4.0`.
- WebSocket dependency trong sandbox dist và runner lock được pin `ws@8.23.1`.
- Các thay đổi browser sandbox có sẵn trong workspace được giữ nguyên và có trong artifact sandbox; không coi chúng là phần mới của Code Mode.
- Build scanner của NocoBase xét cả import type: dùng structural contract cho API sandbox để tránh nhúng bản sao sibling plugin vào orchestrator. Artifact đã loại bản sao phát sinh từ lần build lỗi.

Sau khi người dùng xác nhận, đã cập nhật hai plugin vào `nocobase-portal-app1-1` / `nocobase-portal-app2-1`, nâng broker `nocobase-ai-sandbox-runner-1` lên 0.4.0 và load runtime 0.4.0 vào đúng engine DinD. UI v2, Backend API, quyền từng tool, Allow/revoke xuyên node và trace đã được kiểm thử thực tế. Xem [báo cáo triển khai HA](code-mode-live-validation-2026-12-03.vi.md), bao gồm tình trạng readiness 503 của Cluster Manager dù Docker health và API chức năng hoạt động.

Hướng dẫn cấu hình/API/rollback: [code-mode-operations.vi.md](./code-mode-operations.vi.md).

Giới hạn còn lại: native DB query đã bắt đầu có thể không hủy được ở backend, nhưng kết quả muộn bị chặn; audit hiện chưa có retention riêng; trace API trả tối đa 100 execution mới nhất; crash được trình bày `uncertain` khi vượt deadline, không tự replay. Smoke test trên NocoBase Docker thật dùng provider LLM xác định; benchmark LLM thương mại thật chưa thực hiện.
