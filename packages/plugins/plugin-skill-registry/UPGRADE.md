# Nâng cấp Skill Registry 0.2

Phiên bản này thay đổi hợp đồng nội bộ giữa Skill Registry và Git Manager để
mọi lần đọc repository đều mang theo danh tính người dùng. Điều này chặn việc
một người có quyền quản lý Skill Registry đọc repository Git nằm ngoài scope
`gitManager:fileContent` của họ.

## Từ 0.2.14 lên 0.2.15

- Cập nhật plugin và tải lại giao diện v1 hoặc v2. Bản này dùng các bảng hiện có. Không cần biến môi trường mới hoặc bật API công khai.
- Trong **Skills**, danh sách mặc định hiển thị các gói đã công bố mà tài khoản được phép xem, kể cả gói chỉ có bản beta. Mở **Kỹ năng từ nguồn** để xử lý xung đột và công bố ứng viên. Mở **Của tôi và được chia sẻ** để xem các gói cá nhân. Bản nháp nằm trong **Markdown skills**.
- Vai trò có quyền đọc hoặc quản lý Skill Registry được dùng API `skillRegistryAdmin:listCatalog`. Nếu cấp quyền từng action, hãy cấp quyền này cho người dùng Catalog.
- Lưu một kỹ năng Markdown ở chế độ riêng tư sẽ thu hồi ngay mọi lượt chia sẻ. Khi đổi lại sang chế độ chia sẻ, chủ sở hữu cần cấp lại từng quyền.
- Tên gói đã liên kết không thể đổi. Nếu đã thu hồi phiên bản hoặc muốn chuyển kênh, hãy công bố Markdown với số phiên bản mới. Lịch sử cũ được giữ nguyên.
- Bản cập nhật không ghi đè dữ liệu cũ. Nếu trước đây đã đổi một kỹ năng sang riêng tư nhưng gói đã công bố vẫn ở chế độ chia sẻ, chủ sở hữu hãy lưu lại cài đặt riêng tư. Nếu gói có cả liên kết với nguồn nhập và Markdown, cần đối soát nguồn trước khi công bố tiếp.

## Giới hạn theo app từ 0.2.11

Khi đặt `maxSourceTreeEntries` hoặc `maxSourceTreeOutputBytes` trong Settings, hãy triển khai Git Manager 1.2.28 trước hoặc cùng lúc với Skill Registry 0.2.11. Git Manager áp dụng giới hạn cho từng lần đọc và giữ mức trần của deployment. Với Git Manager cũ, thao tác đọc cây có override trả `SOURCE_PROVIDER_UNAVAILABLE` (HTTP 424). Các Git source dùng giới hạn mặc định vẫn tương thích với phiên bản tối thiểu bên dưới.

## Nâng cấp phối hợp

Khi dùng Git source hoặc nút Install vào Agent Orchestrator, hãy nâng cấp cùng
lúc các plugin sau:

| Plugin | Phiên bản tối thiểu | Lý do |
| --- | --- | --- |
| `plugin-git-manager` | `1.2.24` | Cung cấp registry content contract v2 với actor context. |
| `plugin-skill-registry` | `0.2.2` | Truyền actor context, lưu xác nhận repository và khóa install/rollback. |
| `plugin-agent-orchestrator` | `1.1.3` | Tạo tên local skill không va chạm và hỗ trợ rollback an toàn. |

Không nâng cấp riêng Git Manager 1.2.24+ khi một Skill Registry cũ vẫn đang dùng
Git source. Plugin cũ không thể truyền actor context; Git Manager mới sẽ từ
chối request đó thay vì âm thầm bỏ qua repository scope.

## Sau khi nâng cấp

1. Cài Git Manager 1.2.24 và Skill Registry 0.2.2 trong cùng đợt triển khai.
   Không bật lại scheduled sync ở khoảng giữa hai lần nâng cấp.
2. Đăng nhập bằng user có `gitManager:fileContent` trên repository đích.
3. Mở từng Git source trong Skill Registry, lưu lại hoặc chạy manual sync một
   lần. Thao tác này ghi nhận authorization mới.
4. Scheduled sync chỉ chạy lại sau khi source đã được xác nhận. Source cũ chưa
   được xác nhận sẽ có lỗi `SOURCE_REPOSITORY_ACCESS_REAUTHORIZATION_REQUIRED`.

Ví dụ: user `content-editor` có quyền quản lý catalog nhưng chỉ có scope Git
cho repository `42`. Họ có thể tạo/sync source trỏ đến `42`, nhưng không thể
đổi source sang repository `99`. Một scheduler sau đó chỉ sync lại binding
`42` đã được `content-editor` xác nhận; nó không tự có thêm quyền đọc `99`.
