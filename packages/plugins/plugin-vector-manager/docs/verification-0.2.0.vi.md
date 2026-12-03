# Nghiệm thu Vector Manager 0.2.0 — 04/12/2026

## Trạng thái

Đã cài **plugin 0.2.0** lên portal NocoBase **2.2.52**, nâng companion controller/docker-reader lên **0.2.0**, đồng bộ collection và restart lần lượt hai node. Cả `nocobase-portal-app1-1` và `nocobase-portal-app2-1` healthy. Đã nghiệm thu UI v1/v2, HTTP API và ACL trên đích thật sau khi người dùng đồng ý. Nghiệm thu bản cũ được giữ riêng ở `verification.vi.md`.

## Kết quả

- 21 test controller/proxy đạt: xác thực, ingestion, query, giới hạn Docker, policy YAML, kiểm tra trước ghi, hash conflict, idempotency, audit trước restart, rollback khi health fail, phục hồi journal, validator cô lập và khóa đồng thời với control.
- 12 test server/ACL đạt: 7 test plugin và 5 test kết nối/cấu hình. Viewer/Operator bị từ chối mọi configuration action; kiểm tra mã hóa, dùng chung qua node, từ chối origin ngoài, token đổi host, key sai, CAS và chặn collection API.
- 5 test client đạt: 2 dashboard, 2 editor, 1 đăng ký quyền cho hai runtime. Kiểm tra Validate/Confirm trước Apply, sửa tiếp làm mất trạng thái validated, giữ draft khi kết quả chưa rõ, sửa kết nối khi controller lỗi và không gộp quyền con vào dòng cha.
- TypeScript theo contract workspace: 20 file source/test đạt. Không tuyên bố typecheck toàn bộ monorepo.
- `yarn eslint --fix` đạt cho TS/TSX; `--no-ignore` cho controller/test MJS cũng đạt.
- `yarn nocobase build plugin-vector-manager --no-dts` thành công cho client v1, client v2 và server. Có collection definition, externalVersion và ba locale.
- Docker Compose config check đạt trước khi triển khai; các kiểm tra local ban đầu không thay đổi stack thật.
- Init script kiểm tra trong thư mục tạm: tạo khóa mã hóa, chạy lại không đổi secret, bổ sung khóa cho cấu hình cũ mà giữ nguyên management token.

## Kiểm thử Docker/PostgreSQL riêng

`node docker/production-ha/vector/controller/test-isolated.mjs` tạo project độc lập `vector-feature-test-*`, không đọc `.env` thật và không tham gia network portal. Lượt thành công: `vector-feature-test-fdf7b6c800c4`.

Đã kiểm tra bằng HTTP thực tế: Vector healthy; kiểm tra cấu hình bằng đúng image; từ chối YAML/VRL lỗi và thay destination; áp dụng cấu hình batch; gửi lặp request không thực thi lại; từ chối base hash cũ; khôi phục baseline; restart controller vẫn giữ ba revision và Vector healthy. Container, network, volume của fixture đã được dọn theo project/label riêng.

Lỗi tìm được và sửa: Docker volume copy-up có thể gieo cấu hình rỗng của image vào volume trước controller; cả hai mount cấu hình đã đặt `nocopy: true`. Fixture dùng port động phải đọc lại port sau restart controller. Quyền cha cần snippet riêng để UI NocoBase v2 không ẩn dòng View logs có cùng snippet.

Rollback do health fail và crash recovery được kiểm tra bằng fault injection trong unit test; không gây lỗi có chủ đích trên stack portal. Kiểm thử portal bên dưới kiểm tra apply và restore revision thật.

## Triển khai portal

Đích: `nocobase-portal-app1-1`, `nocobase-portal-app2-1` (NocoBase 2.2.52) và companion project `nocobase-vector`.

- Đã backup plugin 0.1.2, compose/env, secret ingest, YAML active và dump hai DB trước khi cập nhật. Thư mục backup riêng trên máy vận hành: `C:/Users/Gem/nocobase-portal/backup-vector-manager-0.2.0-2026-12-03T19-35-59-887Z`. Thư mục chứa secret, không đưa vào Git/gói plugin.
- Hai node có cùng khóa mã hóa và allowlist `http://vector-controller:8790`; không in giá trị khóa/token.
- Native `nocobase pm update` và upgrade thành công. DB xác nhận plugin enabled/version 0.2.0, collection `vectorManagerSettings` đã tồn tại.
- Controller dùng config volume có seed hiện hành, giữ nguyên log DB/buffer. Controller, docker-reader, DB healthy; Vector running và health API đạt.
- Build image controller một lần rồi `up --no-build` vì controller/docker-reader dùng chung tag.

## Kiểm thử UI và HTTP API

- Client v2: Test connection, Save connection với token để trống, Validate YAML, Apply thay batch `100 → 50`, Restore baseline; history ghi actor và kết quả, không thấy console error.
- Client v1: tải cùng YAML/kết nối, Test connection, Save và reload thành công; password không được trả lại form, không thấy console error.
- **54 kiểm tra HTTP API đạt** qua portal local ingress. Dùng bốn role thử nghiệm: không quyền, Viewer, Operator và Config Admin. Anonymous nhận 401; role không quyền nhận 403; Viewer đọc overview/log nhưng bị chặn control và toàn bộ config; Operator control được nhưng toàn bộ config nhận 403; Config Admin có cả ba quyền thực hiện cấu hình thành công.
- Chặn generic `vectorManagerSettings:list` cho các role thử nghiệm. Response kết nối không chứa token/encryptedToken.
- Kiểm tra URL ngoài allowlist bị từ chối; revision kết nối/hash YAML cũ nhận 409; YAML đổi destination được bảo vệ bị từ chối.
- Start và Apply gửi lại cùng request ID trả lại kết quả cũ; actor lấy từ người dùng xác thực, không nhận actor/container giả trong body.
- Apply batch `100 → 75`, kiểm tra history, rồi restore baseline thành công. Các request mutate đều hoàn tất và trạng thái Vector healthy.

## Đồng bộ HA và thu hồi fixture

- Gọi API trực tiếp từng app node: cả hai thấy connection revision **3**, cùng URL và cùng SHA-256 YAML `7613e370608b4b869be807a3381498d9f55519d262f22cd2735a776f4371a548`. Hash khớp file active backup trước nâng cấp.
- Cả hai node thấy Vector healthy và log mới tiếp tục đến; lúc kiểm tra có 40.491 log, bản mới nhất `2026-12-03T19:59:03.802Z` (02:59:03 ngày 04/12/2026, Asia/Bangkok).
- Portal giữ nguyên SSO; không bật đăng nhập mật khẩu. Người dùng đã cho phép tạo bốn API key tạm, có hạn một giờ, cho đúng bốn role thử nghiệm.
- Đã sign out để blacklist cả bốn token; **cả hai node trả HTTP 401** khi kiểm tra lại các token cũ. Sau đó xóa đúng bốn API key, bốn user và bốn role của fixture; truy vấn xác nhận số fixture còn lại là **0**.
- Đã xóa token/password khỏi các file fixture tạm trên host và hai app container, giữ ledger không có secret và kết quả kiểm tra. Không thay đổi user, role hoặc key có sẵn khác.

## Phạm vi nghiệm thu

Đã kiểm chứng trên NocoBase 2.2.52 với hai runtime v1/v2; không khẳng định mọi bản 2.x hoặc NocoBase 3 tương thích. ACL log hiện cấp quyền cho toàn bộ project nguồn, chưa phân vùng theo tenant/service. Không chạy fault injection trên portal. README và hướng dẫn sử dụng được cập nhật sau nghiệm thu; bản đóng gói lại chỉ thay tài liệu, giữ nguyên bundle đã build và kiểm thử.
