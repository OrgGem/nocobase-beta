# Triển khai Atlas App Builder trên NocoBase 2.x

`plugin-app-builder-advance` bổ sung sáu công cụ và ba skill cho Atlas. Người dùng chọn một Table trên trang Modern UI hoặc đính kèm một tab, xem phương án trong chat và áp dụng theo quy tắc của role đang dùng. Plugin hỗ trợ cập nhật bản ghi và tạo workflow bằng cùng hệ thống quyền. Hai entry client phục vụ NocoBase 2.x khi mở trang FlowModel trong host v1 hoặc v2.

## Dùng ngay trong Atlas

1. Chọn **Pick block** trực tiếp trên block đang mở (Table, Form, Details, FilterForm, List, GridCard, Kanban, Markdown...) để sửa nhanh block đó, hoặc bấm **Chọn trang / tab** trong menu ngữ cảnh chat (có nút 1-click **Đính kèm trang hiện tại** cho cả trang trống lẫn trang đã có block, hoặc chọn đích danh **Block trong trang**). Cả hai cách chọn đều tự động được ghi nhớ xuyên suốt các lượt chat tiếp theo và có thể dùng kết hợp mà không xung đột.
2. Nhắn yêu cầu sửa block, ví dụ: “Thêm tất cả các trường vào bảng này”, “Ẩn cột id, đưa cột Trạng thái lên trước Tiêu đề và đổi tiêu đề bảng thành Lịch sử duyệt”. Mặc định với thao tác giao diện (`ui.field`, `ui.design`) khi vai trò hiện tại có quyền thiết kế `flowSurfaces`, phương án được áp dụng và làm mới ngay trực tiếp trên giao diện đang mở (quản trị viên vẫn có thể đổi về `ask` hoặc `block` theo từng role).
3. Để **tạo mới các block trên trang trống** hoặc thêm/sắp xếp bố cục nhiều block trên trang đã chọn, dùng **Chọn trang / tab** → **Đính kèm trang hiện tại** và nhắn yêu cầu, ví dụ: “Tạo bộ lọc tìm kiếm và bảng danh sách Hóa đơn trên trang này” hoặc “Tạo bảng Kanban theo Trạng thái và form thêm mới bên cạnh”. Atlas tự tra cứu danh sách collection & fields theo đúng quyền ACL của người dùng, khởi tạo đầy đủ các block (`table`, `filterForm`, `createForm`, `editForm`, `details`, `list`, `gridCard`, `kanban`, `calendar`, `markdown`, `iframe`) kèm dàn bố cục nhiều cột (`rows`) và làm mới trực tiếp trên trang mà không cần F5.
3. Để cập nhật dữ liệu, chỉ rõ datasource, collection, khóa bản ghi hoặc bộ lọc. Ví dụ “Trên bảng này, đổi trạng thái của các đơn đã lọc thành Đã xử lý”. Nếu thiếu bộ lọc đang hiển thị, Atlas cần người dùng chỉ rõ phạm vi.
4. Để tạo workflow, mô tả trigger, điều kiện và các field cần đọc hoặc cập nhật. Ví dụ “Sau khi gửi form đơn hàng, đọc mức ưu tiên của đơn rồi cập nhật trạng thái khi mức ưu tiên là Cao”. Plugin tạo bản nháp đã tắt, trả ID và workflow key. Việc nối nút và bật phiên bản có phương án riêng.
5. Ở chế độ mặc định, thẻ trong chat hiển thị thay đổi và nút **Áp dụng thay đổi**. Người dùng có thể từ chối hoặc đọc lại kết quả. Mở lại trang sẽ đọc cấu hình đã lưu trên server.

## Công cụ và các mốc triển khai

| Mốc | Công cụ và cơ chế | Điều kiện nghiệm thu |
| --- | --- | --- |
| Phạm vi và quyền | `app_builder_inspect_surface` đọc attachment từ lượt chat đã lưu, kiểm tra chủ sở hữu, route khả dụng, layout, cây FlowModel và metadata datasource. | Chọn Table của trang A chỉ sửa được trong Table đó. Chọn tab chỉ sửa được các node thuộc tab. |
| Giao diện | `app_builder_plan_ui` lập danh sách thao tác addField, compose, configure, layout hoặc bindWorkflow. Backend gọi Flow Surfaces theo UID đã kiểm chứng. | Cột hiện đúng một lần. Thêm block giữ nội dung cũ. Filter nối đúng bảng. Layout chứa đủ các block trực tiếp của grid. |
| Dữ liệu | `app_builder_plan_records` đọc các khóa và giá trị trước khi ghi, giữ tối đa 100 bản ghi, phân biệt quyền sửa một bản ghi và sửa theo bộ lọc. | Bản ghi mới lọt vào bộ lọc sau khi duyệt được loại khỏi kế hoạch. Bản ghi đổi giá trị hoặc mất quyền được báo riêng. |
| Workflow | `app_builder_plan_workflow` tạo draft, revision cùng key hoặc phương án bật. Node record, condition và end được biên dịch thành đồ thị native. | Bản nháp đọc lại khớp định nghĩa. Điều kiện tham chiếu field của bước đọc tổ tiên. Quyền áp dụng cả khi workflow thực hiện bước ghi. |
| Áp dụng và vận hành | `app_builder_submit` kiểm tra policy, chờ phê duyệt hoặc áp dụng. `app_builder_get_result` trả trạng thái, các bước đã xác minh và lỗi còn lại. | Bấm hai lần không tạo thêm cột. Khi lỗi giữa chừng có thể đọc phần đã lưu và chỉ tiếp tục các bước chưa xác minh. |

Ba skill `app-builder-ui`, `app-builder-records` và `app-builder-workflows` dùng trình tự kiểm tra metadata, lập phương án, áp dụng và đọc lại từ các skill NocoBase/nb. Khi chạy trong ứng dụng, chúng gọi các công cụ đã đăng ký với Atlas. Server thực hiện các resource action của chính app qua HTTP nội bộ. Không cần cài CLI trên container.

## Phân quyền và phê duyệt

Trong **App Builder Advance**, chọn role, thao tác và một trong ba chế độ tự động, hỏi trước hoặc chặn. Một thao tác chưa cấu hình mặc định hỏi trước. Khi dùng role gộp, quy tắc nghiêm nhất của các role hiệu lực sẽ áp dụng. UI vẫn cần quyền thiết kế native như `ui.flowSurfaces`. Tài khoản cập nhật bản ghi cần quyền đọc các field dùng để xác định phạm vi, quyền sửa các field đích và quyền trên chính bản ghi đó. Quản trị viên gán quyền trang cấu hình bằng ACL snippet của plugin.

Mỗi phương án gắn với app, chủ cuộc chat, tập role, lượt chat và đích. Thời hạn phê duyệt là 30 phút. Trước mỗi lần áp dụng, server đối chiếu lại quyền. Cấu hình UI ảnh hưởng tới những người dùng chung trang. Ghi dữ liệu dùng các collection nghiệp vụ do Collection Manager quản lý trên nguồn main hoặc connector có resource action tương ứng. Khóa bản ghi đơn, giá trị ghi dạng scalar và các toán tử lọc được mô tả trong schema của công cụ.

## Danh tính workflow

**After Action.** Đối với action create hoặc update đã xác thực, plugin gắn execution với user và role của request khởi phát. Worker dùng thông tin này và kiểm tra lại quyền native khi chạy node `appBuilderRecordAction`. Việc tạo và bật workflow đòi hỏi quyền quản trị workflow. Khi chỉnh workflow do plugin quản lý, Atlas tạo bản nháp khác cùng key để giữ phiên bản hiện hành cho tới khi bật bản mới.

**Schedule và Webhook.** Quản trị viên tạo tài khoản ủy quyền, tạo API key gắn với đúng role trong NocoBase, đưa key vào một secret trên server, rồi lưu phạm vi trong **Delegated workflows**. Dùng workflow key ổn định để grant có thể tái sử dụng qua các revision. Mỗi lần bật hoặc chạy đều kiểm tra trigger, đồ thị, user, role, quyền native và phạm vi grant. Webhook dùng trigger `webhook` do plugin chính thức đăng ký. Instance cần cài và bật trigger đó để tạo loại bản nháp này.

Ví dụ grant cho phép cập nhật field `status` của các đơn thuộc khu vực Bắc. Các tên trong ví dụ cần được thay bằng giá trị thật của app.

```json
{
  "workflowKey": "abExample",
  "userId": 27,
  "role": "order_operator",
  "secretRef": "APP_BUILDER_KEY_ORDERS",
  "triggers": ["schedule"],
  "enabled": true,
  "rules": [{
    "dataSource": "main",
    "collection": "orders",
    "action": "update",
    "fields": ["status"],
    "where": [{ "field": "region", "operator": "$eq", "value": "North" }]
  }]
}
```

## Kết quả và khôi phục

Server khóa theo tab, collection hoặc workflow khi một phương án đang thực hiện, lưu kết quả sau mỗi bước và đọc lại đối tượng. Phiên bản UI đã đổi kể từ lúc lập phương án sẽ cần kiểm tra lại. Khi kết quả là `partial`, mở **Đọc lại kết quả** trước khi thử tiếp. Bản ghi biến mất khỏi phạm vi quyền hoặc workflow bị thu hồi grant sẽ dừng ở bước tương ứng. Các connector ngoài quyết định khả năng giao dịch và thời điểm dữ liệu đã ghi trở nên đọc được.

Plugin ghi mã phương án, user, role, loại thao tác, kết quả và số bước đã hoàn tất vào log. Phương án có thể chứa giá trị nghiệp vụ, vì vậy API của plugin kiểm tra chủ sở hữu trước khi trả về. Các bảng nội bộ chặn truy cập trực tiếp qua resource API. Khi gỡ plugin cần tắt các workflow đang dùng loại node của plugin.

## Build và nghiệm thu

Chạy các test server tuần tự, chạy test client, lint và build tại gốc repository.

```powershell
yarn nocobase build plugin-app-builder-advance --no-dts
Set-Location packages/plugins/plugin-app-builder-advance
npm pack
```

Gói phát hành chứa client, client-v2, server, locale, externalVersion và ba thư mục skill dưới `dist/ai/skills`. Nghiệm thu trên instance đích gồm chọn Table từ chat thật, duyệt, nhìn thấy cột trên bảng đang mở, tải lại trang, và lặp lại với role thiếu quyền. Kiểm tra riêng các datasource ngoài và plugin webhook thực tế đang dùng ở instance đó.
