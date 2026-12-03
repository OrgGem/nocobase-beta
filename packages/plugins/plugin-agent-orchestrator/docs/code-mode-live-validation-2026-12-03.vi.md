# Code Mode: triển khai và kiểm thử HA thực tế — 03/12/2026

Ngày kiểm thử theo Asia/Bangkok (UTC+07:00). Timestamp UTC trong JSON bằng chứng thuộc tối 02/12/2026.

Đã cài `plugin-agent-orchestrator@1.4.0` và `plugin-ai-sandbox@0.4.0` vào app1/app2, cập nhật runner và runtime lên 0.4.0. Luồng Code Mode qua HTTP API và Chrome UI hoạt động, gồm Allow theo conversation, kiểm quyền từng lời gọi, thu hồi xuyên node và trace. Không sửa core/base plugin.

**Trạng thái tại lần kiểm thử ban đầu:** Docker health là `healthy`, `app:getInfo`, `auth:check` và liveness trả 200 trên hai node, nhưng `clusterManagerHealth:readiness` trả **503**, `maintaining: "Loading data sources..."`, `failed: []`. Không coi lần triển khai ban đầu là tất cả healthcheck đều xanh. Sau đó đã sửa bằng [Cluster Manager 1.5.1](../../plugin-cluster-manager/docs/readiness-fix-2026-12-03.vi.md); bằng chứng ban đầu trong báo cáo này được giữ nguyên.

## Gói và môi trường đã xác minh

| Thành phần | Bản triển khai |
| --- | --- |
| App1 | `nocobase-portal-app1-1`, NocoBase `2.2.52-full-no-nginx` |
| App2 | `nocobase-portal-app2-1`, NocoBase `2.2.52-full-no-nginx` |
| Shared plugin storage | `/app/nocobase/storage/plugins/` |
| Orchestrator | `plugin-agent-orchestrator@1.4.0` trên cả hai node |
| Sandbox plugin | `plugin-ai-sandbox@0.4.0` trên cả hai node |
| Broker | `nocobase-ai-sandbox-runner:0.4.0`, healthy |
| Guest runtime | `nocobase-ai-sandbox-runtime:0.4.0`, đã load vào Docker engine riêng |
| Engine | `nocobase-ai-sandbox-engine-1`, Docker 28.5.2 DIND, healthy |

SHA256 các gói được cài:

- Orchestrator tgz: `BA657CE0E1D7E2783A91476BFDED999A0294DA533507247A197012FB92454362`.
- Sandbox tgz: `71C822697C162C883A2A064441D5C677F3055E2DDFCBD925577220058903F100`.
- Runtime image ID trong engine: `sha256:033d64b48dfdc1e19c25f4182f1b74258686839d51b1f9a077f85aeb40eaa53b`.

Backup trước thay đổi nằm trong shared volume:

- `/app/nocobase/storage/backups/code-mode-20261203/plugin-agent-orchestrator-before` — 1.3.5.
- `/app/nocobase/storage/backups/code-mode-20261203/plugin-ai-sandbox-before` — 0.3.0.

Đã cập nhật [compose](../../../../docker/production-ha/ai-sandbox/compose.yml) và [hướng dẫn vận hành HA](../../../../docker/production-ha/ai-sandbox/README.md). Runtime được nạp vào engine riêng; chỉ build image trên Docker host là chưa đủ.

Lệnh upgrade ban đầu bị ngắt với exit 137 khi container app1 được tạo lại trong phiên làm việc; không ghi nhận OOM. Startup tiếp theo nạp được schema mới. Các API grant/execution/call và dữ liệu audit được ghi/đọc thành công trên hai node. Đây là bằng chứng schema/runtime hoạt động, không phải tuyên bố lệnh CLI upgrade ban đầu exit 0. Đã refresh DNS upstream nginx sau khi container được tạo lại.

## Phạm vi kiểm thử

Provider LLM là server OpenAI-compatible xác định, chỉ chạy trong mạng Docker nội bộ. Nó tạo tool call giống nhau để các assertion về quyền và audit có thể lặp lại. Toàn bộ đường đi còn lại là thật: HTTP API của app1/app2, native AI conversation/delegation, PostgreSQL, ACL, WebSocket broker, guest container và Chrome UI trên portal.

Không dùng kết quả này để khẳng định chất lượng sinh code của model thương mại, token/cost thực tế hay tốc độ với LLM bên ngoài. So sánh cách gọi trực tiếp và Code Mode đã có trong [báo cáo triển khai](code-mode-implementation-report-2026-12-03.vi.md) và [benchmark 90 lượt](code-mode-benchmark-2026-12-03.json).

Fixture gồm 3 employee riêng, 2 binding, 2 profile và 2 collection chứa dữ liệu giả. Reader dùng native API key gắn role giới hạn; không dựa vào việc đổi header `X-Role` của admin. Role chỉ được xem collection cho phép, fields `id, amount`, scope `amount <= 30`. Sáu dòng gốc có tổng 210; phần được phép có 3 dòng, tổng 60. `secret` chỉ là chuỗi giả `FIXTURE-ONLY-*`.

## Backend API và runner

| Ca kiểm thử | Kết quả thực tế |
| --- | --- |
| Chưa Allow | Preview disabled; gửi trực tiếp bị HTTP 409 trước thực thi |
| Allow một lần | Grant thành công; ASK được tự duyệt với `approvalSource=code-mode-grant` |
| Dùng grant ở app1 và app2 | Cùng generation; mỗi lượt có 2 tool call thành công |
| Quyền dòng và trường | Hai node trả `total=60, rows=3, hasSecret=false` |
| Collection bị cấm trong cùng batch | Lời gọi đầu thành công; lời gọi tới collection bị cấm lỗi; cả hai có audit |
| Schema sai | `dataSourceQuery({})` bị chặn; ghi call lỗi |
| Giả mạo tool ghi qua guest IPC | `destroyRecords` bị từ chối; execution và call ở trạng thái error; 6 dòng fixture vẫn nguyên trước cleanup |
| Thu hồi xuyên node | Revoke ở app2 dừng execution đang chạy ở app1 sau lời gọi đọc đầu tiên; không có kết quả `late=true`; lượt kế tiếp HTTP 409 |
| Không sửa audit qua CRUD chung | `agentCodeModeGrants`, `agentCodeModeExecutions`, `agentCodeModeCalls` trả HTTP 403 cả với admin |
| Projection trace | 21 span Code Mode trong session API tại thời điểm assertion; wrapper có parent, hai call con gắn đúng wrapper |
| Runner/runtime thật | **17/17 pass, 0 fail, 0 skip**, chạy tuần tự trong network/TLS của engine đã triển khai |

Một lượt bị chặn có thể vẫn trả HTTP 200 ở tầng conversation vì model nhận tool error và trả lời cuối. Assertion kiểm tra trạng thái execution/call và dữ liệu thực tế, không chỉ HTTP status.

Session API: `d5c3391d-d6d6-4f87-8a5e-a4f61c9d89a3`.

- App1 positive: `1d01a67c-b9a7-40fd-a36e-3d3233638a8a`.
- App2 positive: `3f641fac-8223-446d-bda4-3d477e436a96`.
- Collection denied: `5dbec1b1-a91b-4dd0-8837-0a39baeaa02d`.
- Forged write: `f3866172-2723-48fb-8f8b-2edd6cab4249`.
- Revoke while running: `3d258b1f-5d48-4f28-9683-f68ab7e1e537`.

## UI trên client v2

Đã thao tác trực tiếp ở `/v/admin/m3z5taiyit9` với employee `Code Mode Live Test` và model `cm-root`:

1. Send lần đầu hiện dialog `Code Mode — read data`, đường dẫn đủ root → specialist → worker và `dataSourceQuery (ASK)`.
2. Cancel không tạo execution. Gửi lại vẫn yêu cầu Allow.
3. Bấm `Allow in this conversation`; hoàn tất đọc batch và trả tổng 210 trên 6 dòng với quyền admin của trình duyệt.
4. Gửi lượt thứ hai trong cùng chat không hỏi lại Allow. Hai lượt dùng cùng generation, mỗi lượt có 2 call ASK tự approve trong Code Mode. **Auto accept vẫn tắt**.
5. Work context → Code Mode → `Revoke Code Mode`; gửi tiếp hiện lại dialog Allow. Cancel lượt đó; backend vẫn chỉ có 2 execution thành công.
6. Agent Orchestrator → Execution Tracing → Detail hiện delegation, `orchestrator_code` và hai `dataSourceQuery` cho mỗi lượt.
7. DevTools Network sau reload ghi HTTP 200 cho hai bundle `client-v2/index.js` và chunk orchestrator. Console không hiện lỗi đỏ; có cảnh báo đăng ký trùng `openView`, `AdminLayoutModel`, `AdminLayoutMenuItemModel`, `IconPicker`, `IconFieldModel` của FlowEngine.

Session UI: `3e2865ab-3236-449a-b5e7-a1a2a1d7bb3f`.

- Execution đầu: `4eb6435c-d124-4fc7-9574-44f804f7b9b4`.
- Execution thứ hai: `4376b72a-38a6-4837-9c4b-9dc1df4a6de5`.
- Cùng generation: `57e0adf9-e90c-402a-8089-b51dffb2362a`.

Audit API chứa path, owner/session, generation, policy digest, code digest, thời gian, status; từng call có tool, args/result digest, result bytes, permission, approval source và error code. UI trace hiện flow; metadata audit chi tiết được đối chiếu qua `agentCodeMode:trace`. Audit dùng digest, không lưu nguyên dữ liệu đọc vào log.

## Cleanup và trạng thái còn lại

- Thu hồi grant của cả 3 conversation fixture, gồm lần thiết lập thử ban đầu.
- Xóa API key tạm ID 62; xác nhận key trả **401 trên app1 và app2**. Xóa bản token tạm trên máy.
- Xóa role test, membership tạm, hai collection giả, scope/action ACL của fixture và service LLM giả lập.
- Dừng và xóa container `codex-code-mode-live-llm` sau khi xác minh label của task.
- Disable 3 employee và 2 binding test. Giữ profile 4/5, conversation và audit để truy nguyên; không có fixture đang được route chạy.
- Không thay đổi employee, model service hay quyền nghiệp vụ đang dùng.

## Giới hạn và quan sát vận hành

- **Readiness 503:** Cluster Manager xét `!ctx.app.maintainingMessage`. Core 2.2.52 được triển khai vẫn giữ `_maintainingMessage` khi `setMaintaining(command_end)` chỉ hạ `_maintaining`. Kết hợp `failed: []` và các API chức năng trả 200 cho thấy thông báo còn lưu có thể gây báo not-ready sai. Chưa sửa Cluster Manager/core vì ngoài phạm vi hai plugin; chưa khẳng định nguyên nhân đã được xử lý. Không tắt healthcheck hay ép trạng thái ready.
- **Cache ACL HA:** sau thay scope bằng API, lần đọc tức thì ở node khác từng còn thấy scope cũ; sau khi đồng bộ, cả hai node áp đúng 3 dòng. Mỗi tool kiểm native ACL hiện hành trên node đó, nhưng thay đổi ACL native giữa các node có độ trễ pub/sub. Revoke grant Code Mode xuyên node đã được kiểm riêng và dừng lượt đang chạy.
- **Cancel UI:** conversation không được gửi đi nhưng chat có thể giữ bubble optimistic “is thinking...” đến lần tải lại lịch sử/gửi thành công tiếp theo. Send vẫn sử dụng được; không có execution ẩn. Đây là hạn chế hiển thị đã quan sát, chưa vá core.
- Log app có các lỗi dự kiến của ca âm (409/403/401), lỗi setup được sửa bằng header `X-Timezone`, và lỗi native ACL `writeToACL` khi dọn role/scope qua pub/sub. Cleanup cuối đã xác minh tài nguyên test bị xóa và key mất hiệu lực. Log runner không có lỗi runtime trong khoảng kiểm tra. Không tuyên bố toàn bộ log app sạch lỗi.
- Kiểm thử UI trực tiếp tập trung vào client v2 đang được portal dùng; không tính đây là UI E2E của client v1.

Bằng chứng có cấu trúc: [code-mode-live-evidence-2026-12-03.json](code-mode-live-evidence-2026-12-03.json). File không chứa API key, runner token, nội dung code sinh ra hay dữ liệu nghiệp vụ.
