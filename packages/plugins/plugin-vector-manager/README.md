# Vector Manager 0.2.0

NocoBase **2.x** custom plugin with legacy v1 and modern v2 clients. Requires companion controller **0.2.0** from [`docker/production-ha/vector`](../../../docker/production-ha/vector). Upstream packages are unchanged.

**Hướng dẫn tiếng Việt:** [tìm log, phân quyền, kết nối và sửa YAML](docs/user-guide.vi.md). Bản 0.2.0 đã được cài và kiểm thử trên portal NocoBase 2.2.52, cả hai node HA; xem [báo cáo nghiệm thu ngày 04/12/2026](docs/verification-0.2.0.vi.md).

## Features

- Search PostgreSQL logs by time, exact service, severity and message substring; inspect JSON details.
- Observe Vector health, metrics, container status and log ingestion.
- Start/stop/restart the configured Vector container with ACL, confirmation and audit.
- Configure the shared controller URL and encrypted management token dynamically.
- Validate, apply and restore YAML revisions with health checks and automatic rollback on failure.
- Separate View logs, Control Vector and Configuration permissions; English, Vietnamese and Chinese UI.

Logs, audit and YAML revisions live in the dedicated Vector PostgreSQL DB. The new private NocoBase collection `vectorManagerSettings` stores URL, encrypted token, revision and updater ID. Run NocoBase upgrade to sync it. Generic collection API access is blocked, including for root; use dedicated configuration actions.

## Cài đặt Docker và plugin

Luồng dữ liệu: Docker stdout/stderr → Vector → companion controller → PostgreSQL log. Giao diện NocoBase gọi API của plugin qua ACL; plugin gọi controller bằng management token. Plugin không kết nối trực tiếp Docker socket hay PostgreSQL log.

Từ thư mục gốc repository, chạy bằng PowerShell 7:

```powershell
Set-Location docker/production-ha/vector
./init.ps1
# Kiểm tra VECTOR_SOURCE_PROJECT và NOCOBASE_NETWORK trong .env trước khi khởi động.
docker compose -f compose.yml config --quiet
docker compose -f compose.yml build controller
docker compose -f compose.yml up -d --no-build
docker compose -f compose.yml ps
Invoke-RestMethod http://127.0.0.1:18790/health
```

Controller và docker-reader dùng chung image; build `controller` một lần để tránh hai lượt build cùng ghi một tag. `init.ps1` tạo `.env` và `.secrets/ingest-token`; chạy lại sẽ giữ secret hiện có và bổ sung khóa mã hóa nếu thiếu. Không commit hai file này.

Cài/bật gói `plugin-vector-manager-0.2.0.tgz` trong **Plugin Manager** của NocoBase. Khi nâng bản đã cài, có thể dùng CLI trong app container:

```powershell
docker cp ./packages/plugins/plugin-vector-manager/plugin-vector-manager-0.2.0.tgz nocobase-portal-app1-1:/tmp/plugin-vector-manager-0.2.0.tgz
docker exec nocobase-portal-app1-1 yarn nocobase pm update /tmp/plugin-vector-manager-0.2.0.tgz
docker exec nocobase-portal-app1-1 yarn nocobase upgrade
```

Chạy đoạn nâng plugin từ gốc repository. Tên container là ví dụ của portal hiện tại. Với HA, gói plugin phải có trên cả hai node; portal hiện tại dùng chung plugin storage. `upgrade` đồng bộ collection lưu kết nối. Chuẩn bị biến môi trường bên dưới rồi recreate từng node, chờ node trước healthy mới tiếp tục node sau. Sao lưu plugin, DB, env, khóa mã hóa và cấu hình Vector trước khi nâng cấp; giữ nguyên volume DB/buffer/config.

## Biến môi trường

### Trên các node NocoBase

Configure both NocoBase nodes:

```dotenv
VECTOR_MANAGER_URL=http://vector-controller:8790
VECTOR_MANAGER_TOKEN=<controller management token>
VECTOR_MANAGER_ALLOWED_ORIGINS=http://vector-controller:8790
VECTOR_MANAGER_ENCRYPTION_KEY=<same random secret of at least 32 characters on both nodes>
```

| Biến | Ý nghĩa và yêu cầu |
| --- | --- |
| `VECTOR_MANAGER_URL` | Origin controller dùng khi chưa lưu kết nối trong DB; ví dụ `http://vector-controller:8790`. Không thêm `/api`, query, user/password vào URL. Origin này luôn được phép. |
| `VECTOR_MANAGER_TOKEN` | Management token trùng với controller, tối thiểu 32 ký tự; dùng làm giá trị ban đầu. Không dùng ingest token. |
| `VECTOR_MANAGER_ALLOWED_ORIGINS` | Danh sách origin bổ sung, cách nhau bằng dấu phẩy, ví dụ `http://vector-controller:8790,https://vector-control.example.com`. |
| `VECTOR_MANAGER_ENCRYPTION_KEY` | Khóa mã hóa kết nối, tối thiểu 32 ký tự và giống nhau trên mọi node; `init.ps1` tạo 64 ký tự hex ngẫu nhiên. |
| `APP_KEY` | Khóa NocoBase hiện có, chỉ được dùng làm fallback khi không đặt khóa chuyên dụng trên; cũng phải đủ 32 ký tự. Không cần đổi APP_KEY để cài plugin. |

File `.env` chỉ cung cấp giá trị nội suy cho Compose; container phải nhận các biến qua `environment`. [`nocobase.override.yml`](../../../docker/production-ha/vector/nocobase.override.yml) đã khai báo chúng cho `app1` và `app2`. Áp dụng với compose và env đang dùng của NocoBase, cùng `.env` của Vector, bằng đường dẫn tuyệt đối:

```powershell
$portalCompose = 'C:/Users/Gem/nocobase-portal/compose.ha.yml'
$portalEnv = 'C:/Users/Gem/nocobase-portal/.env'
$vectorEnv = 'D:/Git/nocobase-beta-port/docker/production-ha/vector/.env'
$vectorOverride = 'D:/Git/nocobase-beta-port/docker/production-ha/vector/nocobase.override.yml'
docker compose --env-file $portalEnv --env-file $vectorEnv -f $portalCompose -f $vectorOverride config --quiet
docker compose --env-file $portalEnv --env-file $vectorEnv -f $portalCompose -f $vectorOverride up -d --no-deps --force-recreate app1
# Chờ app1 healthy rồi mới chạy lệnh tiếp theo.
docker compose --env-file $portalEnv --env-file $vectorEnv -f $portalCompose -f $vectorOverride up -d --no-deps --force-recreate app2
```

Thay các đường dẫn/tên service cho môi trường khác. Giữ cùng bộ compose/env khi vận hành về sau để không làm mất cấu hình override. Portal hiện tại đã đưa các biến vào environment chung của compose chính.

### Trong `.env` của companion stack

| Biến | Mặc định / cách dùng |
| --- | --- |
| `VECTOR_IMAGE` | `timberio/vector:0.63.0-debian`; nên pin image/digest đã kiểm thử. |
| `VECTOR_SOURCE_PROJECT` | `nocobase-portal`; chỉ thu log container thuộc Compose project này. |
| `NOCOBASE_NETWORK` | `nocobase-portal_default`; external Docker network phải tồn tại và app NocoBase phải tham gia. |
| `VECTOR_CONTAINER` | `nocobase-vector`; container Vector duy nhất được controller điều khiển. |
| `VECTOR_MANAGER_PORT` | `18790`; publish controller vào **127.0.0.1** của host, cổng nội bộ vẫn là `8790`. |
| `VECTOR_RETENTION_DAYS` | `7`, cho phép `1–30`; giữ log theo thời điểm nhận. |
| `VECTOR_DB_PASSWORD` | Mật khẩu PostgreSQL log, được init tạo ngẫu nhiên. |
| `VECTOR_INGEST_TOKEN` | Token riêng cho Vector gửi log; được init ghi vào `.secrets/ingest-token`. |
| `VECTOR_MANAGER_TOKEN` | Token quản trị controller, phải khác ingest token và khớp với kết nối NocoBase. |
| `VECTOR_MANAGER_ENCRYPTION_KEY` | Được chuyển vào NocoBase qua override, không phải mật khẩu PostgreSQL hay token Vector. |
| `VECTOR_MANAGER_ALLOWED_ORIGINS` | Được chuyển vào NocoBase qua override; giới hạn nơi quản trị viên được kết nối. |
| `VECTOR_LOG` | Tùy chọn, mặc định `info`; mức log nội bộ của tiến trình Vector. |

Script init yêu cầu bốn secret trong `.env` có dạng 64 ký tự hex ngẫu nhiên. Đổi ingest token thì chạy lại init và recreate Vector/controller; đổi management token thì recreate controller, cập nhật token trên trang Configuration và cập nhật env dự phòng của NocoBase. Đổi mật khẩu PostgreSQL của volume đã có dữ liệu phải đồng bộ mật khẩu trong DB; chỉ đổi env không tự đổi tài khoản DB.

Thay env cần recreate service liên quan. Kết nối đã **Save** trong DB có ưu tiên hơn `VECTOR_MANAGER_URL/TOKEN`; sửa hai biến này không ghi đè kết nối đã lưu. Khóa mã hóa/allowlist vẫn lấy từ env. Backup khóa cùng DB; đổi khóa cần nhập lại management token. Token được mã hóa AES-256-GCM, gắn với origin và không trả lại trình duyệt.

## Kết nối controller trong giao diện

1. Mở **Settings → Vector Manager → Configuration → Controller connection** bằng role có quyền Configuration.
2. Nhập URL controller. Cùng Docker network dùng `http://vector-controller:8790`; controller trên máy khác dùng origin HTTPS đã thêm vào allowlist của cả hai node.
3. Nhập management token. Cùng origin có thể để trống để giữ token hiện tại; đổi origin bắt buộc nhập token mới.
4. Bấm **Test connection**, kiểm tra trạng thái, rồi **Save connection** và xác nhận.
5. Kiểm tra trang Logs/Runtime nhận dữ liệu từ controller vừa lưu. Thay đổi có hiệu lực trên cả hai node mà không restart NocoBase.

Không dùng `localhost:18790` từ app container để trỏ vào host: `localhost` lúc đó là chính container NocoBase. Cổng `8686` là API Vector, không phải API companion mà plugin yêu cầu. Save connection tải YAML từ controller mới và thay bản nháp hiện tại.

The UI connects only to allowlisted HTTP(S) origins, rejects redirects and requires a new token when changing origin. Use HTTPS for remote controllers. Enter the companion URL, not Vector's API on port 8686. The connection is shared by all roles and HA nodes, not a per-user profile or multi-instance fleet. Environment values remain the fallback until a verified connection is saved.

## Tìm log và phân quyền

Mở **View logs → Logs**, chọn khoảng giờ, **Level = Error**, service chính xác (ví dụ `app1`) và từ khóa/mã request, rồi **Search**. **View** mở chi tiết, **Older** tải trang cũ. Tìm thêm level **Fatal**; nếu không thấy, bỏ bộ lọc level để tìm cả log chưa chuẩn hóa. Mặc định là 24 giờ gần nhất; một truy vấn tối đa 31 ngày, trong dữ liệu còn được lưu. Từ khóa là chuỗi con, không phải regex.

Vào **Users & Permissions → Roles & Permissions → chọn role → Permissions → System → Plugin settings**, cho phép vào cấu hình plugin rồi mở nhóm **Vector Manager** và chọn riêng quyền con:

| Role | View logs | Control Vector | Configuration |
| --- | --- | --- | --- |
| Log Viewer | Có | Không | Không |
| Vector Operator | Có | Có | Không |
| Vector Config Admin | Có | Có | Có |
| Người dùng thông thường | Không | Không | Không |

Gán người dùng ở tab Users và chuyển sang đúng role để kiểm tra. Kiểm tra từng quyền con sau khi bấm checkbox dòng cha. Viewer không cần quyền cài/xóa plugin hoặc sửa giao diện. Mở **Control Vector → Runtime** để Start/Stop/Restart và xác nhận; **Audit** ghi người thực hiện, thời điểm và kết quả. Stop ngừng thu log mới, dữ liệu DB cũ vẫn xem được.

## Sửa YAML và khôi phục

1. Mở **Configuration → Vector YAML** và chỉnh bản đang tải. Ví dụ đổi `sinks.log_database.batch.max_events` từ `100` xuống `50`.
2. Bấm **Validate YAML**. Sửa tiếp sau khi validate sẽ yêu cầu validate lại.
3. Bấm **Apply configuration** và xác nhận restart Vector. Backend kiểm tra lại trước khi ghi.
4. Xem **Configuration history** có trạng thái `applied`, kiểm tra Vector healthy và log mới tiếp tục đến.
5. Muốn khôi phục, chọn **Restore revision** ở bản đã áp dụng hoặc baseline ban đầu, rồi xác nhận. Một revision mới được ghi lại.

| Được chỉnh trong editor | Được bảo vệ bởi cấu hình triển khai |
| --- | --- |
| Transform inline `remap`/`filter`; inputs của sink log; batch, buffer, request; chu kỳ internal metrics | Docker source/proxy, sink destination, API, `data_dir`, secret provider; không thêm source/exec/Lua hoặc đọc file/secret từ transform |

Batch cần giữ `max_events` trong `1–100` và `max_bytes` trong `1–1048576`. Không dán token vào YAML. Thay đổi các trường hạ tầng được bảo vệ cần thực hiện trong cấu hình triển khai ngoài editor.

Validate chạy đúng image ID của Vector trong container tạm, không mạng/secret, config read-only, RAM 256 MiB và timeout 15 giây. `vector validate --no-environment` kiểm tra cú pháp/topology; cần kiểm tra log thực tế sau apply để xác nhận pipeline.

Controller lưu audit và YAML trước khi thay file, restart và kiểm tra health. Nếu health thất bại, tự khôi phục file cũ và restart: `rolled_back` nghĩa là đã khôi phục và healthy; `rollback_failed` cần xử lý Docker/config. Sau crash, controller phục hồi file và đánh dấu `recovery_required`; apply/restore một revision để xác nhận tiến trình đã nạp lại.

Xung đột revision hoặc timeout: reload cấu hình, xem history/runtime trước khi gửi lại. UI hiển thị 20 revision mới nhất. Chạy một controller replica; apply/rollback/control được xử lý tuần tự. Volume `vector-config` được seed từ `vector.yaml` chỉ khi chưa có file active; sửa file mẫu trong repo không tự cập nhật cấu hình đã lưu.

## Xử lý lỗi kết nối/cấu hình

| Triệu chứng | Cách kiểm tra |
| --- | --- |
| HTTP 403 hoặc không thấy trang | Role hiện hành và ba quyền con; quyền API được kiểm tra ở backend. |
| `Controller origin is not allowed` | Thêm đúng scheme/host/port vào allowlist của cả hai node rồi recreate node; URL chỉ chứa origin. |
| Không kết nối được / token bị từ chối | Docker network/DNS, controller healthy, management token đúng; không dùng ingest token hoặc cổng Vector 8686. |
| `Unable to decrypt controller credential` | Khóa mã hóa phải đúng và giống nhau trên hai node; khôi phục khóa hoặc nhập lại management token rồi Save. |
| HTTP 409 khi Save/Apply | Có revision mới; reload và đối chiếu thay đổi trước khi lưu lại. |
| Validate từ chối YAML | Xem lỗi cú pháp/VRL và phạm vi được chỉnh; giữ nguyên trường hạ tầng. |
| Healthy nhưng không có log mới | Kiểm tra project nguồn, thời gian/service/level lọc, sink/Vector log và DB; health không chứng minh mọi sự kiện đã được ghi. |

## Permissions and APIs

Parent menu: `pm.plugin-vector-manager.access` (no API capabilities). Children use the same prefix with `.view`, `.control`, `.configure`. Viewers get view; operators view+control; configuration administrators all three. Configuration permission can restart Vector during apply/rollback and switch the shared log source, but does not grant standalone stop/start. Backend ACL applies independently of UI buttons.

Existing `pm.*` grants include new snippets unless denied: review roles during upgrade. Log permission covers the whole configured source project. Service/time filters are not tenant or role authorization boundaries.

All actions below use prefix `vectorManager:`. Raw HTTP/APIClient uses a flat JSON body; resource SDK uses `{ values: body }`. Actor identity always comes from authentication.

| Action | Method | Body / purpose |
| --- | --- | --- |
| overview | GET | Health, summary, metrics and control capability |
| logs | GET | Query: from, to, level, service, q, limit (1–100), cursor |
| audit | GET | Latest 100 operations |
| control | POST | `{ operation, requestId }` |
| connection | GET | Masked connection, allowlist, revision |
| testConnection | POST | `{ url, password? }` |
| saveConnection | POST | `{ url, password?, revision }`; verifies before saving |
| config | GET | YAML/hash, recovery flag and latest 20 revisions |
| validateConfig | POST | `{ yaml }` |
| applyConfig | POST | `{ yaml, baseHash, requestId }` |
| rollbackConfig | POST | `{ revision, baseHash, requestId }`; server loads saved YAML |

Blank password retains the token only for the same origin. YAML/password action inputs are scrubbed before ACL and response logging. Never paste literal secrets into YAML. Log/audit list envelopes are `{ data: [...], meta: { nextCursor } }`; other actions return an object under `data`. A timeout has an uncertain outcome: reload history/status before retrying. Identical request IDs are not executed twice.

## Validation and packaging

Run server tests sequentially from the repository root in PowerShell:

```powershell
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/plugin.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/server/__tests__/connection.test.ts --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/Dashboard.test.tsx --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/Configuration.test.tsx --run
yarn test packages/plugins/plugin-vector-manager/src/client/__tests__/registration.test.ts --run
node packages/plugins/plugin-vector-manager/scripts/typecheck.mjs
yarn eslint --fix "packages/plugins/plugin-vector-manager/src/**/*.{ts,tsx}"
yarn nocobase build plugin-vector-manager --no-dts
```

After successful build, run `npm pack` from this directory. Verify client, client-v2, server, externalVersion, collection definitions and all three locales under `dist`. Local tests do not replace UI/API verification on the destination instance. See [Vietnamese user guide](docs/user-guide.vi.md). The observed host is 2.2.52; metadata `2.x` does not prove compatibility with every patch or NocoBase 3.
