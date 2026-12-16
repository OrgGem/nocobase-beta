# `plugin-test-manager` — Trung tâm Quản trị Kiểm thử E2E, Đối chiếu Diff & Phối hợp CI/n8n

`plugin-test-manager` (`0.8.1`) là plugin điều phối kiểm thử đa Tenant cho NocoBase 2.x, đóng vai trò hạt nhân thực thi và chấm điểm chất lượng giữa chuỗi build/deploy của Portainer, cổng kiểm soát CI Gate, cụm Playwright Runner đóng gói sẵn (`nocobase-playwright-runner`) và n8n 2.x.

---

## Quy trình kiểm thử hằng ngày

1. Mở **Lượt chạy**, chọn tenant, tìm theo mã lượt, nhánh, SHA hoặc nội dung commit. Link từ CI có thể mở thẳng lượt cần xem. Danh sách, kết quả và so sánh dùng chung tenant.
2. Chọn **Tạo lượt chạy**. Kiểm tra nhánh, suite và số case trước khi gửi. Smoke lấy tất cả suite đang bật gắn thẻ `smoke`. Khi không có case phù hợp, chọn phạm vi khác. API `testManager:previewRun` trả về `scopeDigest`. Gửi lại giá trị này cùng lựa chọn qua `testManager:triggerRun`. Nếu nhận 409, tải lại bản xem trước.
3. Với API khai báo trong manifest của Playwright, mặc định yêu cầu HTTP 2xx. Để kiểm tra một mã cụ thể, ví dụ 404, đặt `diffRules.expectedHttpStatus` trong dataset. Một request HTTP không chứng minh đã kiểm tra giao diện. Case yêu cầu lớp UI cần có thao tác giao diện hoặc kết quả xác nhận UI.
4. Mỗi case thuộc một nhóm thống kê. Nếu case vừa flaky vừa lệch dữ liệu, giữ trạng thái flaky và xem chi tiết trong `diffReport`. Số case được thực thi loại trừ case bị bỏ qua. Nếu không case nào chạy, tỷ lệ đạt để trống.
5. Đọc riêng kết quả test, quyết định QA và trạng thái triển khai. Với lượt do CI quản lý, mở CI Gate để duyệt thay đổi. Chạy lại case lỗi phục vụ chẩn đoán. Khi có flaky, chạy lại toàn bộ trên đúng build trước khi phát hành.

Sửa input, seed, dữ liệu chuẩn hoặc quy tắc so sánh sẽ tăng `baselineVersion` và lưu revision. Các lượt cũ có dataset nhưng thiếu dấu kiểm nội dung cần chạy lại. Khi nâng cấp PostgreSQL, xác minh khả năng tạo mới suite, case, dataset, kết quả và revision sau khi chuyển dữ liệu.

## 1. Hệ sinh thái Custom Plugins & Thành phần phối hợp

| Thành phần / Custom Plugin | Phiên bản tham chiếu | Vai trò chính trong luồng Test & CI/CD |
| :--- | :--- | :--- |
| **`plugin-git-manager`** & **`plugin-workflow-git-review`** | Custom plugins | Quản lý kho mã nguồn (`gitRepositories`, `gitAccounts`), tiếp nhận Git Webhook (`Push` / `PR` / `MR`) và đồng bộ trạng thái review code. |
| **`plugin-workflow-portainer`** | `0.7.6` | Build Docker image ứng dụng (`deployEnabled=false` khi qua Gate, xuất `buildResult.serviceArtifacts` kèm `repoDigest`, `imageConfigId`, `dockerDaemonId`), build image Playwright Runner (`compose.build.yml`), cập nhật stack QA và promote stack đích. |
| **`plugin-workflow-ci`** | `0.3.1` | Cổng kiểm soát phát hành (`workflow-ci-gate-pipeline`, `ciPipelines`, `ciGateRuns`) gồm 5 instruction: `ci-dispatch-run`, `ci-ai-triage`, `ci-publish-git-feedback`, `ci-wait-approval`, `ci-promote-deploy`. |
| **`plugin-test-manager`** | `0.8.1` | Quản lý Tenant & External PostgreSQL (`postgres-external`), schema tạm `tm_ci_*`, lease stack QA (`testQaStackLeases`), đóng băng `FrozenRunManifest`, điều phối runner, chấm Diff 3 tầng (`output`, `database`, `ui`), chống flaky (`flakyAutoRetryCount`), auto-discover case mới và duyệt baseline. |
| **`plugin-cluster-manager`** | Custom plugin | Phát sự kiện `cluster-manager:hot-reload-completed` để chạy smoke. Chế độ `cluster_ephemeral` chỉ khả dụng khi có adapter `orchestrator.launchOneShotRunner` cài riêng. |
| **`nocobase-playwright-runner`** | Pre-baked Image (`0.1.0`) | Docker image (`docker/production-ha/playwright-runner`) chứa sẵn CLI `nb-playwright-runner`, fixture `nb` và bộ `tests/**/*.spec.ts`; tự đọc manifest, chạy Playwright headless và đẩy báo cáo về `testManager:ingestResults`. |
| **`plugin-n8n`** (+ **`n8n` 2.x** & **`n8n-preview`**) | `1.3.4` | Provision workflow test runner (`n8nWorkflows:provisionTestRunner` -> `/webhook/nocobase-test-runner`), chạy flow kiểm thử API/đa hệ thống trả `n8nExecutionId`, giám sát Prometheus `/metrics` & `n8nAlertEvents`, và nhúng Readonly Execution / Visual Diff (`/workflows/demo`) qua `postMessage`. |

---

## 2. Sequence Diagram tổng thể luồng Test & CI/CD

```mermaid
sequenceDiagram
    autonumber
    participant Git as Git / QA Trigger
    participant Portainer as plugin-workflow-portainer
    participant CI as plugin-workflow-ci
    participant TM as plugin-test-manager
    participant QA as QA Stack & Tenant PG (tm_ci_*)
    participant PW as Playwright Runner / cluster-manager
    participant N8N as plugin-n8n (n8n 2.x + n8n-preview)

    Note over Git,Portainer: Giai đoạn 1 — Build & Kích hoạt CI Gate
    Git->>Portainer: Webhook Push / PR / Manual Build (deployEnabled=false)
    Portainer->>Portainer: Build app image & lưu portainerGitPipelineRuns + serviceArtifacts
    Portainer-->>CI: Hook afterSave kích hoạt ciPipelines (ci-dispatch-run)

    Note over CI,QA: Giai đoạn 2 — Chuẩn bị môi trường QA cô lập (test-manager-prepare-env)
    CI->>TM: Tạo TestRun & chạy workflow test-manager-execution-pipeline
    TM->>TM: Lấy lease trên testQaStackLeases (tránh đụng QA stack dùng chung)
    TM->>QA: Tạo ephemeral schema tm_ci_<tenant>_<runId> trên External PG
    TM->>Portainer: Cập nhật QA Stack đúng service image digest + gắn schema tm_ci_*
    Portainer-->>TM: Xác nhận QA Stack healthy & khớp RepoDigest/imageConfigId
    TM->>TM: Đóng băng FrozenRunManifest & tạo scopedCallbackToken

    Note over TM,N8N: Giai đoạn 3 — Điều phối & Thực thi kiểm thử (test-manager-dispatch-cases)
    alt Chạy E2E bằng Pre-baked Playwright Runner (cluster_ephemeral / portainer_ephemeral)
        TM->>PW: Khởi chạy container one-shot với NOCOBASE_MANIFEST_URL + token
        PW->>TM: Kéo manifest (GET /api/testManager:manifest hoặc POST /api/testManager:issueRunnerManifest)
        PW->>QA: Thực thi tests/**/*.spec.ts (Playwright UI + API trên QA Stack)
        PW->>TM: Gửi báo cáo (POST /api/testManager:ingestResults + header x-test-callback-token)
    else Chạy tích hợp đa hệ thống qua n8n (outbound_webhook)
        TM->>N8N: POST /webhook/nocobase-test-runner (manifest + callbackUrl + callbackToken)
        N8N-->>TM: Trả ack { n8nInstanceId, n8nWorkflowId, n8nExecutionId }
        N8N->>QA: Gọi API đích / hệ thống liên quan theo workflow n8n
        N8N->>TM: Callback POST /api/testManager:ingestResults (kèm x-test-callback-token)
        TM-->>N8N: QA xem từng bước execution readonly qua n8n-preview (/workflows/demo)
    end

    Note over TM,Portainer: Giai đoạn 4 — Chấm Diff 3 tầng, Dọn dẹp & Quyết định Promote
    TM->>QA: Chụp snapshot dữ liệu & kiểm tra schema tm_ci_* (test-manager-evaluate-diff)
    TM->>TM: Đối chiếu Output / Database / UI Diff, auto-discover case, retry nếu flaky
    TM->>QA: Dọn ephemeral schema tm_ci_* & nhả khóa testQaStackLeases (cleanupPending)
    TM-->>CI: Phát sự kiện test-manager:run-completed (testVerdict)
    CI->>CI: Chạy ci-ai-triage (phân tích lỗi) & ci-publish-git-feedback (comment/status về Git)
    alt Chỉ lệch baseline (diff_mismatch) & bật manual_on_diff_mismatch
        CI->>CI: Chờ QA duyệt tại ci-wait-approval (cập nhật revision baseline nếu đồng ý)
    end
    CI->>Portainer: Chạy ci-promote-deploy (deploy image đã xác minh lên Production Stack)
```

---

## 3. Chi tiết công việc từng Custom Plugin theo từng bước xử lý

### Bước 1 — Tiếp nhận sự kiện & Build Artifact (`plugin-git-manager`, `plugin-workflow-portainer`)
1. **`plugin-git-manager` / `plugin-workflow-git-review`**:
   - Nhận webhook từ GitHub/GitLab, tạo bản ghi review hoặc kích hoạt pipeline theo nhánh cấu hình (`protectedBranches`).
2. **`plugin-workflow-portainer`**:
   - Khi bật CI Gate (`deployEnabled=false`), pipeline Portainer chỉ thực hiện build và xuất ra danh sách artifact (`serviceName`, `image`, `repoDigest`, `imageConfigId`, `architecture`, `os`, `dockerDaemonId`).
   - Ghi bản ghi vào `portainerGitPipelineRuns` làm đầu vào kích hoạt tự động cho `plugin-workflow-ci` và `plugin-test-manager`.

### Bước 2 — Kích hoạt CI Gate (`plugin-workflow-ci`)
- Lắng nghe `portainerGitPipelineRuns.afterSave` và `cluster-manager:hot-reload-completed`.
- Tạo bản ghi `ciGateRuns` chống trùng theo `deliveryKey` và chạy workflow `workflow-ci-gate-pipeline`:
  - Node `ci-dispatch-run`: tạo `testRuns` tương ứng trong `plugin-test-manager` và chờ kết quả qua sự kiện hoàn tất.

### Bước 3 — Dựng môi trường QA cô lập (`plugin-test-manager`)
- Instruction **`test-manager-prepare-env`** (thuộc `test-manager-execution-pipeline`):
  1. Thu thập khóa `testQaStackLeases` theo `(portainerInstanceId, qaEndpointId, qaStackId)` để mỗi thời điểm chỉ một run chiếm dụng stack QA.
  2. Khởi tạo schema cô lập `tm_ci_<tenant>_<runId>` trên External PostgreSQL của Tenant (`postgres-external`), tách biệt hoàn toàn khỏi DB `main` của NocoBase.
  3. Gọi Portainer cập nhật `qaStackId` với image tag/digest vừa build và biến môi trường schema đích; chờ đến khi tất cả container trong `qaAppServices` đạt `healthy` và khớp `repoDigest` / `imageConfigId`.
  4. Đóng băng cấu hình case/dataset (`FrozenRunManifest`) và sinh `scopedCallbackToken` riêng cho lượt chạy.

### Bước 4 — Thực thi kiểm thử theo chế độ Runner (`plugin-test-manager`, `plugin-cluster-manager`, `plugin-n8n`)
Instruction **`test-manager-dispatch-cases`** điều phối tùy theo cấu hình Suite / Tenant:
- **Chế độ Container E2E (`cluster_ephemeral` / `portainer_ephemeral`)**:
  - Adapter tùy chọn `launchOneShotRunner` hoặc **`plugin-workflow-portainer`** khởi chạy image `nocobase-playwright-runner` với `NOCOBASE_MANIFEST_URL`, `NOCOBASE_REPORT_URL`, `NOCOBASE_REPORT_TOKEN`.
  - Container runner thực thi `tests/**/*.spec.ts` chống lại QA Stack (hoặc `qaTargetUrl`), thu thập `actualOutput` + `uiAssertions` rồi POST về `POST /api/testManager:ingestResults` với header `x-test-callback-token`.
- **Chế độ Webhook / Workflow (`outbound_webhook` + `plugin-n8n`)**:
  - Mẫu mặc định chỉ kiểm tra `GET /api/app:getInfo`. Các case khác cần bước thực thi riêng. Với workflow đã tạo, giữ lại tùy chỉnh và cập nhật payload báo cáo v2 theo README của plugin n8n.
  - Người dùng bấm **`Provision Test Runner`** trong **`plugin-n8n`** để tự động dựng workflow mẫu `/webhook/nocobase-test-runner` (hoặc tùy chỉnh thêm bước gọi nhiều hệ thống).
  - **`plugin-test-manager`** gửi manifest tới webhook của n8n; n8n trả về `{ n8nInstanceId, n8nWorkflowId, n8nExecutionId }` để **`plugin-test-manager`** gắn link truy vết trực tiếp.
  - Sau khi flow kiểm thử hoàn tất, n8n callback kết quả về `POST /api/testManager:ingestResults`. QA có thể mở Drawer trong **`plugin-test-manager`** hoặc **`plugin-n8n`** để xem từng node chạy thực tế trên **`n8n-preview`** (`/workflows/demo` qua `openExecutionPreview`).

### Bước 5 — Chấm Diff 3 tầng, Chống Flaky & Dọn tài nguyên (`plugin-test-manager`)
- **`test-manager-evaluate-diff`** (và nhận callback từ `testManager:ingestResults`):
  1. So sánh **`actualOutput`** (tầng JSON/API), **`database`** (snapshot truy vấn trên schema `tm_ci_*`), và **`uiAssertions`** (bằng chứng DOM/Playwright bước `nb.step()`).
  2. Nếu case thất bại nhưng bật `flakyAutoRetryCount`, tự động kích hoạt chạy lại lượt mới với bằng chứng đầy đủ.
  3. Nếu `autoDiscoverCases` bật, tự ghi nhận case mới từ báo cáo runner vào catalog `testCases` của Tenant.
  4. Xóa schema `tm_ci_*`, đánh dấu/giải phóng `testQaStackLeases`, dọn container one-shot (theo dõi qua `cleanupPending`), sau đó phát sự kiện `test-manager:run-completed`.

### Bước 6 — AI Triage, Phản hồi Git & Thăng cấp Production (`plugin-workflow-ci`, `plugin-workflow-portainer`)
1. **`ci-ai-triage`**: phân tích stack trace, console/network errors và diff mismatch để tóm tắt nguyên nhân lỗi.
2. **`ci-publish-git-feedback`**: ghi outbox (`ciGitFeedbackOutbox`) đẩy commit status / PR comment trở lại Git thông qua `plugin-git-manager`.
3. **`ci-wait-approval`**: nếu cấu hình `manual_on_diff_mismatch` và lỗi chỉ do lệch dữ liệu baseline (`diff_mismatch`), tạm dừng chờ QA xác nhận duyệt hoặc cập nhật revision dataset mới.
4. **`ci-promote-deploy`**: khi đạt điều kiện pass hoặc đã duyệt, gọi **`plugin-workflow-portainer`** cập nhật stack Production bằng đúng image digest đã kiểm chứng.

---

## 4. Hợp đồng API & UI Blocks chính

- **API điều phối runner (`plugin-test-manager`)**:
  - `POST /api/testManager:issueRunnerManifest`: cấp manifest & `scopedCallbackToken` theo `runId` + `groupId` khi run ở trạng thái `waiting_callback`.
  - `POST /api/testManager:ingestResults` (header `x-test-callback-token`): tiếp nhận kết quả từng lô (`attempt`, `reportId`, `sequence`, `groupFinished`, `cases[]`) theo cơ chế idempotent.
- **UI Blocks nhúng vào NocoBase Page**:
  - Từ `plugin-test-manager`: `TestPipelineMonitorBlock`, `TestReportOverviewBlock`, `TestDiffInspectorBlock` (cả v1 Schema & v2 FlowEngine).
  - Từ `plugin-n8n`: `N8nOperationsOverviewBlock` và `N8nWorkflowViewerBlock` (nhúng Readonly Workflow/Execution viewer từ `n8n-preview`).

---

## 5. Lưu ý vận hành HA & Tránh lỗi thường gặp

1. **Rolling restart tuần tự trên cụm HA nhiều app node (`app1`, `app2`)**:
   - Không chạy `docker restart app1 app2` đồng thời khi container khởi động bằng `yarn start --quickstart`: hai tiến trình `Sequelize.sync()` chạy DDL (`showIndex` / `ALTER`) song song trên cùng một PostgreSQL có thể làm một node gặp lỗi `Cannot read properties of null (reading '1')` và kẹt ở trạng thái `maintaining` (`unhealthy`). Luôn restart từng node một và đợi `healthy` trước khi restart node kế tiếp.
2. **Tách biệt URL trình duyệt và URL nội bộ Docker**:
   - **Playwright Runner**: đặt `APP_PUBLIC_URL` tới địa chỉ truy cập được từ trong container (hoặc dùng tính năng tự đổi `localhost` sang service DNS Docker trong `src/config.ts`).
   - **`plugin-n8n`**: đặt `baseUrl` / `previewUrl` là địa chỉ mở trên trình duyệt host (ví dụ `http://localhost:5678`, `http://localhost:5679`) và đặt `internalUrl` / `previewInternalUrl` là địa chỉ mạng Docker nội bộ (`http://n8n:5678`, `http://n8n-preview:5678`) để server NocoBase kiểm tra `/healthz`, `/metrics` và `/workflows/demo` chính xác.
3. **Thứ tự cài đặt / nâng cấp đồng bộ**:
   - Cài đặt hoặc nâng cấp `plugin-test-manager`, `plugin-workflow-portainer` và `plugin-n8n` trước `plugin-workflow-ci`; kiểm tra `docker/production-ha/playwright-runner` tại [README.md](../../docker/production-ha/playwright-runner/README.md) và cấu hình Gate tại [plugin-workflow-ci/README.md](../plugin-workflow-ci/README.md).
