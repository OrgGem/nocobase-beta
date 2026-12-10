# Kế hoạch sửa Repository ACL

## Phạm vi và hợp đồng

- Chỉ sửa custom plugin Git Manager; không sửa core/base plugin hoặc DB Docker đang chạy.
- Repository read/write kiểm soát thao tác Git. Quyền quản lý role và cấu hình Git tiếp tục theo quyền quản trị đã cấp.
- Người có `roles:update` luôn mở/lưu được tab phân quyền, kể cả khi tự đặt scope rỗng.
- Scope rỗng vẫn là không được truy cập repository, không trở thành quyền không giới hạn.
- Không loại bỏ kiểm tra credential, association, review hoặc subtree cho người dùng bị giới hạn.

## Các bước

1. Sửa lời gọi `ctx.action.mergeParams` để giữ receiver.
2. Đọc/ghi `dataSourcesRolesResources`, actions và scopes của `main`. Ghi transaction, tuần tự theo role; chỉ cập nhật ACL và phát đồng bộ sau commit qua hook của Data Source Manager.
3. Tách quyền mở/lưu phân quyền khỏi các action Git có scope. Trả metadata repository cho trình chỉnh quyền qua endpoint có kiểm tra `roles:update`.
4. Giữ các quyền cấu hình Git từ snippet có sẵn; không cấp quyền quản trị chỉ vì có repository read/write và không ghi đè ACL tường minh của action cấu hình.
5. Migration transaction/idempotent từ bảng legacy cho resource Git. Không ghi đè resource đã có trong ACL main; giữ nguyên scope, quyền fields có chủ đích và bản legacy để đối chiếu. Sửa fields rỗng của action do plugin quản lý thành không giới hạn cột.
6. Sửa UI dùng cùng response quyền/metadata, khóa checkbox khi lưu để tránh request ghi đè nhau; dùng i18n và nhãn truy cập.
7. Test unit và HTTP trên SQLite cô lập: lưu liên tiếp, empty scope, metadata/cột, quyền quản trị, permission giới hạn, transaction rollback, migration lặp lại và loader/sync của Data Source Manager.
8. Chạy test server tuần tự, eslint --fix, kiểm tra TypeScript có thể áp dụng, build v1/v2/server, pack và kiểm tra tarball.

## Tiêu chí hoàn thành

- Không còn lỗi receiver khi đọc collection có scope.
- Tab quyền không tự khóa sau khi lưu, có thể thêm lại repository sau khi bỏ chọn tất cả.
- DB, ACL đang chạy, ACL nạp lại và ACL nhận đồng bộ có cùng scope.
- Migration không làm rộng quyền fields đã cấu hình riêng hoặc ghi đè dữ liệu main mới hơn.
- Artifact mới có đủ server, hai client, locale, migration và externalVersion.

## Triển khai

Sau khi bản sửa local được kiểm chứng: sao lưu DB, cài gói mới, chạy upgrade/migration và rolling restart từng node; kiểm tra các node cùng kết quả trước khi tiếp tục. Công việc hiện tại chưa thay đổi Docker live. Rollback cần cả gói và dữ liệu ACL tương ứng vì phiên bản cũ dùng bảng legacy.

## Kết quả

Hoàn thành bản sửa local cho **plugin-git-manager 1.6.1**.

| Kiểm tra | Kết quả |
| --- | --- |
| role-permissions.test.ts | 9/9 pass |
| repository-access.test.ts | 78/78 pass |
| role-permissions.integration.test.ts | 10/10 pass |
| smoke.test.ts | 21/21 pass |
| RepositoryPermissions.test.tsx | 2/2 pass |
| eslint --fix | Pass trên toàn bộ file TypeScript/TSX đã sửa/thêm |
| TypeScript | 0 diagnostic trên 11 file đã sửa/thêm, theo cấu hình compiler của repo và type môi trường test |
| Build | v1 client, v2 client và server thành công với --no-dts |

Tổng: **120 test pass**. Test tích hợp dùng file SQLite tạm, chạy tuần tự. Có kiểm tra transaction rollback sau khi đã ghi một phần, scope rỗng, scope dùng chung, fields tùy chỉnh, migration lặp lại, không ghi đè ACL main mới hơn, giữ configuration snippet cũ và giữ từ chối tường minh. Application được tạo mới trên cùng DB để xác nhận ACL vẫn đúng sau khởi động.

Tab phân quyền được đưa vào shared component sử dụng API v2, có re-export tương thích cho v1; v2 không còn import component này qua nhánh client v1. Danh sách repository trong tab lấy qua endpoint quản lý role. Các request list/get thông thường vẫn chịu scope đã chọn.

Đồng bộ: kiểm chứng lời gọi cơ chế syncRoleResource chính thức và receiver đọc lại DB; **chưa test truyền message thực giữa hai container Docker**. Chưa cài đặt, chạy migration hoặc restart Docker live. UI được test bằng DOM/component, chưa test browser trên Docker.

Build --no-dts không sinh declaration; inspector cảnh báo các shim .d.ts có sẵn trỏ tới dist chưa có index.d.ts. Không coi đây là kiểm chứng phát hành declaration API.

Artifact: `packages/plugins/plugin-git-manager/plugin-git-manager-1.6.1.tgz` (1,432,211 byte).

SHA-256: `d93e3a1862a5349ef691242e7067ab4fe6a24923abec3e7cd4ddf695c94b00db`.

Archive inspector: pass, không lỗi; đối chiếu nội dung 10 file build quan trọng trong tarball với dist (bao gồm migration, server ACL, hai client và locale): khớp hoàn toàn.
