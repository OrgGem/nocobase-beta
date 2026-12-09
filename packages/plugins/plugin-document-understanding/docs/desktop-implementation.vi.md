# Desktop workspace 2.1.5 — triển khai và nghiệm thu

## Phạm vi đã triển khai

Workspace `/admin/du` dùng chung UI giữa client v1 và v2. Client v1 cung cấp API context riêng; client v2 tiếp tục dùng context của host. Menu cấu hình vẫn giữ quyền quản trị. Trang Requests đọc quyền từ server và tách vai trò thực thi DU khỏi quyền cấu hình plugin.

### Thiết lập flow

1. Tạo mới hoặc sao chép flow mẫu; khi mẫu có revision đang hoạt động, sao chép đúng revision đó.
2. Đặt tên, mô tả và cấu trúc input. Editor hỗ trợ trường cơ bản và JSON cho schema phức tạp.
3. Chọn action, sắp xếp bước, nối input từ request hoặc bước trước; thiết lập retry và điều kiện nâng cao. Tham chiếu bước đã bị xóa hoặc chuyển ra phía sau được đánh dấu lỗi.
4. Chọn dữ liệu đầu ra bằng mapping; hỗ trợ chỉnh JSON để giữ kiểu dữ liệu và cấu hình nâng cao.
5. Lưu/chạy thử theo role. Có editor quyền tại bước Test; không tự cấp wildcard. Request thử thực thi action thật, không phải dry-run.
6. Kích hoạt sau khi request thử thành công. Server kiểm tra draft version, revision của test và active revision hiện tại trong transaction. Chỉnh sửa sau khi test sẽ vô hiệu hóa kết quả test trước đó.

Bản nháp tự lưu sau 1,2 giây ngừng sửa và có nút lưu thủ công. Nếu đang lưu mà người dùng sửa tiếp, response lưu không ghi đè phần vừa nhập. Xung đột phiên bản có thông báo và thao tác tải lại có xác nhận. Khôi phục lịch sử chỉ tạo nội dung nháp, cần test lại trước khi kích hoạt.

### Gửi và quản lý request

- Composer ba bước: chọn flow → tài liệu/input → xem lại/gửi. Hiển thị defaults và trường bị khóa theo role; giới hạn 5 tệp, 20 MB/tệp ở cả client và server.
- Submission key giữ nguyên khi gửi lại sau lỗi phản hồi, gắn với tenant/user/role/pipeline. Cùng key khác nội dung trả conflict. Key mới được tạo khi quay lại sửa dữ liệu và xác nhận lại.
- Phân trang server 25/50/100 dòng; lọc trạng thái, flow, nguồn, khoảng ngày, production/test; tìm ID request/operation/correlation. Count và list cùng bộ lọc quyền.
- Inspector gần toàn màn hình: tài liệu/input bên trái, kết quả bên phải; tab bước xử lý, lịch sử, thông tin kỹ thuật. Giá trị `false`, `0`, `null` được giữ nguyên. Có copy/download JSON và tải tài liệu qua API kiểm tra quyền.
- Poll danh sách/detail có cleanup, ngừng detail ở trạng thái kết thúc, hạn chế gọi khi tab bị ẩn. Đổi role remount dữ liệu; không lưu tài liệu/ghi chú vào localStorage.
- Review dùng `resumeOperation`, wait ID và state version của lần mở form; không chọn sẵn quyết định. Backend tiếp tục dùng task của workflow hiện có. Cancel pipeline gọi cancelJob, không hủy riêng tác vụ con cuối cùng.
- Input/output của pipeline cha lấy từ checkpoint/kết quả tổng hợp; không thay bằng dữ liệu tác vụ con chỉ vì job chứa operation ID.

## Hợp đồng backend

| Action | Mục đích / quyền |
| --- | --- |
| `getWorkspaceCapabilities` | Kiểm tra quyền quản trị của role NocoBase hiện tại |
| `getWorkspaceRuntimeContext` | Defaults, locked fields, action/pipeline allowlist của role thực thi |
| `listWorkspaceFlows` | Metadata flow trong allowlist; không trả cấu hình kết nối/credentials |
| `listRequests`, `getRequest` | Quyền đọc + phạm vi tenant/pipeline/business |
| `downloadRequestArtifact` | Quyền download và quyền truy cập artifact; response private/no-store |
| `getFlowDraft`, `saveFlowDraft` | Quyền quản trị; lưu CAS theo version |
| `testFlowDraft` | Quyền quản trị và quyền thực thi; đóng băng revision trước khi enqueue |
| `activateFlowRevision` | Quyền quản trị + đọc request test; chỉ nhận test thành công đúng revision |
| `listFlowRevisions`, `getFlowRevision` | Lịch sử dành cho người cấu hình |

Hai collection mới: `doc_understanding_flow_drafts` và `doc_understanding_flow_revisions`. Pipeline thêm `activeRevisionId`; job thêm `flowRevisionId`, `runMode`, `submissionKey`, `submissionHash`. NocoBase upgrade đồng bộ các collection/field/index mới. Generic CRUD vào collection DU vẫn bị chặn theo cơ chế sẵn có.

Revision không lưu `customHeaders`. Khi tiếp nhận request, server lấy credentials của kết nối và lưu definition thực thi vào checkpoint riêng. Các bước và finalize đọc definition đã tiếp nhận. Gateway operation cũng lưu definition riêng và ghi revision vào history job.

## Giới hạn đã xác định

- Snapshot trong bản này bảo đảm **định nghĩa flow và endpoint**. Cấu hình engine/provider/model toàn cục vẫn theo runtime hiện có; chưa phải snapshot toàn bộ môi trường AI. Không cam kết kết quả LLM lặp lại hoàn toàn.
- Lịch sử cũ thiếu checkpoint được đánh dấu chưa ghi nhận input. Danh sách thống nhất dựa trên history ledger và backfill hiện có; không tạo task/request root thứ hai.
- UI schema hỗ trợ kiểu cơ bản, enum, required và JSON cho object/array. Ràng buộc JSON Schema của flow có revision được kiểm tra lại ở server; các cấu trúc nâng cao chưa có visual editor riêng.
- Tiếp tục để ngoài lần đầu như thiết kế: batch/group, saved views dùng chung, highlight evidence theo tọa độ, so sánh lần chạy, chỉnh output có audit, callback delivery console và escalation.
- Đã được người dùng cho phép cài và kiểm thử trên Docker `nocobase-portal` (app1/app2) ngày 2026-12-09; biên bản thực tế bên dưới.

## Kiểm tra

- Unit/integration: draft CAS, revision bất biến, test/activate đúng phiên bản, pagination >50, phạm vi tenant, replay gửi trùng, input/output của request cha, mapping toàn bộ response, boolean review không có lựa chọn mặc định, quyền quản trị UI và retry composer.
- Chrome headless với API fixture: Requests → Inspector; wizard → Test → gửi dữ liệu → Activate; viewport 1280×720, 1440×900, 1920×1080. Không có page error hoặc tràn ngang toàn trang trong các màn hình đã kiểm tra. Đây là kiểm tra UI cô lập, không thay thế E2E với Docker/backend thật.
- TypeScript kiểm tra toàn bộ source plugin, lint các file đã sửa; build cả client v1/v2 và server trước khi pack.

Kết quả local ngày 2026-12-09: 15/15 test client pass; 70/70 test thuộc 10 file server ngoài gateway pass. File gateway 9 kịch bản đã từng pass toàn bộ; lần chạy tổng cuối có `SQLITE_BUSY` ở workflow nền. Lần chạy riêng cả file sau đó pass 8/9, kịch bản còn lại (`carries role and tenant...`) pass khi chạy độc lập 1/1. Vì vậy chưa coi suite gateway ổn định khi chạy chung trên SQLite; cần xác minh trên PostgreSQL của Docker. TypeScript: 0 diagnostic trong source plugin. Lint: 0 error/warning. Build và pack `plugin-document-understanding-2.1.5.tgz` thành công.

Các mục tiêu thời gian thao tác, độ trễ tải thực tế và quyền Task Center phải được nghiệm thu thêm trên stack thật với dữ liệu/người dùng được cấp quyền.


## Nghiệm thu Docker ngày 2026-12-09

Đã nâng từ bản đang cài **2.1.2 lên 2.1.5** trên volume chung của `nocobase-portal-app1-1` và `nocobase-portal-app2-1`. Host dùng image NocoBase `2.2.52-full-no-nginx`, PostgreSQL và Redis; workflow adapter DU đang cài 0.1.1. Upgrade database hoàn tất, restart rolling và kiểm tra API trực tiếp từng node. Không thay cấu hình provider/model hoặc sửa core/base plugin.

Backup trước nâng cấp tại `/app/nocobase/storage/backups/du-2.1.5-20261209/`: `database.dump` (pg_dump custom format, kiểm tra danh mục bằng pg_restore), `plugin-2.1.2.tgz` và thư mục cài cũ `installed-2.1.2`. Các bản 2.1.5 trước khi sửa cũng được giữ trong cùng thư mục.

### Lỗi phát hiện và sửa khi kiểm thử thực tế

1. Role vận hành mặc định có `!pm.*`, khiến grant runtime DU trong namespace quản trị plugin không có hiệu lực. Grant mới dùng `du.document-understanding.runtime.*`; giữ alias cũ để tương thích. Lưu policy cập nhật grant mới, giữ nguyên các exclusion quản trị. Regression test xác nhận role được chạy/đọc DU nhưng không được sửa config, và thu hồi từng quyền có hiệu lực.
2. Request gửi từ composer bị gắn source `pipeline`; đã đổi action HTTP sang `admin_ui` để bộ lọc nguồn hiển thị đúng.
3. Flow chưa kích hoạt vẫn hiển thị tên lúc tạo dù đã đổi tên trong draft. API quản trị bổ sung metadata draft, danh sách flow và selector cấp quyền dùng tên draft; quay lại danh sách sẽ tải metadata mới. Không đổi tên revision đang được dùng để thực thi.
4. Backfill lúc khởi động tạo request production trùng cho operation con của test bị lỗi trước khi ghi `externalTaskIds`. Đã loại trừ operation có `_parentJobId`; regression test kiểm tra qua hai lần backfill, đồng thời vẫn khôi phục đúng lịch sử standalone bị thiếu.

### Kết quả thực tế

| Kịch bản | Bằng chứng |
| --- | --- |
| Cấu hình → cấp quyền → upload → test → activate trên UI | Flow QA #38, test request #177; trình duyệt Chrome headless cô lập, API/backend thật |
| Runtime role không có quyền quản trị | Chỉ thấy Requests; config/get/save draft/test draft trả 403 |
| Upload TXT/PDF → workflow queue → output | Request #122, #125, #178, #180; kiểm tra nội dung thực tế |
| Input gốc và input hiệu lực | Defaults `language=en` được áp dụng; thay giá trị khóa bị từ chối 403 |
| Giá trị output đặc biệt | `false`, `0`, `null` giữ nguyên qua API và inspector |
| PDF và xuất JSON | Blob preview có chữ ký `%PDF`; JSON tải xuống chứa mã hóa đơn mẫu |
| Desktop | Inspector ở 1280×720, 1440×900, 1920×1080, không tràn ngang toàn trang |
| Phân trang thật >50 | 52 request production mới qua API, xử lý thành công; trang 1 có 50 dòng, trang 2 có 2 dòng, count thống nhất, không trùng ID |
| Search/filter | Kết hợp ID, flow, source, production/test, khoảng thời gian |
| Tenant isolation | Role tenant khác thấy list rỗng; detail và artifact của QA tenant trả 404 |
| Gửi lại | Cùng submission key/nội dung trả cùng job; thay payload trả 409 |
| Kiểm tra input/upload | Sai schema 422; revision cũ 409; 6 tệp bị từ chối 413 |
| Draft CAS/activation | Lưu version cũ 409; activation dùng active pointer cũ 409; test thất bại #182 không được activate (422) |
| HITL và restart | Request #123 vẫn waiting sau restart cả hai node; quyết định stale version trả 409; UI bắt chọn quyết định, sau đó resume/completed |
| Snapshot nhiều bước | Flow #39, request #179: sửa draft trong lúc chờ review; bước parse tiếp theo và final output vẫn dùng revision đã nhận; draft đã sửa không được activate bằng test cũ |
| Task Center | Hai task #25/#26 chuyển resolved và operation SUCCEEDED sau khi duyệt qua inspector |
| Hủy request | #181: UI cancel làm parent cancelled, child CANCELLED và task không còn pending |
| AI thật | Operation `f730c2a2-6557-4751-84dd-8c5e900869eb`: model cấu hình hiện tại trích xuất hóa đơn PDF mẫu thành công, output chứa `INV-QA-215`; GET qua cả `/api/du/v1` và `/api/v1` trả 200 |

Các kiểm thử chỉ dùng tài liệu tổng hợp và role/tenant QA riêng. Không chỉnh flow nghiệp vụ hoặc quyền admin/member/root hiện có. Bản ghi QA giữ lại làm audit; flow QA #37/#38/#39 đã pause, cả ba policy QA disable, runtime grants được thu hồi, API key #118/#119/#120 đã revoke (kiểm tra trả 401) và membership QA đã gỡ; phiên CLI gốc vẫn trả 200. Các role QA không còn membership/quyền runtime được giữ để truy vết audit.

UI host thực tế nạp bundle **client v1**, dùng chung các component workspace với client v2. Client v2 đã build và chạy test component; chưa đổi runtime của stack sang v2 để nghiệm thu toàn host. Kiểm thử AI thật gồm một hóa đơn mẫu, không phải kiểm chứng mọi business action/provider/model trong catalog.

Trong quá trình nghiệm thu có các lần upgrade/restart stack từ tác vụ khác, gây 502/503. PostgreSQL báo `too many clients already` ở một số thời điểm khởi động, kể cả lượt rolling cuối; sau khi ổn định có 16 kết nối so với giới hạn 100, cả hai node phục vụ API bình thường. Log nền còn hai execution workflow cũ không tìm thấy workflow (#401722843398144, #401723044724736); chúng không thuộc operation/job DU. Không sửa core, xóa queue nền hoặc thay cấu hình DB để che các cảnh báo này. Đã chạy lại các bước bị gián đoạn khi node phục vụ API bình thường; không tính các lần lỗi môi trường đó là test pass. Lỗi `localStorage.setItem` lúc mở PDF được xác định do script tiêm phiên chạy trong iframe PDF; giới hạn injection ở main frame, kiểm tra lại không còn page error. Không sửa code sản phẩm cho lỗi harness này.

Kiểm tra local bổ sung sau sửa: native-auth 16/16, actions 3/3, workspace 9/9, client 15/15; TypeScript source plugin 0 diagnostic; lint và build client v1/v2/server pass. Suite gateway trên SQLite có flake đã mô tả ở trên; các kịch bản admission, queue, HITL, cancel và pagination lần này được chạy thật trên PostgreSQL/Redis.


Bổ sung nghiệm thu cuối: autosave tên draft → quay lại list thấy tên mới → restore revision → lưu và reload vẫn đúng, không có page error/API lỗi DU. Lần cập nhật client đã đối chiếu SHA-256 của 228 file server/runtime, không cần restart riêng cho thay đổi UI. Sau đó bổ sung sửa backfill ở backend và thực hiện thêm một lượt restart rolling để nạp bản sửa này.

Kiểm tra sau lượt rolling cuối: app1/app2 healthy, version 2.1.5 và API capabilities 200 trực tiếp từng node; Chrome mở Flows, phân trang tới flow QA và reload thành công, không có page error/API lỗi DU. Bản ghi QA trùng #183 được xuất vào `qa-duplicate183.json` trong thư mục backup rồi dọn riêng; operation con và request test #182 giữ nguyên. Sau cả hai lần khởi động, count lịch sử trùng vẫn bằng 0. Tenant QA còn 62 request: 60 completed, 1 failed chủ động do thiếu file, 1 cancelled chủ động; không còn tác vụ QA chờ xử lý.

Ảnh nghiệm thu: [Inspector 1440 px](acceptance-2.1.5/inspector-1440.png), [Flow và draft](acceptance-2.1.5/flows-drafts.png), [Duyệt xong](acceptance-2.1.5/review-completed.png), [Hủy request](acceptance-2.1.5/request-cancelled.png). Dữ liệu trong ảnh là dữ liệu QA tổng hợp. Operation AI ở bảng trên được ghi vào request #184.
