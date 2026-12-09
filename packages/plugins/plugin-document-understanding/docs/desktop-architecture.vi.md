# Document Understanding — Architecture blueprint cho workspace desktop

Ngày: 2026-12-09. Trạng thái: **PROPOSED**. Sử dụng Software Architect, Requirements Analysis, System Design và ADR Design Docs. Tài liệu này đi cùng [đặc tả chức năng](desktop-functional-spec.vi.md) và [review UX có bằng chứng](desktop-ux-review.vi.md).

## 1. Quyết định tổng thể

Giữ kiến trúc plugin trong NocoBase, bổ sung ba ranh giới rõ: **thiết kế và phiên bản flow**, **gửi/thực thi request**, **truy vấn dữ liệu cho workspace**. Tái sử dụng Workflow Queue, operations, jobs, artifacts và task HITL hiện có. Không tách microservice hoặc tạo orchestrator mới cho lần cải tiến UI này.

Ba driver ưu tiên:

1. **Đúng và truy vết được:** request phải chạy đúng cấu hình đã nhận; người dùng thấy input/output của chính lần chạy đó.
2. **Dễ thao tác:** tạo flow bằng bước có hướng dẫn; vận hành bằng request và task, không phải hiểu bảng operation/job.
3. **Phản hồi ổn định trên desktop:** list nhỏ, detail tải theo nhu cầu, paging server, không mất ngữ cảnh khi refresh.

Đây là thiết kế mục tiêu, không phải xác nhận chức năng đã tồn tại hoặc benchmark đã đạt. Không thay API public, không sửa core/upstream, không thay topology Docker/Kubernetes trong phạm vi này.

## 2. Baseline đã xác minh và khoảng trống

| Bằng chứng | Kết luận kiến trúc |
| --- | --- |
| `client-v2/components/PluginSettings.tsx:103` và `client-v2/plugin.tsx:34` | Workspace hiện là settings page với nhiều tab; cần runtime entry riêng cho người không có quyền cấu hình |
| `client/index.tsx:35` import UI từ client-v2 | Component chia sẻ phải không phụ thuộc v1; verify context và registration ở cả hai runtime |
| `server/collections/pipelines.ts` chỉ có schema, mapping, workflow key, enabled, steps | Chưa có draft/publication/revision nghiệp vụ đầy đủ |
| `PipelineExecutor.ts:509`, `:711`, `:987` đọc pipeline từ DB ở prepare, execute step và finalize | workflowRevisionId không cố định nội dung pipeline/endpoint; cần snapshot nghiệp vụ riêng |
| `OperationOrchestrator.ts` có đường `executeConfiguredPipelineForOperation` | Revision phải bao phủ cả operation dùng configured pipeline, không chỉ executePipeline |
| `PipelineExecutor.ts:389` lưu private input checkpoint; `loadPipelineContext` đọc lại principal/input/artifacts | Có cơ sở tái sử dụng lưu snapshot riêng tư, nhưng không được expose checkpoint trực tiếp cho UI |
| `RunHistoryLedger.ts:195` liên kết operation với history và có parent-job path | Requests thống nhất cần chuẩn hóa quan hệ và chống trùng, không concat hai list |
| `actions.ts:122`, `DocumentUnderstandingService.ts:590` | List hiện chưa đủ contract phân trang/summary cho workspace |
| `workflow-document-understanding/src/server/hitl-tasks.ts:239`, `:535` | Đã có task theo operation/wait, quyết định đi qua quyền và version |
| `workflow-document-understanding/src/client-v2/plugin.tsx:22` đăng ký task type | Tận dụng Task Center hiện có; review trước chưa khảo sát đầy đủ plugin đi kèm |
| `DuAccessService.ts:199` applyDefaults và `:208–269` filter/assert | Giữ server-side role/tenant policy làm ranh giới; thêm facade không được nới quyền |
| `PipelineExecutor.ts:1075`, `:1103` mapping/condition giới hạn | Wizard chỉ sinh biểu thức engine hiểu; unsupported schema/expression cần fallback có kiểm soát |

Source phản ánh workspace đang có thay đổi chưa commit; các vị trí dòng là mốc của review. Chưa xác nhận trạng thái triển khai production và không suy luận từ skill reference cũ khi source hiện tại khác.

## 3. Ranh giới domain và nguồn sự thật

| Dữ liệu | Chủ sở hữu | Không được suy ra từ |
| --- | --- | --- |
| Flow active pointer/draft | Definition lifecycle service trong DU | Trạng thái request gần nhất |
| Revision nghiệp vụ | Bản immutable của pipeline/endpoint/schema/metadata | workflowRevisionId đơn thuần |
| Trạng thái operation | OperationOrchestrator | Timeline hoặc badge client |
| Trạng thái root pipeline job | Domain pipeline service phối hợp Workflow adapter | Trạng thái một operation con |
| Trạng thái workflow job/execution | NocoBase Workflow | State machine mới ở UI |
| Task quyết định | Workflow DU HITL task và operation wait | Notification hoặc row selection |
| Quyền runtime | NocoBase ACL + DuAccessService, một role/tenant | Roles cộng gộp hoặc tham số do AI model tự chọn |
| Kết quả thực tế | Output/step checkpoints của lần chạy | Chạy lại mapping bằng cấu hình hiện tại |
| Metadata hiển thị | Presentation snapshot của revision | Tên/nhãn pipeline mới sửa sau khi chạy |

Không tạo một cột trạng thái request mới để cạnh tranh với operation/job. `displayState` của read model được tính từ nguồn canonical và kèm `rawState`, `stateVersion`, `asOf`. Với parent pipeline, nguồn trạng thái root là pipeline job; child operation giúp hiển thị bước chờ/lỗi nhưng không tự thay root thành completed.

## 4. Sơ đồ thành phần

```mermaid
flowchart TB
  subgraph UI[Workspace DU - React / Ant Design v5]
    F[Flow Wizard và Revision UI]
    R[Requests và Request Inspector]
    S[Cài đặt và Readiness]
  end
  subgraph DU[plugin-document-understanding]
    A[ACL và DU role policy]
    D[Definition lifecycle - đề xuất]
    Q[Request query facade - đề xuất]
    C[Submission facade và existing actions]
    O[OperationOrchestrator / PipelineExecutor]
    V[DTO projection / artifact access]
  end
  subgraph WF[Workflow hiện hữu]
    W[plugin-workflow-document-understanding]
    N[NocoBase Workflow Queue]
    H[DU HITL task / Task Center]
  end
  DB[(DB NocoBase)]
  FS[(DU Artifact Storage)]
  E[Built-in AI/parser hoặc provider ngoài]
  F --> A
  R --> A
  S --> A
  A --> D
  A --> Q
  A --> C
  D --> DB
  C --> O
  O --> W
  W --> N
  N --> O
  W --> H
  H --> O
  O --> E
  O --> DB
  O --> FS
  Q --> V
  V --> DB
  V --> FS
```

Các tên service mới mô tả trách nhiệm, không yêu cầu tạo class cho từng ô. Có thể bắt đầu bằng module nhỏ bên trong plugin. Query facade không được có side effect như backfill/provision trong mỗi lần list; các thao tác sửa dữ liệu phải explicit hoặc trong lifecycle đã quy định.

Không có công việc orchestration nghiệp vụ chạy trong browser. Browser chỉ upload, submit, hiển thị và gửi quyết định. Đóng tab không dừng request; mở lại cùng requestRef phải tiếp tục quan sát được.

## 5. Definition, draft và revision

### 5.1 Mô hình đề xuất

Giữ `doc_understanding_pipelines.id` làm identity ổn định để không phá `allowedPipelineIds`. Bổ sung lifecycle metadata vào collection hiện có và một collection revisions. Đây là **đề xuất schema**, chưa có migration được tạo.

| Entity/field | Ý nghĩa và quy tắc |
| --- | --- |
| Pipeline `activeRevisionId` | Pointer tới revision nhận request mới; đổi bằng compare-and-swap trong transaction |
| Pipeline `draftVersion` | Optimistic concurrency token cho nội dung nháp; không dùng updatedAt làm khóa duy nhất |
| Pipeline `archivedAt` | Lưu trữ định nghĩa; giữ revision và request lịch sử |
| Pipeline `enabled` | Admission switch: nhận request mới hay không; không hủy request đã nhận |
| Revision `pipelineId`, `revisionNumber` | Identity/version nghiệp vụ; unique theo pipeline + number |
| Revision `kind` | Snapshot test hoặc published; cả hai bất biến sau tạo |
| Revision `contentHash`, `definitionSchemaVersion` | Gắn test với nội dung và quản lý nâng cấp schema |
| Revision `definitionSnapshot` | Steps với key ổn định, schemas, mappings, presentation, cấu hình endpoint không chứa secret |
| Revision `createdBy/createdAt` | Audit tác giả snapshot |
| Request root `flowRevisionId` | Revision nghiệp vụ đã nhận; khác `workflowRevisionId` của engine |
| Request root `runMode` | production hoặc test, không trộn vào source UI/API/AI |
| Request root `replayOfRef`, `rootRequestRef` | Quan hệ explicit phục vụ nhóm, không suy diễn từ timestamp/tên |

Published revisions immutable. Draft có thể chưa hợp lệ và nằm trong cấu trúc pipeline/steps hiện tại khi có lớp tương thích kiểm soát mọi đường đọc/ghi, hoặc trong payload draft riêng nếu giữ API cũ cần thiết. Khuyến nghị dùng draft payload riêng cho giai đoạn chuyển tiếp để endpoint cũ không vô tình đọc nháp; chốt schema vật lý sau contract compatibility spike. Không áp dụng nửa vời: nếu writer cũ còn sửa trực tiếp cấu hình được runtime đọc thì chưa đạt tính bất biến.

Danh mục pipeline hiện không có tenantId và policy cấp quyền theo pipeline ID. Giai đoạn đầu giữ định nghĩa do quản trị ứng dụng quản lý, runtime dữ liệu theo tenant. Không mở chức năng tenant tự tạo/chỉnh flow bằng giả định bảng đã cách ly tenant. Nếu cần self-service theo tenant, bổ sung ownership/tenant scope cho definition và ACL/migration trước.

### 5.2 Nội dung phải được cố định

Snapshot bao gồm input/output schema, step order + stable key, action/business/version/variant, input/output mapping, condition/retry, endpoint protocol/poll config, model selection đã resolve và presentation metadata. Cấu hình thay đổi model hoặc action phải làm test cũ hết hiệu lực cho gate activate khi nó thay đổi hành vi.

Secret không copy plaintext vào revision. Snapshot giữ credential reference; nếu nền tảng hỗ trợ version secret thì ghi version reference. Nếu chỉ resolve secret hiện tại lúc gọi, UI/audit phải nói rõ giới hạn tái lập và rotation có thể ảnh hưởng request đang chạy. Endpoint policy và tình trạng credential bị thu hồi vẫn được kiểm tra lúc dùng; snapshot không cho phép bỏ qua cấu hình bảo vệ hiện tại.

Provider/model là hệ thống ngoài: lưu model ID và provider response metadata không bảo đảm hai lần chạy cho output giống hệt. “Cùng cấu hình” không đồng nghĩa deterministic output.

### 5.3 Vòng đời

```mermaid
flowchart LR
  D[Draft vN] -->|Save với expectedDraftVersion| D2[Draft vN+1]
  D2 -->|Freeze và test| T[Test snapshot H]
  T -->|Kết quả test gắn hash H| G[Activation validation]
  D2 -->|Nội dung vẫn hash H| G
  G -->|Transaction đổi active pointer| P[Published revision R]
  P -->|Tạo bản chỉnh sửa| D3[Draft mới]
  P -->|Disable admission| OFF[Tạm dừng request mới]
  OFF -->|Enable sau readiness| P
```

Trạng thái test là record/request, không biến draft thành một trạng thái “tested” vĩnh viễn. Gate kiểm tra đúng content hash và các dependency fingerprint ảnh hưởng thực thi. Lưu test bằng actor/role được phép; không dùng quyền quản trị để bỏ qua runtime ACL.

### 5.4 Activate và concurrency

1. Save draft với `expectedDraftVersion`; stale trả 409 cùng current version an toàn.
2. Validate hash, dependency, runtime readiness; chuẩn bị workflow ngoài transaction dài, theo stable key idempotent.
3. Trong transaction ngắn: đọc lại draft version/hash, expected active revision, dependency version có thể kiểm soát; tạo publication và đổi active pointer; ghi audit.
4. Transaction fail không được báo activated; workflow đã chuẩn bị nhưng chưa tham chiếu có thể được reuse hoặc cleanup có kiểm soát. Không giữ transaction DB khi gọi LLM/provider.

Hai admin activate cùng lúc chỉ một người thắng theo expected pointer/version. Nếu dependency là external runtime không có version, readiness là kiểm tra tại thời điểm, không cam kết provider không đổi sau đó.

## 6. Submission và thực thi

### 6.1 Chuỗi nhận request

```mermaid
sequenceDiagram
  participant U as Desktop UI
  participant A as DU Submission
  participant D as Database
  participant W as Workflow Queue
  participant E as DU executor/provider
  U->>A: Submit(flow, expected revision, artifact refs, input, key)
  A->>A: ACL/tenant, admission, schema, defaults, file scope
  A->>D: Transaction: dedupe + root + private snapshots + links
  D-->>A: Commit accepted request
  A-->>U: Accepted + requestRef/status link
  A->>W: Dispatch bằng stable event key
  W->>E: Execute với revision/snapshot đã nhận
  E->>D: Persist output/wait/error và trace
  U->>A: Read summary/detail với quyền hiện tại
  A->>D: Read canonical state + authorized projection
  A-->>U: DTO, allowed actions, asOf/version
```

Dispatch sau commit hoặc trigger bảo đảm không đọc root chưa commit. Nếu dispatch bị mất sau commit, reconciler hiện hữu phải tìm được record và dispatch lại idempotently; không trả failed chỉ vì browser timeout. Snapshot, root và artifact links cho đường mới cần transaction thống nhất, không tạo một record hiển thị như accepted mà thiếu input bắt buộc.

Thiết kế async trả định danh trạng thái ngay sau nhận công việc, theo [Asynchronous Request-Reply pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/asynchronous-request-reply). Điều này không bắt buộc dùng Azure hoặc thêm message broker mới.

### 6.2 Idempotency

Operation có cơ chế tenant/idempotency hiện hữu; cần đưa các đường UI và pipeline submit mới vào contract thống nhất, không mặc định mọi đường đã được bảo vệ như nhau.

Đề xuất scope khóa mới: tenant + actor ổn định + operation kind + client key. Dedupe phải kiểm tra quyền truy cập request gốc trước khi trả replay. Request hash gồm revision, business input đã chuẩn hóa và artifact identities/content identity theo contract; không gồm timestamp ngẫu nhiên. Khóa cũ trên public API giữ nguyên semantics hiện có, tránh thay silently.

Cùng key/cùng nội dung trả cùng requestRef, có thể kèm `replayed=true`; cùng key/khác nội dung trả 409. User sửa form tạo intent/key mới. Retry mạng giữ nguyên key và artifact references đã upload; không reupload thành ID mới rồi coi đó là cùng body. Thời hạn dedupe phải công bố theo storage policy; không hứa exactly-once vĩnh viễn.

Idempotency trong DU không bảo đảm custom external side effect chỉ chạy một lần. Chỉ tự retry action ngoài khi contract idempotent hoặc có key/provider dedupe; trạng thái đã gửi nhưng chưa biết kết quả cần được biểu diễn để tránh retry mù.

### 6.3 Defaults và thông tin thực tế

Lưu `submittedInput` và `effectiveInput` có giới hạn/schema riêng, trong snapshot private. Precedence tương thích hiện tại: defaults schema/flow được điền theo hợp đồng rõ ràng, explicit input thắng default thông thường, locked policy được enforce ở server; request khác locked default bị từ chối thay vì override âm thầm. Giá trị không có mặt, null và chuỗi rỗng phải được phân biệt.

UI không truyền override principal/tenant tự do. Operation đã được chấp nhận tiếp tục theo authorization snapshot hiện hữu; read/download/resume/new submit kiểm tra quyền hiện tại. Đổi hành vi hủy công việc khi thu hồi quyền là yêu cầu sản phẩm riêng, không tự đưa vào refactor UI.

### 6.4 Test execution

Không bật tạm `enabled=true` để chạy nháp rồi tắt lại. Test endpoint freeze draft thành test revision, kiểm tra actor được phép test và thực thi từng action, rồi vào cùng execution path có explicit mode=test. Revision test không trở thành active pointer.

Test sử dụng queue và quota có giới hạn để không làm đói production; mức ưu tiên cụ thể phụ thuộc adapter hiện có, không thêm queue engine thứ hai. Chạy thử endpoint có tác động ngoài phải thể hiện rõ; sandbox chỉ có khi provider hỗ trợ thật.

## 7. Request read model thống nhất

### 7.1 Định danh và liên kết

RequestRef public cho workspace là định danh typed hoặc opaque: ví dụ `op:<operationId>` hoặc `job:<jobId>` trong thiết kế nội bộ; định dạng API cuối cùng cần ổn định và không được dùng như chứng cứ quyền.

Quy tắc root: operation gửi trực tiếp là root; pipeline submit là root job; operation do step sinh ra thuộc root pipeline; history mirror của operation không tạo root mới. Dùng explicit root/parent references cho record mới. Với legacy, suy luận chỉ dựa quan hệ đã xác minh như operationId và external task mapping, gắn `linkageQuality`; thiếu bằng chứng thì giữ record độc lập có nhãn legacy, không gộp theo tên/thời gian.

Áp dụng ACL trước projection và pagination. Quan hệ không được dùng để mở quyền từ parent sang child tự động. Detail của parent chỉ hiện thông tin child đã được phê duyệt cho scope đó; dữ liệu nhạy cảm của child phải qua projector riêng.

### 7.2 Cách truy vấn

Giai đoạn đầu dùng DB query facade trên bảng hiện có, union các root hợp lệ và loại mirror bằng anti-join. Projection chọn field summary, sort ổn định theo `(createdAt, requestRef)`. Không tải tất cả operations/jobs rồi merge, dedupe, paginate trong Node/client.

Mỗi nhánh union áp dụng predicate tương ứng của DuAccessService. SQL triển khai phải parameterized và tương thích dialect đang hỗ trợ; nếu ORM khó biểu đạt, repository helper cô lập và có integration test. Không thêm search cluster ở giai đoạn đầu.

Cursor chứa mốc sort/filter fingerprint; `asOf` cố định cận thời gian tạo giúp request mới không xô trang khi duyệt lịch sử. Trạng thái vẫn có thể đổi giữa hai trang, nên list/count là live view có timestamp, không hứa DB snapshot xuyên nhiều HTTP request. Report/export cần snapshot semantics riêng.

UI dùng Previous/Next và page size cho cursor; không giả hiển thị “trang 10” khi API không hỗ trợ nhảy trang. Nếu cần page-number navigation, chọn offset pagination có stable sort và giới hạn sâu; quyết định này phải thống nhất giữa UX và API.

Exact count theo filter có thể endpoint riêng với cache ngắn theo actor/role/tenant/policy version/filter; không dùng số record trang hiện tại. Giai đoạn đầu ưu tiên correctness, chỉ cache khi có đo đạc. Search input/output toàn văn ngoài scope.

### 7.3 DTO đề xuất

```typescript
type RequestSummary = {
  requestRef: string;
  runMode: 'production' | 'test';
  source: string;
  flow?: { id: number; revisionId?: string; title: string };
  state: { display: string; raw: string; version?: number; asOf: string };
  currentStep?: { key: string; title: string };
  documentSummary: { count: number; firstFileName?: string };
  createdAt: string;
  completedAt?: string;
  availableActions: string[];
};

type DataAvailability =
  | 'available'
  | 'notProduced'
  | 'notRecorded'
  | 'partial'
  | 'expired'
  | 'restricted';

type PayloadView = {
  availability: DataAvailability;
  value?: unknown;
  schemaVersion?: string;
  downloadRef?: string;
};
```

Đây là sketch contract, chưa phải type đã commit vào source. Restriction metadata chỉ tiết lộ ở mức user được phép biết. `availableActions` hỗ trợ UX, mỗi command vẫn authorize lại khi gọi.

Detail tải riêng: summary, document metadata, submitted/effective input projections, result projection, step summaries, usage, wait và links kỹ thuật được phép. Step payload lớn tải theo step/attempt. Không trả token/callback secret/principal checkpoint hoặc local storage path.

Nếu payload lớn hơn ngưỡng đề xuất 256 KiB, DTO có preview/truncated metadata và đường tải được xác thực; ngưỡng cần kiểm chứng với schema thực tế. Output null/false/0 không được dùng truthiness để xác định availability.

### 7.4 Trạng thái nhiều chiều

Read DTO phân biệt:

- Processing: queued/running/waiting/completed/failed/cancelled và raw state.
- Business outcome: passed/findings/rejected/unknown nếu action có semantics tương ứng.
- Delivery: notConfigured/pending/delivered/failed/unknown nếu có telemetry bàn giao.

Không biến warning thành failure, không suy ra delivery thành công từ operation succeeded. Những dimension chưa có dữ liệu trả unknown/không có, không giả tạo trường trạng thái mới có vẻ authoritative.

## 8. API surface đề xuất

Tên action sau đây là hợp đồng dự kiến trong namespace `docUnderstanding`, chưa tồn tại trừ các action được ghi là reuse. Giữ conventions NocoBase và public `/api/du/v1/*` hiện có; không cần mở một REST namespace mới cho workspace.

| Action | Input chính | Output/semantics |
| --- | --- | --- |
| `getWorkspaceCapabilities` | Role đang chọn | Quyền, catalog được phép, readiness phù hợp; không expose secret |
| `listRequests` | Cursor/pageSize/filter/sort | Summary items, next cursor, asOf |
| `getRequest` | requestRef | Authorized detail projection |
| `getRequestStep` | requestRef/stepKey/attempt | Input/output/log metadata được phép, lazy load |
| `getRequestCounts` | Cùng filter/scope | Count theo nhóm, asOf |
| `saveFlowDraft` | pipelineId/expectedDraftVersion/content | Saved version, validation diagnostics |
| `validateFlowDraft` | Draft version/hash | Diagnostics có field path; không chạy action ngoài |
| `testFlowDraft` | Draft version/input/artifacts/key | Accepted test requestRef |
| `activateFlowRevision` | Draft version/hash/expectedActiveRevisionId/testRef | Published revision và pointer version |
| `submitFlowRequest` | Flow + expected revision/input/artifacts/key | Accepted requestRef; delegates execution hiện có |
| Cancel/resume | requestRef + wait/version khi áp dụng | Adapter tới existing cancel/resume hoặc workflow task action |
| Upload/download | Artifact contract hiện hữu | Reuse scope/checksum/authorization, không mở generic CRUD |
| Config/catalog/queue | Existing getConfig/listCatalog/getHealth/... | Reuse, bổ sung DTO theo nhu cầu |

Validation diagnostic: code, severity, fieldPath, stepKey, message i18n key, thông tin sửa. 409 dùng cho version/content conflict; 403/404 giữ policy truy cập hiện hành; lỗi provider có correlation ID và nội dung an toàn. HTTP accepted không dùng để báo nghiệp vụ đã thành công.

Callback và webhook là transport khác với UI polling. Không để client chọn arbitrary outbound behavior mới chỉ vì muốn nút “Export”; export file dùng artifact path có quyền.

## 9. HITL và desktop inspector

Reuse `workflowDocumentUnderstanding:task` và submit task endpoint đã đăng ký, qua adapter thống nhất với DU request detail. Read task lấy stateVersion/waitId mới nhất. Submit có explicit decision/input và expected version; xử lý conflict theo trạng thái server, không optimistic mark approved trước response.

`WaitState` hiện có inputSchema/previewData/expiresAt. UI có thể render subset schema đã công bố; phần unsupported dùng form nâng cao/JSON với server validation. Không coi mọi WAITING_INPUT là approve/reject. Form không có approved không được tự suy ra quyết định approve chỉ từ việc submit.

Task ownership/assignment và quyền đọc request là hai predicate cần làm rõ. Default thiết kế: reviewer phải có task hợp lệ, role đủ quyền resume/read với cùng tenant; không tự mở full artifact cho mọi assignee nếu hiện hữu không cho phép. Nếu nghiệp vụ muốn task-scoped access, cần thay đổi ACL có thiết kế và test riêng.

Task center là entry khác của cùng task và cùng inspector. Tái sử dụng UI theo cơ chế extension/export chính thức của custom plugin; không tạo import vòng giữa hai plugin. Nếu cần, plugin workflow truyền task adapter/context vào inspector của DU qua component contract một chiều.

Custom task type đã tồn tại; việc thay bằng Manual node không bắt buộc trong đợt UI này. Khi bổ sung human workflow mới, ưu tiên Manual node nếu đáp ứng; giữ semantics task hiện có cho request đang chạy.

## 10. Frontend architecture

Các component trách nhiệm chính: WorkspaceShell, RequestsPage, RequestInspector, DocumentPane, ResultPane, StepInspector, FlowWizard, SchemaForm, MappingEditor, ReviewPanel và SettingsPage. Đây là gợi ý decomposition; tránh tạo wrapper chỉ đổi tên một Ant component.

Phân loại state:

| Loại state | Nơi giữ | Quy tắc |
| --- | --- | --- |
| Filters/tab/selection | URL hoặc session UI khi nhạy cảm | Back/forward ổn định; URL không chứa payload |
| Server data | Query/cache layer hiện có của host nếu đủ | Key gồm actor, role, tenant, request/revision, filter |
| Draft đang nhập | Form state + server draft | Save version, conflict; không lưu file/secret localStorage |
| Pane width/density | User preference | Không ảnh hưởng contract nghiệp vụ |
| PDF/page selection | Inspector local state | Refresh payload không reset trang đang xem |

Không mặc định cài Redux hoặc thư viện query mới. Kiểm tra khả năng của host và tái sử dụng nếu đáp ứng cancel stale request, cache key và invalidation.

Polling đề xuất: detail non-terminal 3 giây khi visible; list 10 giây; terminal dừng; hidden dừng; lỗi dùng backoff có giới hạn. Nếu backend có nextPollAfter thì ưu tiên chỉ dẫn đó. Chỉ một request refresh in-flight cho mỗi query key, response cũ không ghi đè response mới hoặc data sau role switch.

Runtime adapters: v2 dùng flow context; v1 cung cấp API/locale/capabilities qua bridge phù hợp, không import `@nocobase/client` vào v2. Có thể tách shared view khỏi host hook khi cần test/context portability, nhưng không refactor toàn plugin trước khi có lý do cụ thể.

Output renderer chọn theo presentation schema hoặc kind từ revision. PDF/ảnh dùng viewer được phép trong dự án; Markdown/HTML phải sanitize theo công cụ hiện có. Không chạy HTML/script do model tạo trong app origin. File lớn mở theo nhu cầu, revoke blob URL khi đóng/đổi role, không preload toàn bộ tài liệu của list.

## 11. Dữ liệu, performance và retention

Các con số dưới đây là **kịch bản thiết kế để benchmark**, không phải tải thực đo:

| Giả định | Giá trị |
| --- | --- |
| Người dùng vận hành đồng thời | 100 |
| Detail đang mở/running | 20 |
| Request/ngày | 10.000 |
| Giờ hoạt động cao | 8 giờ/ngày |
| File trung bình | 2 file × 2 MB/request |
| Summary metadata | 4 KB/request |
| Payload/log trung bình | 100 KB/request, biến thiên lớn |
| Retention dùng cho phép tính | 30 ngày, chưa phải policy được chọn |

Từ giả định: khoảng 0,35 submit/s trung bình trong 8 giờ, peak 10× khoảng 3,5/s. 100 list poll mỗi 10 giây tạo 10 read/s; 20 detail poll mỗi 3 giây thêm 6,7 read/s. UI monitoring có thể tạo tải query lớn hơn submit nên summary projection và paging là việc đầu tiên.

Storage thô: file khoảng 40 GB/ngày hoặc 1,2 TB/30 ngày; summary khoảng 1,2 GB/30 ngày; payload/log khoảng 30 GB/30 ngày. Chưa tính output artifacts, replica, backup, index và overhead. Không lấy số này làm yêu cầu mua hạ tầng trước khi đo file thực tế.

Index candidate sau khi xem execution plan: tenant + createdAt + id cho operations; tenant + startedAt/id cho jobs nếu giữ sort hiện tại; operationId và root ref cho join; pipelineId/revision/mode khi filter thường xuyên. Schema thực tế và dialect quyết định tên/index order; tránh thêm mọi tổ hợp filter.

Khi 10×: đo p95/read IO, tối ưu query/indices và tần suất refresh trước. Khi query union/ACL không đạt mục tiêu dù tối ưu, cân nhắc summary projection bền vững rebuild được với watermark và lag hiển thị. Projection là read model, không có quyền điều khiển engine hoặc trạng thái riêng. Không cần event sourcing/microservice cho bước này.

Retention phân biệt file đầu vào, file kết quả, payload, audit quyết định và revision. UI phải biết availability sau cleanup. Cleanup chỉ xóa artifact không còn reference hợp lệ hoặc đã hết policy; request đang chạy/chờ người dùng và file có hold không bị dọn nhầm. Thời hạn và thẩm quyền xóa là quyết định sản phẩm còn mở, không mặc định 30 ngày chỉ vì phép tính.

## 12. NFR, độ tin cậy và observability

Mục tiêu đề xuất cho bộ benchmark 300.000 request metadata, 100 user đồng thời, trên cấu hình triển khai được ghi nhận:

| Thuộc tính | Mục tiêu nghiệm thu đề xuất | Ghi chú |
| --- | --- | --- |
| List metadata | p95 API ≤ 800 ms cho trang 50 dòng | Không tính download file |
| Detail metadata | p95 API ≤ 1 s | Payload lớn lazy load |
| Submit acknowledgement | p95 ≤ 1 s sau khi upload hoàn tất | Bao gồm validation/DB, không bao gồm LLM |
| Hiển thị cập nhật | ≤ 5 s ở detail đang mở trong điều kiện bình thường | Theo poll 3 s + query/render |
| Lưu draft | Có xác nhận trong 2 s sau save dưới tải benchmark | Conflict có thông báo, không mất bản đang nhập |
| Tính nhất quán | 0 request mới đọc draft mutable; 0 double decision trong test cạnh tranh | Invariant, không dùng average để che lỗi |
| Khả dụng API metadata | SLO tham khảo 99,9%/tháng | 43,2 phút error budget trong 30 ngày; chưa phải SLA cam kết |

Độ chính xác OCR/LLM và thời gian hoàn tất xử lý phụ thuộc loại tài liệu/model; đo riêng theo use case, không gộp vào SLO metadata. Usability cần test người dùng: tạo flow mẫu thành công không JSON, tìm bước lỗi tối đa hai tương tác từ detail; chưa gán thời gian hoàn thành task khi chưa có baseline.

| Failure mode | Hành vi thiết kế |
| --- | --- |
| App crash sau accepted, trước dispatch | Reconciler hiện hữu redispatch cùng stable key, không tạo request mới |
| Activate khi request đang queue | Request dùng flowRevisionId đã pin, không đọc active pointer lại |
| Provider timeout chưa rõ side effect | Giữ diagnosis/attempt, không retry mù với action không idempotent |
| Cancel đồng thời complete | Engine state/version quyết định; UI hiển thị kết quả server, không ép cancelled |
| Resume đồng thời cancel hoặc reviewer khác | Conditional transition/CAS; một kết quả thắng, bên còn lại conflict |
| Timeline update trễ | Canonical state thắng timeline; hiển thị asOf; không dùng timeline làm admission signal |
| Output tồn tại nhưng delivery lỗi | Vẫn xem được output, delivery retry có mục tiêu khi contract hỗ trợ |
| Artifact thiếu/hết hạn | Availability rõ; không làm mất metadata và audit khác |
| Config/credential mất khả dụng sau submit | Lỗi có code/dependency rõ, không sửa snapshot để chạy bằng cấu hình khác âm thầm |
| Rollout nhiều node | Schema additive và mixed-version compatibility; feature mới chỉ bật sau fleet đủ khả năng |

Log/trace dùng requestRef, operationId/jobId, flowRevisionId, workflow execution, step key và attempt. Metrics: submit accepted/rejected, queue wait, processing, human wait, list/detail latency, output size, conflict, stuck run, delivery failures, token/cost status. Không dùng request ID/tenant tùy ý làm metric label high-cardinality; dùng log/trace cho truy vết.

Chi phí hiển thị theo `costStatus` hiện có: estimated/measured/final/corrected hoặc pending. Không gọi cost estimated là số hóa đơn thực tế. Alert ngưỡng queue/stuck theo baseline và loại flow, không chọn một timeout chung cho mọi tài liệu.

## 13. Rollout và tương thích

1. **Chốt contract và test baseline.** Liệt kê mọi submit/execute/config write path, v1/v2 entry, workflow adapter và AI tool. Có fixture legacy, pipeline root, direct operation, child operation và HITL.
2. **Thêm query facade và DTO.** Triển khai Requests/Inspector có paging/quyền, giữ API cũ. Đây là read path, chưa cần đổi semantics execution.
3. **Thêm revision/snapshot layer.** Schema additive, versioned draft payload và adapters cho legacy writes. Pin snapshot cho mọi request mới trước khi cung cấp edit-active an toàn.
4. **Đưa wizard và test/activate vào UI.** Dùng cùng executor, explicit test mode, transaction publication. Management quyền rõ ràng.
5. **Hoàn thiện reviewer/integrations.** Inspector dùng từ Task Center, artifact preview, capability-specific forms và metadata usage.
6. **Tối ưu dựa trên đo đạc.** Saved views, evidence và batch/callback console khi có yêu cầu.

Backfill definition: tạo baseline revision cho pipeline hiện tại theo job có thể chạy lại an toàn/idempotent; không tự active flow trước đây disabled. Old running requests không có snapshot không thể được tuyên bố là “đã pin từ lúc gửi”. Khi cutover, drain các request bị ảnh hưởng hoặc block sửa definition tương ứng đến khi chúng kết thúc; snapshot tại thời điểm cutover chỉ là best-effort và phải ghi nhãn đúng.

Schema migrations/backfill cho thay đổi cột/index hiện hữu và dữ liệu tuân theo repo rules; collection/field mới có thể được upgrade auto-sync nhưng backfill/constraints vẫn cần trình tự rõ. Giữ reads tương thích cho legacy record. Rollback UI không xóa revisions và không đưa executor cũ lên khi còn request dùng schema nó không hiểu.

Deployment chưa được thực hiện. Khi bước triển khai feature hoàn tất, chạy test/lint/build/pack trước; việc cài package vào Docker cần xác nhận plugin version/package và stack đích theo AGENTS.local.md. Không cần thay cluster topology chỉ để cung cấp workspace.

## 14. ADR đề xuất

| ADR | Quyết định | Phương án khác và đánh đổi |
| --- | --- | --- |
| DU-01 | Modular plugin với Workflow hiện hữu | Microservices tăng vận hành, không giải quyết vấn đề UI chính |
| DU-02 | Một Requests workspace dựa trên canonical records | Hai tab operation/job dễ triển khai hơn nhưng buộc user hiểu nội bộ |
| DU-03 | Flow revision bất biến, pin ở admission | Đọc cấu hình live đơn giản hơn nhưng không bảo đảm tính nhất quán giữa các bước |
| DU-04 | Draft tách active, test snapshot riêng | Tạm bật pipeline để test có race và nguy cơ người khác dùng nháp |
| DU-05 | Read facade trên DB trước, projection khi cần | Materialized projection sớm thêm sync/backfill/lag chưa có bằng chứng cần |
| DU-06 | Form schema subset + JSON fallback | Form thủ công cho từng action nhanh lúc đầu nhưng phân kỳ nhiều loại; full schema engine quá rộng |
| DU-07 | Native task center và existing HITL | Hộp thư duyệt mới tạo task và quyết định trùng |
| DU-08 | Poll có kiểm soát trước SSE | SSE giảm độ trễ nhưng cần quản lý kết nối/HA, không phải blocker UX |
| DU-09 | Global admin-owned definitions trước | Tenant self-service cần ownership/schema/ACL mới, không suy ra từ role policy runtime |
| DU-10 | Output gốc immutable, correction riêng khi có | Sửa trực tiếp output tiện nhưng mất audit và không tái hiện được quyết định |

Mọi ADR ở trạng thái Proposed, chưa được coi là quyết định triển khai đã duyệt. Kiểm chứng bằng prototype/contract tests trước khi đóng thiết kế.

## 15. Test strategy và các quyết định còn mở

Test tập trung vào hành vi có nguy cơ sai: revision pin qua mọi entry, activation concurrency, idempotent submission, parent/child dedupe, ACL của list/detail/count/artifact, resume conflict, form schema/mapping và data availability. Dùng integration test DB cho paging/transaction/CAS; server tests chạy tuần tự theo repo. Component tests cho form dependent state, không mất note và role-switch stale response. UI end-to-end cả entry phù hợp với flow tạo → test → activate → submit → inspect → review.

Không kiểm tra khả năng phân trang chỉ với 10 rows: fixture cần trên 50 và có timestamp bằng nhau, role khác, child, mirror, test run, legacy record. Không test bất biến revision chỉ ở submit: phải sửa definition giữa hai bước và trước finalize để kiểm tra snapshot thật sự được dùng.

Quyết định còn mở không chặn tài liệu này:

| Câu hỏi | Giả định đang dùng | Nếu khác sẽ đổi gì |
| --- | --- | --- |
| Ai được thiết kế flow? | Admin/application designer; không tenant self-service | Ownership và ACL definition cần bổ sung |
| Có bắt buộc reviewer độc lập? | Chưa bắt buộc maker-checker | Thêm policy server và UI quyết định theo actor |
| Retention file/payload/audit? | Chưa chốt; 30 ngày chỉ dùng estimate | Storage lifecycle, availability, hold và export |
| Loại action ưu tiên? | Extract invoice, parse, compare, review là nhóm mẫu | Thứ tự renderer/form và bộ test tài liệu thay đổi |
| Quy mô thực tế và hạ tầng benchmark? | Kịch bản 100 user/10k request ngày | Tuning query/poll/quota, không đổi domain invariants |
| Có bắt buộc callback delivery console ngay? | Giai đoạn sau, khi contract được xác minh | Thêm delivery attempt query/retry và kiểm thử độc lập |
| Có cần page number hoặc full text search? | Cursor và metadata search | API query, index và UX pagination cần điều chỉnh |

Thiết kế đủ để chia backlog và làm prototype; các giả định phải được xác nhận trước khi chốt migration và SLO production. Không cần xin phép thêm để tiếp tục phân tích hoặc chuẩn bị thiết kế trong phạm vi đã yêu cầu.
