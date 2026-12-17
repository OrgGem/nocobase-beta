# NocoBase Pre-Baked Playwright Runner (`nocobase-playwright-runner`)

Sub-repo độc lập dùng để **đóng gói sẵn (pre-bake)** bộ thực thi Playwright cùng toàn bộ kịch bản kiểm thử (`tests/**/*.spec.ts`) vào một Docker image chuyên dụng, tương thích trực tiếp với hệ sinh thái plugin CI/Test của NocoBase:

- **`plugin-workflow-ci`**: chạy container dùng một lần (`cluster_ephemeral` hoặc `portainer_ephemeral`), tự động dọn container sau khi nhận báo cáo.
- **`plugin-test-manager`**: nhận `TestRunManifest` (`NOCOBASE_MANIFEST_URL`), đối chiếu `caseCode`, chấm diff đa tầng (`output`, `database`, `ui`), tự phát hiện test mới (`autoDiscoverCases`) và chạy lại test chập chờn (`flakyAutoRetryCount`).
- **`plugin-workflow-portainer` + `plugin-git-manager`**: tự động build lại image test qua `compose.build.yml` với chế độ `buildWaitMode = container_exit_zero` (`deployEnabled = false`).
- **`plugin-cluster-manager`**: chạy cô lập qua `launchOneShotRunner` (`Binds: []`, `no-new-privileges:true`, user không đặc quyền `pwuser`).

---

## 1. Cấu trúc Sub-repo

```text
playwright-runner/
├── .github/workflows/
│   └── build-runner-image.yml   # CI workflow tự test + build image + self-check khi đẩy lên GitHub
├── scripts/
│   ├── build-image.ps1          # Script PowerShell build, gắn tag và chạy container self-check
│   ├── build-image.sh           # Script Bash build & verify trên Linux / CI
│   └── init-standalone-repo.ps1 # Tách thư mục này thành một Git repository độc lập
├── src/
│   ├── cli/
│   │   ├── run.ts               # Entrypoint chính (`nb-playwright-runner`) khi CI kích hoạt
│   │   └── self-check.ts        # Kiểm tra image sau khi build (`nb-playwright-selfcheck`)
│   ├── fixtures/
│   │   └── nocobase-test.ts     # Playwright fixture thu thập actualOutput, UI steps, console/network errors
│   ├── config.ts                # Đọc biến môi trường & tự viết lại localhost sang tên service nội bộ Docker
│   ├── nocobase-client.ts       # HTTP client lấy manifest & gửi callback idempotent (kèm retry backoff)
│   ├── orchestrator.ts          # Điều phối vòng đời chạy Playwright -> ánh xạ báo cáo -> callback
│   ├── report-mapper.ts         # Ánh xạ kết quả sang chuẩn native / playwright_json của Test Manager
│   └── types.ts                 # Hợp đồng kiểu dữ liệu khớp với plugin-test-manager
├── tests/
│   ├── smoke/
│   │   └── health-and-api.spec.ts    # Smoke test kiểm tra API cốt lõi & ghi actualOutput
│   ├── e2e/
│   │   └── admin-shell.spec.ts       # E2E UI test mở giao diện web, chụp ảnh & kiểm tra lỗi runtime
│   └── catalog/
│       └── manifest-driven.spec.ts   # Tự thực thi thêm các API test case khai báo thuần trên UI NocoBase
├── compose.build.yml            # Stack build image cho Portainer Git Pipeline (container_exit_zero)
├── compose.runner-stack.yml     # Stack chạy test tùy chọn cho chế độ playwright_portainer
├── docker-entrypoint.sh         # Entrypoint tương thích cả CMD mặc định lẫn Cmd: ['sh', '-lc', ...]
├── Dockerfile                   # Dựa trên mcr.microsoft.com/playwright:v1.50.0-noble (không tải lại browser)
├── playwright.config.ts         # Cấu hình Playwright headless tối ưu cho Docker container
└── package.json
```

---

## 2. Phát triển & Viết thêm Test trước khi Build Image

Mỗi khi thêm kịch bản kiểm thử mới, tạo file `*.spec.ts` trong thư mục `tests/` và import `test`, `expect` từ `src/fixtures/nocobase-test`:

```ts
import { expect, test } from '../../src/fixtures/nocobase-test';

test('[TC-ORDER-01] @orders Tạo đơn hàng và đối chiếu dữ liệu đầu ra', async ({ page, request, nb }) => {
  // 1. Gắn mã case khớp với Test Case trong plugin-test-manager (hoặc để auto-discover tự tạo)
  nb.setCaseCode('TC-ORDER-01', { suiteKey: 'orders_e2e', suiteKind: 'e2e_ui' });

  // 2. Bọc thao tác trong nb.step() để ghi nhận bằng chứng tầng UI (requiredLayers: ['ui'])
  await nb.step('Mở trang đăng nhập', 'navigate', async () => {
    await page.goto(`${nb.baseUrl}/signin`);
    await expect(page.locator('body')).toBeVisible();
  });

  // 3. Ghi nhận actualOutput để Test Manager so khớp với expectedOutput + expectedDbState (Postgres)
  const resp = await request.get(`${nb.baseUrl}/api/app:getInfo`);
  const payload = await resp.json();
  nb.recordOutput({ status: resp.status(), hasVersion: Boolean(payload?.data?.version) });
});
```

Case API trong `tests/catalog/manifest-driven.spec.ts` mặc định yêu cầu HTTP 2xx và kiểm tra trực tiếp phản hồi đầu tiên, kể cả khi máy chủ chuyển hướng. Để kiểm thử mã cụ thể, khai báo `{"expectedHttpStatus": 404}` trong Diff Rules của dataset. Test Manager đưa `expectedHttpStatus` vào manifest của case. HTTP 404 chỉ đạt nếu case yêu cầu đúng mã đó. Đối chiếu nội dung phản hồi và yêu cầu bằng chứng UI vẫn áp dụng riêng.

Kiểm tra nhanh tại local trước khi đóng gói Docker image:

```powershell
Set-Location "docker/production-ha/playwright-runner"
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"
npm install
npm run typecheck
npm test
npm run selfcheck
```

---

## 3. Ba luồng Build Test Image

### Cách A: Build trực tiếp trên máy chủ Docker (PowerShell / Bash)

```powershell
.\docker\production-ha\playwright-runner\scripts\build-image.ps1 -Repository "nocobase-playwright-runner" -Tag "0.1.0"
```

Script sẽ tự động:
1. Build image `nocobase-playwright-runner:0.1.0` (kèm tag `:latest` và `:<git-short-sha>`), biên dịch TypeScript và đóng gói toàn bộ `tests/`.
2. Chạy container thử nghiệm với `--security-opt no-new-privileges:true` gọi `nb-playwright-selfcheck` để xác nhận danh sách test đã sẵn sàng.

### Cách B: Tự động Build Image qua `plugin-workflow-portainer` (Portainer Git Pipeline)

1. Nếu muốn quản lý bộ test ở một Git repo riêng, tách sub-repo bằng lệnh:
   ```powershell
   .\docker\production-ha\playwright-runner\scripts\init-standalone-repo.ps1 `
     -TargetDirectory "D:\Git\nocobase-playwright-runner" `
     -RemoteUrl "https://github.com/<org>/nocobase-playwright-runner.git"
   ```
   *(Hoặc dùng trực tiếp repo hiện tại với đường dẫn Compose `docker/production-ha/playwright-runner/compose.build.yml`).*
2. Tạo một **Git Stack** trên Portainer trỏ tới file `compose.build.yml`.
3. Trong NocoBase **Portainer Git Deploy Pipelines** (`plugin-workflow-portainer`), tạo pipeline:
   - **Build Stack**: chọn stack vừa tạo.
   - **Build Wait Mode**: `container_exit_zero` (container chạy `nb-playwright-selfcheck` xong sẽ thoát với mã `0`).
   - **Image Tag Env Name**: `IMAGE_TAG`, Template: `{{shortSha}}` (hoặc `latest`).
   - **Deploy Enabled**: `false` (chỉ build image lên Docker Engine để CI gọi).

### Cách C: Build & Push tự động bằng GitHub Actions
Khi tách ra repo GitHub độc lập, file `.github/workflows/build-runner-image.yml` sẽ tự động chạy `npm test`, build image, verify `nb-playwright-selfcheck` và đẩy lên GHCR (`ghcr.io/<owner>/nocobase-playwright-runner`) khi bật `push_registry`.

---

## 4. Gắn Image vào Luồng CI & Test Manager trên NocoBase

### Luồng 1 (Khuyên dùng): `plugin-workflow-ci` — One-shot Ephemeral Container

Vào **Plugin Settings → CI Testing & Quality Gate Workflows → Create CI Pipeline**:

| Trường cấu hình | Giá trị khuyến nghị | Ghi chú |
| --- | --- | --- |
| **Target Test Tenant** | Chọn Tenant của bạn | Đảm bảo Tenant đã cấu hình `Target Base URL` (vd: `http://nocobase-app:13000` hoặc `http://qa-app:13000`) |
| **Runner Backend** | `Cluster Manager Ephemeral Container` (`cluster_ephemeral`) hoặc `Portainer One-shot Ephemeral Container` (`portainer_ephemeral`) | Tự tạo container tạm khi chạy CI và tự xóa khi xong |
| **Ephemeral Runner Docker Image** | `nocobase-playwright-runner:0.1.0` | Hoặc `nocobase-playwright-runner:latest` |
| **Docker Network** | `nocobase-portal_default` | Phải trùng network Docker với NocoBase và ứng dụng đích |
| **Ephemeral Container Command** | *(Để trống)* | Image tự chạy `nb-playwright-runner`; hoặc điền `nb-playwright-runner --grep @smoke` nếu muốn lọc tag |
| **Extra Runner Env JSON** | `{"NOCOBASE_INTERNAL_URL":"http://nocobase-app:13000"}` | Tự động chuyển `localhost:13000` trong `NOCOBASE_MANIFEST_URL` / `NOCOBASE_REPORT_URL` sang địa chỉ nội bộ Docker |

**Các biến tùy chọn nâng cao trong `Extra Runner Env JSON`:**
- `"TARGET_NOCOBASE_TOKEN": "<jwt>"`: tiêm sẵn phiên đăng nhập vào `localStorage.NOCOBASE_TOKEN` cho các bài test giao diện Admin mà không đi qua `/signin`.
- `"BROWSER_CDP_URL": "ws://browser:3000"`: điều khiển trình duyệt qua container `browserless` có sẵn trong `docker/production-ha/docker-compose.yml` thay vì mở Chromium cục bộ trong runner.
- `"REPORT_FORMAT": "native"` *(mặc định)* hoặc `"playwright_json"`.

### Luồng 2: `plugin-test-manager` — Portainer Test Stack (`playwright_portainer`)

Nếu chạy trực tiếp từ `plugin-test-manager` mà không qua `plugin-workflow-ci`:
1. Tạo Portainer Stack từ file `compose.runner-stack.yml` (cùng mạng `nocobase-portal_default`).
2. Trong cấu hình **Test Tenant**, điền **Playwright Endpoint ID**, **Playwright Stack ID**, chọn **Playwright Wait Mode** = `Callback Webhook` (`callback`).
3. Trong **Test Suite**, chọn **Execution Connector** = `Portainer Test Stack` (`playwright_portainer`).
