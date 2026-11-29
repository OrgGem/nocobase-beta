**Kế hoạch chuyển Document Understanding sang NocoBase API keys**

Ngày: 29/11/2026. Trạng thái: đã triển khai source cho DU 2.1.1; đã qua kiểm chứng local (49 server tests, 8 client tests, TypeScript phạm vi DU, lint và build). Chưa cài lên Docker. Xem `nocobase-api-keys-cutover.md` để chuyển đổi.

Quyết định đã được người dùng chốt: **chuyển ngay sang API keys NocoBase, cập nhật đồng loạt client; không chạy song song khóa DU cũ**.

Baseline hiện tại: NocoBase 2.2.52; manifest DU trong working tree đã là 2.1.0. DU đang có nhiều thay đổi chưa commit về workflow queue, pipeline và lịch sử chạy. Triển khai phải dựa trên baseline được chốt tại thời điểm bắt đầu, giữ nguyên các thay đổi đó; không dùng bản 2.0.0 trong báo cáo khảo sát trước làm baseline phát hành.

**Kết quả cần đạt**

- Client bên ngoài dùng `Authorization: Bearer <NocoBase API key>` trên các URL DU hiện có.
- Cấp, thời hạn và thu hồi khóa do `@nocobase/plugin-api-keys`/auth NocoBase quản lý; DU không phát hành secret mới.
- Quyền DU được cấu hình theo role: tenant, business/action, pipeline, các giá trị mặc định và trường bị khóa.
- Cùng định danh và quyền được áp dụng tại gateway, UI/admin actions, AI tool và điểm bắt đầu workflow.
- Mọi `du_live_*` bị từ chối sau chuyển đổi, kể cả khi được gửi bằng Bearer. Không có fallback sang auth cũ.
- Lịch sử operation/job/artifact và contract nghiệp vụ được bảo toàn. Credential gọi external engine, webhook signature và cơ chế workflow queue hiện có giữ nguyên mục đích.

**Bằng chứng xác định phạm vi**

| Vị trí hiện tại | Điểm cần thay đổi |
|---|---|
| [Gateway resolver](/D:/Git/nocobase-beta-port/packages/plugins/plugin-document-understanding/src/server/routes/du-gateway-router.ts:76) | Tự verify JWT/tìm user; chưa dùng blacklist/role policy; tạo business/action `*`; tenant từ header. |
| [Gateway mount](/D:/Git/nocobase-beta-port/packages/plugins/plugin-document-understanding/src/server/plugin.ts:53) | Router chạy trước `dataSource`, nên không được giả định pipeline auth/ACL đã chạy. |
| [DU key collection](/D:/Git/nocobase-beta-port/packages/plugins/plugin-document-understanding/src/server/collections/api-keys.ts:13) | Profile nghiệp vụ đang nằm cùng hash khóa; phải chuyển policy trước khi bỏ issuer. |
| [Admin actions](/D:/Git/nocobase-beta-port/packages/plugins/plugin-document-understanding/src/server/actions.ts:118) | Các thao tác list/get/cancel/resume/usage có tenant `*`; submit tự tạo principal `*`, multipart dùng tenant `default`. |
| [Workflow instruction](/D:/Git/nocobase-beta-port/packages/plugins/plugin-document-understanding/src/server/workflow/DocumentUnderstandingInstruction.ts:187) | Tự tạo principal `nocobase_user` không user, tenant default, quyền `*`. |
| [AI tool](/D:/Git/nocobase-beta-port/packages/plugins/plugin-document-understanding/src/server/tools/document-understanding-tool.ts:118) | Bỏ qua `_ctx` và truyền user là undefined cho pipeline. |
| [UI API Keys](/D:/Git/nocobase-beta-port/packages/plugins/plugin-document-understanding/src/client-v2/components/ApiKeysTab.tsx:22) | Đang gọi issue/list/revoke API của DU. |
| [Run history](/D:/Git/nocobase-beta-port/packages/plugins/plugin-document-understanding/src/server/services/RunHistoryLedger.ts:131) | Audit đang gắn với prefix khóa DU, tenant/user; cần định danh auth mới. |

Đây là các quan sát từ source, chưa phải kiểm thử runtime. Line có thể dịch chuyển khi các công việc đang diễn ra cập nhật file.

**Thiết kế đề xuất**

Luồng thống nhất: credential → NocoBase auth → role có hiệu lực → ACL thao tác DU → policy role → tenant/business/pipeline/resource → thực thi.

1. **Auth dùng cơ chế nền tảng.** Gateway raw cần context hợp lệ cho authenticator và bước giải role của NocoBase. Viết một điểm tích hợp nhỏ trong DU, có integration test chứng minh đầy đủ verify/expiry/blacklist/membership/role binding; không sao chép `jwt.decode()` thành cơ chế xác thực khác. Nếu API công khai không đủ chạy pipeline trên raw URL, dùng resource/action nội bộ DU được đăng ký để đi qua auth/ACL chuẩn rồi dispatch handler, giữ URL public bên ngoài. Lựa chọn cụ thể phải được chứng minh ở bước 1 trước khi mở rộng handler; không patch core.

2. **API key chỉ dùng đúng role ghi trong key.** Không union với các role khác của user, không lấy quyền rộng hơn từ `X-Role`. UI dùng session đã xác thực và một role hoạt động; khi UI ở chế độ union phải chọn một role DU cụ thể thuộc user, không trộn tenant/defaults/lockedFields của nhiều role. Gateway công khai yêu cầu Bearer; không bổ sung auth bằng query string hoặc cookie riêng.

3. **Policy lưu theo role, không lưu theo token.** Đề xuất collection `doc_understanding_role_policies`: `roleName` unique, `enabled`, `tenantId`, `allowedBusinesses`, `allowedActions`, `allowedPipelineIds`, `requestDefaults`, `lockedFields`. Role policy chưa cấu hình/disabled thì từ chối thực thi. Các quyền upload/read/cancel/resume/usage/configuration/manage policies do ACL action/snippet quản lý; policy không tạo thêm một hệ thống cấp quyền thao tác song song.

4. **Một role DU tương ứng một tenant và một profile ở bản đầu.** Đây là lựa chọn đơn giản cho đợt chuyển này. Hai integration cùng tenant nhưng khác defaults/lockedFields hoặc quyền nghiệp vụ dùng hai role. Nếu user có nhiều role, chọn role hoạt động rõ ràng. Không tự gộp các profile cũ thành quyền hợp (`union`) vì có thể mở rộng quyền. Cần nhiều tenant cho cùng integration thì cấp các role/key tương ứng; quản trị xuyên tenant là quyền riêng, không dùng tenant `*` ngầm định.

5. **Tenant lấy từ server.** Bỏ header/body/filter làm nguồn xác định tenant. Để client cũ cập nhật dễ kiểm tra, tenant hint nếu vẫn được gửi chỉ được chấp nhận khi trùng policy; khác thì 403. Không có hint vẫn dùng tenant của role. Multipart upload và operation phải lấy cùng principal/tenant.

6. **Một kiểm tra quyền DU dùng chung ở service boundary.** HTTP resolver chỉ dựng principal từ nguồn tin cậy. Service kiểm tra action, policy và tài nguyên trước khi đọc/ghi để UI/tool/workflow không tạo đường vòng. Các hàm storage nội bộ phục vụ engine vẫn có thể dùng tenant/id, nhưng chỉ được gọi từ luồng đã kiểm tra hoặc job context do server tạo. Không coi một object do caller gửi có `kind: 'workflow'` hay `userId` là principal hợp lệ.

7. **Admin configuration và runtime tách quyền.** Đăng ký các snippet/action dùng để cấu hình service, quản lý policy, upload/submit, xem kết quả, cancel/resume và xem usage. Quyền xem/quản lý xuyên tenant có action riêng; không cấp kèm quyền chạy DU. Giữ nhận diện snippet admin hiện có để nâng cấp không làm mất màn hình quản trị, nhưng runtime theo role phải luôn có policy phù hợp. Chặn CRUD trực tiếp vào các collection nhạy cảm nếu nó bỏ qua guards nghiệp vụ.

**Ma trận enforcement**

| Nhóm API | Điều kiện bắt buộc |
|---|---|
| Upload initiate/content/complete/abort | Auth + ACL upload; tenant từ policy. Trước khi gắn vào operation, kiểm tra owner của upload chưa được chia sẻ. |
| Business action submit, `/docs/*`, UI submit | ACL submit; business/action trong policy; defaults/lockedFields áp dụng như nhau; artifact đúng tenant và caller được sử dụng. |
| Direct pipeline, AI tool, workflow pipeline | ACL execute + pipeline nằm trong policy; actor thực thi xác định được; không chạy dưới quyền `*` khi thiếu actor. |
| Operations/jobs list/get/result | ACL read + tenant + business/action/pipeline scope của bản ghi. Lọc tại truy vấn trước pagination, không chỉ lọc response. |
| Cancel/resume/retry nếu có | Quyền tương ứng, quyền đọc bản ghi, tenant/business scope; kiểm tra lại policy tại lúc người dùng thao tác. |
| Download artifact | Quyền download/read và scope của operation chứa artifact. Artifact chưa gắn operation kiểm tra owner. Không cho tải chỉ vì biết ID. |
| Usage summary/events | Quyền usage; tổng hợp trên tập tenant/business được phép, không trả tổng ngoài scope rồi mới lọc. |
| Config/endpoints/pipelines/policies | Quyền quản trị riêng; không cấp cho tài khoản chỉ gọi API nghiệp vụ. |
| Generic collection API | Không cho đọc/ghi trực tiếp history, policy, key hash, operations/artifacts/jobs vượt guards; hoặc phải áp dụng cùng scope ở middleware. |
| Health, webhook callback | Giữ contract hiện có. Health không trở thành đường đọc config/secret; webhook giữ xác minh chữ ký và correlation job, không bị ép dùng API key của caller. |

401 cho credential không hợp lệ/hết hạn/thu hồi; 403 cho principal hợp lệ thiếu quyền hoặc tenant hint trái phép; truy vấn ID tài nguyên ngoài scope trả 404 để không lộ tồn tại. Các case auth nền tảng như role bị gỡ phải giữ ngữ nghĩa chuẩn đã kiểm chứng bằng integration test.

**Workflow, AI tool và job bất đồng bộ**

- AI tool lấy user/role từ context server tin cậy; không nhận từ model arguments. Chưa xác định được actor thì từ chối, không gán mặc định admin.
- Workflow xác định tài khoản/role thực thi được cấp khi cấu hình node hoặc từ execution context đã xác minh. Với workflow tự động không có người dùng tương tác, dùng tài khoản dịch vụ/role được cấu hình bởi người có quyền quản trị workflow; không lưu API key trong node để gọi vòng HTTP nội bộ. Validate quyền binding lúc cấu hình và khi bắt đầu execution.
- Lưu actor, role, tenant và policy snapshot/version khi chấp nhận job. Worker dùng execution context đã lưu để tiếp tục job, không cần giữ Bearer plaintext.
- Chính sách đề xuất: thu hồi API key chặn request mới và truy cập kết quả sau đó; không tự hủy job đã được chấp nhận. Job đang chạy hoàn thành dưới context đã phê duyệt. Resume/retry do người dùng khởi tạo là thao tác mới và phải kiểm tra quyền hiện tại. Hủy job là hành động riêng có ACL. Các workflow execution mới phải kiểm tra lại binding.
- Job cũ thiếu role/policy cần danh sách xử lý trước cutover: drain hoặc gắn execution binding được admin duyệt. Không suy ra chủ thể chạy từ `createdById` của khóa cũ: đó có thể chỉ là người tạo khóa.
- Tránh thay đổi kiến trúc queue/pipeline trong hạng mục này; chỉ truyền và kiểm tra execution identity ở các điểm vào cần thiết.

**Các gói công việc, thực hiện theo thứ tự**

| Bước | Công việc | Kết quả kiểm chứng |
|---|---|---|
| 1 — Chốt baseline và auth integration | Chốt phiên bản DU đang phát triển; lập danh sách endpoint/caller; dựng integration test raw gateway với API key được tạo bằng plugin native thật. | Token hợp lệ qua được, revoked/expired bị chặn, role bị gỡ và `X-Role` giả không nâng quyền. Chốt được cách chạy auth + resolve role mà không patch core. |
| 2 — Role policy và mapping dữ liệu | Thêm collection/policy service; xác thực input, default deny; lập mapping profile cũ → role mới. Thêm guards CRUD và ACL snippets. | Không có role/profile nào được cấp rộng hơn mapping đã duyệt; policy thiếu thì bị từ chối; chạy lại migration không nhân bản. |
| 3 — Enforcement toàn bộ điểm vào | Gateway + admin actions + service/storage scope + AI/workflow execution binding; audit actor mới. | Cùng một role có quyền tương đương qua mọi điểm vào; không bypass bằng URL alias, generic collection API, multipart hoặc direct pipeline. |
| 4 — UI và bỏ issuer DU | Tab DU trong role permissions; thay API Keys tab bằng hướng dẫn/link đến API keys native. Bỏ issue/list/revoke key DU và nhánh nhận `du_live_*`/`X-API-Key`. | v1/v2 cấu hình policy được; legacy key bị từ chối dù có record cũ. Endpoint cấp khóa cũ không còn callable, kể cả thử gọi trực tiếp. |
| 5 — Regression, build và pack | Test server tuần tự, client test, lint/type validation, build/pack; kiểm tra bundles và locales. | Có gói cụ thể và báo cáo checks, không dùng stale dist. Chốt version major phù hợp vì đổi auth contract có tính breaking. |
| 6 — Cutover đồng loạt và nghiệm thu | Cấp native key, hoàn tất role mapping, tạm ngừng ingress, upgrade code/data, đổi credential client, kiểm tra mọi node, mở ingress. | Không tồn tại thời điểm nhận traffic qua cả binary mới và binary cũ còn chấp nhận DU key; mọi consumer dùng Bearer native, legacy credentials luôn bị từ chối. |

Phạm vi sửa dự kiến nằm trong plugin này: `server/routes/du-gateway-router.ts`, `server/actions.ts`, `server/plugin.ts`, `server/services/OperationOrchestrator.ts`, `ArtifactStorageService.ts`, `DocumentUnderstandingService.ts`, `RunHistoryLedger.ts`, workflow/tools, types/contracts, collections/migrations, client entry v1/v2, UI role policy, locale, README và các test liên quan. Core, API keys và ACL upstream chỉ đọc làm hợp đồng.

**UI và vận hành**

- Thêm tab Document Understanding trong Settings → Users & Permissions → Role, theo extension API đã có ở AI API. V1 và v2 dùng entry phù hợp; v2 không import `@nocobase/client`.
- Form gồm bật quyền DU, tenant, business/action, pipeline, defaults và lockedFields. Mặc định không cấp business/pipeline nào. Các quyền thao tác hiển thị qua ACL/snippet; tránh hai nơi chỉnh cùng một quyền.
- Màn hình plugin hướng dẫn tạo tài khoản dịch vụ → gán role → tạo native API key → dùng Bearer. Không tạo màn hình lưu lại token native trong DU.
- Phân biệt quyền quản lý policy/cấu hình và quyền sử dụng DU. Có lỗi rõ ràng khi chưa cấu hình policy, thiếu dependency auth/API keys hoặc execution binding.
- Dùng Ant Design v5, i18n en-US/zh-CN và vi-VN đang có, có label/keyboard/a11y. Kiểm thử v1 entry đang reuse component v2.
- Audit ghi `authType`, `userId`, `roleName`, tenant, operation/business/action, source/ingress path và kết quả. Nếu lấy được native `apiKeyId` an toàn thì ghi; nếu không dùng fingerprint một chiều phía server, không log token/prefix JWT hoặc lưu Bearer vào job.
- Giai đoạn đầu đọc policy trực tiếp theo request để không tạo cache quyền khó thu hồi. Nếu cần cache sau đo tải thì phải có invalidation xuyên node và test rõ thời gian hiệu lực.

**Dữ liệu và cutover không tương thích khóa cũ**

1. Trước cutover, xuất metadata khóa DU/profile, trạng thái/hạn dùng và consumer tương ứng; không xuất secret. Đây là công việc cần đọc DB môi trường đích khi triển khai, hiện chưa thực hiện.
2. Lập mapping từng integration → tài khoản dịch vụ → role → tenant/profile. Khóa cũ khác profile không tự gộp. Khóa hết hạn/revoked không được tự biến thành integration active. Dữ liệu wildcard được liệt kê để admin kiểm tra, không âm thầm mở rộng role.
3. Tạo user/role và native key trước, lưu vào secret store của consumer. Chỉ cập nhật cấu hình sẵn sàng; không kích hoạt consumer trước khi policy mới có hiệu lực.
4. Collection/column mới được upgrade sync theo quy tắc repo; migration dành cho backfill/chuyển trạng thái và kiểm tra mapping. Backfill không thể tự suy ra role mới từ creator cũ; cần mapping rõ ràng, chạy lặp an toàn, có dry-run phát hiện mapping thiếu/xung đột. Không migrate raw key/hash thành native JWT.
5. Tại cửa sổ cutover, tạm ngừng client/ingress DU và xử lý queue theo execution mapping; backup dữ liệu/schema. Với HA, giữ DU ingress đóng trong suốt rolling upgrade đến khi mọi node chạy bản mới. Không mở traffic qua node cũ còn auth legacy.
6. Áp dụng policy mapping; vô hiệu hóa/revoke toàn bộ record DU key cũ, giữ bảng như dữ liệu lưu trữ chưa công khai. Không expose generic CRUD và không dùng bảng đó để xác thực. Việc xóa bảng/hash vật lý để đợt dọn riêng sau nghiệm thu.
7. Đổi client sang Bearer native đồng loạt. Kiểm tra cả `/api/du/v1/*`, `/api/v1/*` và đường docs legacy. Client không gửi `X-API-Key`; có header auth legacy thì trả lỗi rõ ràng, không dùng nó làm fallback dù Bearer hợp lệ cũng được gửi.
8. Mở ingress sau smoke test tất cả node. Theo dõi 401/403/404/5xx, role/tenant rejection, queue, webhook, usage và các client còn gọi contract cũ; không ghi token trong log.

Rollback ưu tiên đóng ingress và sửa/khôi phục cấu hình trên bản mới. Nếu buộc rollback binary, phải giữ cơ chế chặn auth legacy độc lập ở ingress và kiểm chứng các lỗ hổng quyền của bản cũ đã được xử lý; nếu chưa có bản rollback an toàn thì giữ DU tạm dừng. Không rollback sang bản cũ rồi mở traffic với cả Bearer wildcard và khóa DU cũ. Không tự phục hồi bảng khóa active từ backup trong quá trình rollback nghiệp vụ. Backup không đồng nghĩa cho phép hồi sinh credential đã thu hồi.

**Kiểm thử và điều kiện hoàn tất**

- Dùng key native tạo qua API/plugin thật, không chỉ token JWT mock: valid, thiếu/sai, expired, revoked; user bị xóa, role bị gỡ; cố đổi X-Role; nhiều role; role policy disabled/chưa tồn tại. Kiểm tra trên mọi node HA.
- Tenant A/B, cùng tenant khác business, cùng business khác action/pipeline; list/get/result/cancel/resume/usage/download không đọc/ghi vượt scope. Multipart không tạo file ở default tenant trái với policy. Pagination/count/usage không lộ bản ghi ngoài scope.
- Defaults/lockedFields có hiệu lực giống nhau ở gateway, UI, AI tool và workflow; kiểm tra nested input đúng semantics hiện hành, không để merge/resume bỏ qua trường khóa.
- Upload chưa gắn operation theo owner; artifact của operation kế thừa policy; dữ liệu lịch sử thiếu ownership phải có mapping xử lý hoặc chỉ admin truy cập, không đoán owner mới.
- Key `du_live_*` trong X-API-Key hoặc Bearer luôn thất bại; old issue/list/revoke API không còn hoạt động; không có đường fallback khi native auth lỗi.
- Workflow tự động có service identity đúng policy; tool không actor thất bại; job đang chạy/resume/retry tuân theo chính sách vòng đời đã nêu; audit không chứa token.
- Migration mapping chạy lại an toàn; missing/conflicting mapping không tự cấp quyền; history/operation/artifact không mất.
- UI role policy v1/v2, hướng dẫn native API keys, i18n và quyền quản trị; health và signed callback vẫn hoạt động theo contract.
- Mở rộng các test hiện có: `du-rework-gateway`, `actions`, `upload-security`, `document-understanding-service`, `dugate-integration`, `pipeline-executor`, `smoke`, `PluginSettings`; thêm test tập trung auth/policy/migration/AI-workflow context khi cần.
- Chạy server tests tuần tự bằng `yarn test <file>`; `yarn eslint --fix` các file code chạm tới, giải quyết type/lint; build từ repo root `yarn nocobase build plugin-document-understanding --no-dts`; chỉ `npm pack` sau build thành công và đã xác minh output server/client/client-v2/locales/externalVersion theo package.
- Kiểm thử Docker/UI/API thực tế là bước sau khi có gói cụ thể. [AGENTS.local.md](/D:/Git/nocobase-beta-port/AGENTS.local.md) yêu cầu: “Bắt buộc xin xác nhận trước khi thực hiện”. Khi đến bước đó phải nêu package/version và stack/container đích để xin xác nhận; kế hoạch này chưa thực hiện bước cài đặt.

**Thông tin cần thu thập khi bắt đầu triển khai**

Danh sách consumer và người chịu trách nhiệm cập nhật; active/revoked/expired profiles trong DB; workflow/AI tool đang dùng DU; các job cần drain; tenant/profile mapping; stack HA đích và cửa sổ dừng DU. Những thông tin này không chặn việc viết code/test local, nhưng phải có đủ trước khi cutover. Quyết định chuyển ngay và bỏ tương thích khóa DU cũ đã được chốt, không cần hỏi lại.
