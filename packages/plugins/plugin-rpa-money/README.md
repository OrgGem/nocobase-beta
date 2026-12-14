# RPA Money backend 0.11.1

## Quyền truy cập RPA Money

Trước khi cập nhật lên 0.11.0, tạo role NocoBase `r_rpa_money` với tên hiển thị **RPA Money**, rồi gán role này cho các tài khoản đang sử dụng RPA Money, kể cả quản trị viên sổ. Bỏ các quyền dữ liệu toàn cục, quyền cấu hình và quyền menu khỏi role này. Khi tạo tài khoản dành riêng cho luồng RPA Money, chỉ chọn role **RPA Money**.

API kiểm tra role khi hoàn tất đăng nhập OIDC và ở mỗi yêu cầu có phiên. Nếu gỡ role, yêu cầu có phiên tiếp theo trả `401` và thu hồi phiên. Role cho phép đăng nhập vào RPA Money. Quyền xem và sửa dữ liệu vẫn theo membership của từng sổ. Nếu cấu hình `RPA_MONEY_JOIN_LEDGER_ID`, lần đăng nhập đầu tạo membership `pending` để quản trị viên sổ duyệt. Thành viên đã duyệt có thể xem sổ, tạo khoản chi và sửa khoản mình tạo theo các quy tắc hiện có. Quản trị viên sổ giữ quyền tương ứng trong sổ.

Frontend tích hợp qua HTTPS trên origin `RPA_MONEY_ORIGIN`. Phục vụ frontend và chuyển tiếp `/api/v1/*` từ cùng origin đến `/api/rpa-money/v1/*` của NocoBase. Điều hướng tới `/api/v1/auth/oidc/start?returnTo=/duong-dan-frontend`, rồi dùng `GET /api/v1/me` để lấy các sổ của người dùng. Trình duyệt tự gửi cookie phiên. Các yêu cầu ghi gửi thêm `X-CSRF-Token` lấy từ `GET /api/v1/auth/csrf` cùng các header phiên bản và idempotency theo OpenAPI.

Bản 0.9.0 bổ sung danh mục Bia và Sinh nhật. Sau SQL 001–009, áp dụng `docker/production-ha/rpa-money/010-expense-categories.sql` lên database nghiệp vụ trước khi bật plugin mới. Frontend staging được đóng gói riêng bằng `docker/production-ha/rpa-money/frontend/build.mjs`.

Plugin server cho NocoBase 2.2.52+. Thành viên đăng nhập qua NocoBase IdP để xem sổ, chọn người tham gia, xem trước phần chia, tạo và sửa khoản chi. Trình duyệt gọi API cùng origin trên Cloudflare.

## Cấu hình

| Biến trên cả hai node NocoBase | Giá trị staging |
|---|---|
| `RPA_MONEY_ORIGIN` | `https://rpa-money-dev.rpa-money.workers.dev` |
| `OIDC_PROVIDER_ISSUER` | Issuer HTTPS của plugin IdP trong cùng instance NocoBase. Subject của provider này là ID tài khoản NocoBase. |
| `RPA_MONEY_CLIENT_ID` | `rpa-money-dev`, confidential client với `client_secret_basic`, scope `openid profile` |
| `RPA_MONEY_CLIENT_SECRET` | Secret do client manager cấp cho riêng staging |
| `RPA_MONEY_DATABASE_URL` | DSN của role backend tới database `rpa_money` qua mạng Docker nội bộ, password được URL-encode |
| `RPA_MONEY_BANK_KEY_FILE` | File secret chỉ đọc, mặc định `/run/secrets/rpa-money-bank-keys.json`. Cả hai node dùng cùng bộ khóa. |
| `RPA_MONEY_QR_ENABLED` | Đặt `false` để tạm dừng API báo giá QR. |
| `RPA_MONEY_JOIN_LEDGER_ID` | Tùy chọn. Lần đăng nhập vào sổ cấu hình tạo membership pending nếu chưa có. |

Áp dụng lần lượt SQL 003 đến 009 sau khi cấp quyền phiên. Hồ sơ ngân hàng dùng AES-256-GCM với IV ngẫu nhiên, có xác thực ledger, owner và revision. File khóa JSON có dạng `{"active":"v1","keys":{"v1":"<32 byte ngẫu nhiên, base64>"},"fingerprintKey":"<32 byte ngẫu nhiên riêng, base64>"}`. Khi xoay khóa, thêm khóa mới trên cả hai node trước khi đổi `active`, giữ khóa cũ để đọc hồ sơ và backup cũ. Giữ nguyên fingerprintKey để đối chiếu yêu cầu gửi lại.

Admin tạo thành viên tạm, duyệt hoặc vô hiệu thành viên đã liên kết và xem nhật ký theo cursor. Thành viên tự quản lý hồ sơ ngân hàng qua `bank-profile`. Tạo dùng `If-None-Match: *`, sửa và xóa dùng ETag trong `If-Match`. `qr-quote` tính nợ từ các khoản chưa trả của người gọi trong kỳ giờ Việt Nam, trả payload có hiệu lực hai phút. Frontend có thể gửi `expectedProfileRevision` để phát hiện hồ sơ đã thay đổi.

Đăng ký redirect chính xác `https://rpa-money-dev.rpa-money.workers.dev/api/v1/auth/oidc/callback`. Trình duyệt dùng HTTPS trên Worker. Cookie RPA luôn mang Secure, HttpOnly và SameSite=Lax ngay cả khi proxy chuyển tiếp qua mạng Docker nội bộ bằng HTTP. Backend lấy danh tính từ ID token đã xác minh bằng JWKS; user/password và Google được cấu hình ở IdP. Phiên RPA hết hạn sau 8 giờ; logout ở RPA thu hồi phiên RPA. Trạng thái membership được đọc lại ở mỗi lần gọi `/me`. Người dùng bị xóa hoặc đã đổi mật khẩu sau khi cấp phiên sẽ mất phiên khi truy cập.

Áp dụng `docker/production-ha/rpa-money/001-initial.sql` và `002-auth.sql` bằng owner trên database riêng. Giữ role datasource quản trị chỉ đọc. Cấp role backend quyền CONNECT, USAGE trên schema `money`, SELECT trên `schema_versions, people, ledgers, memberships, sessions, oidc_transactions`, INSERT trên `people, sessions, oidc_transactions`, UPDATE cột `people.oidc_issuer`, UPDATE cột `sessions.revoked_at` và DELETE trên `oidc_transactions`. Các node dùng cùng config để callback, phiên và logout hoạt động khi cân bằng tải.

## API

[OpenAPI](api/openapi.json) và [kiểu TypeScript dành cho frontend](api/types.ts) mô tả các endpoint hiện có. Tất cả response đặt `Cache-Control: no-store`. Mở `GET /api/v1/auth/oidc/start` bằng điều hướng trình duyệt. Sau callback, gọi `GET /api/v1/me`. Gọi `GET /api/v1/auth/csrf` để lấy token trước khi `POST /api/v1/auth/logout` từ đúng origin. Mục local auth trong `/public` chỉ biểu thị form mật khẩu riêng của RPA. Liveness và readiness đặt dưới `/api/v1/health`.

## API khoản chi

Trong sổ, dùng tiền tố `/api/v1/ledgers/{ledgerId}`. Lấy `ledgerId` từ `/api/v1/me`. Gửi số tiền VND dưới dạng chuỗi số nguyên và giữ thứ tự `participantIds`.

| Thao tác | Phương thức và đường dẫn trong sổ |
|---|---|
| Chọn người trả trước và người chịu | `GET /members` |
| Xem trước phần chia | `POST /expenses/split-preview` |
| Xem trước khi sửa khoản có thành viên lịch sử | `POST /expenses/split-preview?expenseId={id}` |
| Danh sách khoản chi | `GET /expenses` |
| Xóa mềm khoản chi | `DELETE /expenses/{id}` |
| Tạo khoản chi với UUID do frontend sinh | `POST /expenses` |
| Đọc khoản chi và phiên bản | `GET /expenses/{id}` |
| Thay nội dung khoản chi | `PUT /expenses/{id}` |

Danh sách trả `{items, nextCursor}`, mặc định 50 khoản, tối đa 100. Thứ tự là thời gian phát sinh giảm dần, sau đó UUID giảm dần. Để tải tiếp, gửi `cursor` bằng `nextCursor` và giữ nguyên bộ lọc. Có thể lọc theo `category`, `subjectId` (người ứng hoặc người có phần chia), và cặp ngày `from`, `to` theo giờ Việt Nam, bao gồm ngày đầu và loại trừ ngày cuối. Sau khi thay đổi dữ liệu, tải lại trang đầu.

DELETE gửi cookie, `X-CSRF-Token`, `If-Match` và `Idempotency-Key`, body rỗng. Người tạo hoặc admin được xóa khi mọi phần chia đều chưa xác nhận. Thành công trả 204. Gửi lại cùng key và phiên bản trả 204. Chi tiết và danh sách ẩn khoản đã xóa, database giữ UUID, phân bổ và lịch sử.

Mọi POST/PUT cần cookie phiên, đúng origin và `X-CSRF-Token`. Tạo và sửa cần `Idempotency-Key` riêng cho mỗi thao tác. Khi mất kết nối, gửi lại cùng key, body và precondition. PUT gửi `If-Match` bằng nguyên giá trị `ETag` từ lần đọc hoặc ghi gần nhất, bao gồm dấu ngoặc kép. Với HTTP 412, tải lại trước khi sửa tiếp. Người tạo và quản trị sổ có quyền sửa. Phần đã xác nhận giữ nguyên người, số tiền, người ứng và thông tin xác nhận.

Chia đều (`equal`) hỗ trợ ghim tiền và làm tròn theo 1, 1.000 hoặc 10.000 đồng. Ví dụ tổng 100.500 đồng, ghim người đầu 20.000, đơn vị 1.000, ba người theo thứ tự nhận 20.000, 40.500, 40.000 đồng. Mức cố định (`fixed`) nhân số người phải bằng tổng. Tự nhập (`custom`) cần đúng một số tiền cho từng người, cho phép phần bằng 0.

## Xác nhận và công nợ

- `PUT /expenses/{expenseId}/allocations/{userId}/payment` nhận `{"paid":true}` để ghi nhận đã trả và `{"paid":false}` để hoàn tác. Dùng `X-CSRF-Token`, `If-Match` lấy từ ETag của khoản chi và `Idempotency-Key`. Người tạo khoản hoặc admin sổ được ghi. API lấy số tiền từ phần chia. Một thay đổi thực tế tăng revision và lưu lịch sử người ghi, số tiền, thời điểm. Gửi cùng trạng thái ở phiên bản hiện hành giữ nguyên revision.
- `GET /balances` trả `payableVnd`, `receivableVnd` và danh sách khoản theo từng đối tác trong `toPay`, `toReceive`. Hai chiều tính riêng bằng VND nguyên, biểu diễn dưới dạng chuỗi. Mặc định xem bản thân. Admin có thể truyền `subjectId` của thành viên trong sổ, kể cả thành viên tạm. Dùng đồng thời `from` và `to` để lọc theo ngày phát sinh khoản chi theo giờ Việt Nam, gồm ngày đầu và loại trừ ngày cuối.
- Trước khi bật 0.4.0, áp dụng `005-payment-grants.sql` trên database `rpa_money` sau các script 001–004. Role backend cần UPDATE hai cột xác nhận trên allocation và INSERT vào bảng lịch sử thanh toán.

## Xác nhận theo đợt và báo cáo

| Phương thức và đường dẫn trong sổ | Ý nghĩa |
|---|---|
| `POST /payment-batches` | Xác nhận 1–50 khoản của cùng `debtorId`. Gửi `items` với UUID và revision hiện tại của từng khoản, `X-CSRF-Token` và `Idempotency-Key`. Thành công trả 201 và chi tiết đợt. |
| `GET /payment-batches` | Lịch sử theo thời gian tạo đợt giảm dần. Hỗ trợ `from`, `to`, `subjectId` (người trả nợ), `limit`, `cursor`. |
| `GET /payment-batches/{id}` | Đọc số tiền, tiêu đề, ngày khoản chi và kết quả từng mục tại lúc ghi đợt, kể cả đợt cũ chỉ thành công một phần. |
| `GET /reports/summary` | Báo cáo tổng, theo ngày và theo danh mục. Bắt buộc cặp ngày Việt Nam `from` (gồm), `to` (loại trừ), tối đa 366 ngày. |

Chỉ người tạo từng khoản hoặc admin sổ mới được ghi đợt. Mỗi mục phải có phần liên thành viên dương và chưa xác nhận. Một mục sai phiên bản trả 409 cho toàn đợt. Sau lỗi mạng, gửi lại cùng key và cùng nội dung. Sau lỗi phiên bản, tải lại dữ liệu trước khi người dùng xác nhận lại. Có thể hoàn tác từng phần bằng API thanh toán lẻ. Lịch sử đợt giữ số tiền lúc ghi.

Báo cáo toàn sổ đếm mỗi khoản một lần. Với `subjectId`, tập khoản gồm những khoản thành viên ứng hoặc có phần chia. Các chỉ tiêu được tính từ trạng thái hiện tại và lọc theo ngày phát sinh khoản chi. Quyền xem một thành viên khác giống API công nợ. Toàn sổ trả `null` cho cần trả và cần thu. Trước khi bật 0.5.0, chạy `006-batch-grants.sql` sau các script 001–005.

## Gán thành viên tạm (0.6.0)

Admin gửi `{ "targetUserId": "<UUID người thật>" }` tới `POST /ledgers/{ledgerId}/members/{sourceId}/assignment-preview`. Kết quả liệt kê UUID khoản bị ảnh hưởng, tổng số khoản (gồm cả khoản đã xóa), số khoản đã xóa, tổng phần chia, tổng đã trả và lý do xung đột. Trùng phần chia, trùng hai ghim hoặc biến khoản đã trả thành phần tự chịu sẽ chặn gán.

Gửi cùng body tới `POST .../assignment` với CSRF và `Idempotency-Key`. Có thể gửi ETag của preview trong `If-Match` để kiểm tra phiên bản membership nguồn. Backend kiểm tra lại mọi khoản dưới khóa sổ. Sau khi gán, membership nguồn bị vô hiệu và giữ liên kết đích trong sổ. Khoản chi được tăng phiên bản một lần. Vị trí phân bổ, ghim, thời điểm và người xác nhận thanh toán được giữ lại. Lịch sử đợt theo người nhận gồm cả những đợt dưới tên tạm. Trước khi bật 0.6.0, chạy `007-assignment-grants.sql` sau các script 001–006.

## Nhập khoản ăn VPBank (0.7.0)

Collector gọi `POST /internal/v1/ledgers/{ledgerId}/imports/vpbank-meals` trên Worker bằng Bearer riêng của sổ, JSON và `Idempotency-Key` bằng `externalKey`. NocoBase nhận route này ở tiền tố `/api/rpa-money/internal/v1`. Trước khi gửi, collector xác minh người gửi, routing đến hộp thư cấu hình, thông báo thành công và giao dịch chuyển khoản ghi nợ, loại QRPay/thẻ. Khóa tương thích legacy là SHA-256 của `VPBank|<source-account-trim>|<transaction-code-trim>`. Chỉ gửi key và metadata đã lọc. Backend kiểm tra thời điểm đã phát sinh trong khung 11:30:00–14:00:00 giờ Việt Nam, gồm cả hai đầu.

Chạy `008-vpbank-import.sql` trong database `rpa_money`. DBA cấu hình `meal_import_owner_id` của sổ và tạo 32 byte ngẫu nhiên mã hóa base64url (43 ký tự) cho collector. Lưu SHA-256 của **chuỗi token** ở `money.import_credentials.token_hash`, cùng UUID sổ và scope `imports:write`. Cấp token qua kho bí mật của collector. Để thu hồi một credential, xóa dòng hash tương ứng. Admin nhận khoản ăn phải đang hoạt động và đã liên kết tài khoản thật.

Lần đầu trả 201 và tạo khoản chia custom 100% cho admin. Gửi lại dữ liệu tương đương trả 200 với cùng import ID và expense ID, kể cả sau khi sửa hoặc xóa mềm. Cùng key nhưng dữ liệu khác trả 409 và tạo cảnh báo đã lọc. Admin đọc `GET /api/v1/ledgers/{ledgerId}/imports` với cursor, status và khoảng ngày tiếp nhận [from,to) theo giờ Việt Nam. Đặc tả request/response nằm trong [OpenAPI](./api/openapi.json).

## Kiểm thử trên PostgreSQL

Test tích hợp dùng PostgreSQL 16 dùng một lần và IdP mô phỏng ký RS256. Trên instance thử riêng, tạo database `rpa_money`, chạy 001 và 002, tạo role `rpa_money_backend`, cấp USAGE trên schema `money`, chạy `003-expense-grants.sql` và tạo marker `CREATE TABLE public.rpa_money_disposable_test (id integer)`. Đặt `RPA_MONEY_TEST_DB_URL` trỏ tới database này bằng tài khoản có quyền tạo fixture và SET ROLE. Áp dụng thêm `004-expense-soft-delete.sql` cho cả DB thử và staging để role backend được UPDATE cột `deleted_at`. Trên staging, áp dụng 003 bằng owner sau khi đã cấp các quyền phiên ở trên.

```powershell
yarn test packages/plugins/plugin-rpa-money/src/server/__tests__/session.test.ts --run --single-thread=true
yarn test packages/plugins/plugin-rpa-money/src/server/__tests__/expenses.test.ts --run --single-thread=true
yarn nocobase build plugin-rpa-money --no-dts
```

Worker `docker/production-ha/rpa-money/staging-worker.mjs` phục vụ trang kiểm tra và chuyển tiếp danh sách route cố định. Cấu hình binding `BACKEND_ORIGIN` là HTTPS origin của NocoBase staging. Worker chuyển từ tiền tố public `/api/v1` sang `/api/rpa-money/v1` trên NocoBase. Worker chỉ chuyển cookie RPA và chỉ nhận response gắn header của plugin.
