# DU 2.1.1 — chuyển sang NocoBase API keys

Ngày: 29/11/2026. Nền tảng kiểm chứng: NocoBase 2.2.52 trong checkout này.

DU tăng patch từ 2.1.0 lên 2.1.1, giữ nhánh 2.x.x và thấp hơn NocoBase 2.2.52 theo quy ước phiên bản của dự án. Không có giai đoạn nhận đồng thời khóa DU cũ và khóa native.

## Chuẩn bị

1. Lập bảng consumer → service user → role → tenant → business/action → pipeline ID. Mỗi role có một tenant/profile. Các consumer khác policy cần role riêng; mỗi consumer vẫn nên có native key riêng để thu hồi độc lập.
2. Kiểm tra native `auth`, `acl`, `api-keys` đang bật. Cấp quyền quản lý API keys của NocoBase cho tài khoản cần phát hành khóa. Quyền cấu hình DU và quyền thực thi DU là hai nhóm riêng.
3. Tạo role, gán role cho service user, tạo native key qua **Settings → API keys**. Chuẩn bị cấu hình client với `Authorization: Bearer <key>` và xóa `X-API-Key`; không ghi token vào tài liệu/log.
4. Xuất metadata/profile cũ và xác nhận mapping. Khóa cũ revoked/expired không tự trở thành integration active. Không chuyển hash/raw key thành JWT.
5. Xác định workflow cần service identity: stable workflow key, user ID và role. Quyền sửa workflow đã được gán đồng nghĩa quyền sử dụng identity đó. AI tool cần context người dùng xác thực và một role DU cụ thể.

## Cửa sổ chuyển đổi

1. Dừng consumer, tạm khóa toàn bộ ingress DU và các UI/workflow/AI entry point có thể tạo tác vụ mới. Drain job cũ, xử lý các job WAITING_INPUT trước khi upgrade hoặc ghi nhận để gửi lại. Backup DB và artifact storage.
2. Cài cùng gói DU 2.1.1 trên mọi node, chạy `yarn nocobase upgrade` để sync schema mới và chạy migration thu hồi khóa DU cũ. Rolling restart từng app node và đợi healthy. Giữ ingress DU đóng trong toàn bộ thời gian còn node chạy phiên bản cũ. Không dùng `docker compose down -v`.
3. Vào **Users & permissions → Role → Document Understanding** hoặc **Document Understanding → API Keys**. Tạo policy thủ công hoặc chọn legacy profile, xem trước rồi import vào role. Import chỉ tạo policy **disabled**, không cấp runtime ACL hoặc pipeline IDs; xung đột với policy có sẵn bị từ chối.
4. Xác nhận tenant, allowlist nghiệp vụ/action, pipeline IDs, defaults/lockedFields, chọn từng runtime permission rồi bật policy. Danh sách trống từ chối quyền; `*` cho business/action phải được rà soát rõ ràng. Không tự tạo policy rộng cho root.
5. Trong **Service Config → DU workflow service identities**, gán những workflow được phép sử dụng service identity. Với UI chọn **DU execution role**; role được chọn phải thuộc người dùng và policy đang bật.
6. Cập nhật tất cả consumer sang Bearer native. `X-Tenant-Id` phải bỏ hoặc bằng tenant của policy. `X-Role`/`X-DU-Role` không thay đổi role cố định của API key.

## Kiểm chứng trước khi mở ingress

- Thử trực tiếp từng app node và qua load balancer: native key hợp lệ; missing/invalid/expired/revoked → 401; thiếu policy/quyền → 403; resource ngoài tenant/business → 404.
- Thử `/api/du/v1/*`, `/api/v1/*`, `/docs/*` dưới các prefix đó, và `docUnderstanding:*` actions. Khóa `du_live_*` bằng Bearer, `X-API-Key` đơn lẻ hoặc gửi kèm Bearer đều thất bại. Các action issue/list/revoke khóa DU đã bị gỡ.
- Chạy upload → submit → read/result/download, list/usage, cancel/resume, pipeline, workflow và AI tool. Xác nhận list/usage không chứa dữ liệu ngoài phạm vi; không sửa được artifact đã gắn operation; upload chưa gắn chỉ thuộc người tạo.
- Kiểm tra phiên dùng chế độ gộp role yêu cầu chọn một role DU. Thử role bị gỡ khỏi user hoặc policy bị tắt ở request kế tiếp. Kiểm tra thu hồi native key và đồng bộ ACL qua tất cả node HA.
- Kiểm tra bundle v1/v2, role policy save/reload, import profile disabled và quyền admin/runtime tách biệt. Xác nhận log không có lỗi runtime và audit có user/role/auth type/fingerprint, không chứa token.
- Chỉ mở ingress khi mọi node chạy gói mới và client đã chuyển đổi. Theo dõi 401/403/404/5xx, queue, usage và những client còn dùng auth cũ.

Job đã được chấp nhận lưu snapshot quyền nội bộ và có thể hoàn tất sau khi key bị thu hồi/hết hạn. Submit mới và resume kiểm tra quyền hiện tại; resume pipeline cập nhật snapshot actor cho phần chạy tiếp. Khóa bị thu hồi không phải lệnh hủy tác vụ đã nhận.

## Khôi phục khi có lỗi

Giữ ingress DU đóng, ưu tiên sửa cấu hình/policy hoặc bản vá trên cơ chế native. Không bật lại khóa DU cũ và không mở traffic qua binary cũ có fallback wildcard. Khôi phục backup nghiệp vụ không được phục hồi credential đã thu hồi thành active. Bảng khóa cũ còn tồn tại để lưu metadata, không tham gia xác thực và không có generic CRUD công khai.

Credential gọi external engine/custom HTTP và webhook secret giữ nguyên mục đích outbound/signature, không thay bằng native key của NocoBase nếu dịch vụ đích không hỗ trợ.

## Trạng thái môi trường đích

Stack đã triển khai & kiểm chứng: `nocobase-portal` (`nocobase-portal-app1-1`, `nocobase-portal-app2-1`, NocoBase `2.2.52`, nginx `127.0.0.1:13000` / `https://portal.gems.id.vn`) cùng `plugin-document-understanding@2.1.1` và `plugin-workflow-document-understanding@0.1.0` (điều phối mặc định qua NocoBase Workflow Queue `workflow-du-operation-managed` & `workflow-du-pipeline-managed`).

## Bằng chứng kiểm chứng

- Local server tests: toàn bộ test suite server của `plugin-document-understanding` và `plugin-workflow-document-understanding` (`native-auth.test.ts`, `du-rework-gateway.test.ts`, `native-workflow-queue.integration.test.ts`, ...) pass tuần tự.
- Local client tests: `PluginSettings.test.tsx`, `RolePermissionsTab.test.tsx`, `ServiceConfigTab.test.tsx`, `instructions.test.ts` pass 100%.
- `yarn eslint --fix --max-warnings=0`: 0 error, 0 warning.
- Build & pack: `plugin-document-understanding-2.1.1.tgz` và `plugin-workflow-document-understanding-0.1.0.tgz` đầy đủ bundle `client`, `client-v2`, `server`, `migrations`, `locale` và `externalVersion`.
- Live Docker HA (`nocobase-portal`): đã xác nhận `/api/du/v1/health`, chặn sửa managed workflow (`403`), từ chối `x-api-key` cũ (`401`), kiểm soát quyền nghiệp vụ theo role (`403`), `/docs/parse?sync=true`, AI Extract, tạm dừng/tiếp tục HITL qua `workflow.resume`, Pipeline Loop, kiểm toán PostgreSQL không rò rỉ secret trong `executions.context`, và giao diện Admin UI.
