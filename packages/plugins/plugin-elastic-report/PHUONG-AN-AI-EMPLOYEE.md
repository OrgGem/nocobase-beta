# Phương án tích hợp Elastic Report với AI Employee

Phạm vi đề xuất là NocoBase 2.x, trang dùng client v2 và plugin Elastic Report 0.7.0 trên nhánh `main`. Mục tiêu là để người dùng tạo report trong Settings và chỉnh cách một block hiển thị report ngay từ cuộc trò chuyện, với cùng quyền mà phiên người dùng đang có.

## Quyết định kiến trúc

Giữ `ElasticReportService` làm nơi xử lý nghiệp vụ report. Settings gọi qua resource `esReportService`. AI Employee gọi qua tool backend có kiểm tra quyền và chuyển tiếp `ctx` của phiên. Dùng lại hai collection `esReports` và `esReportDataViews`. Cấu hình riêng của từng block tiếp tục nằm trong FlowModel của block đó.

| Ý định của người dùng | Đối tượng thay đổi | Cách thực hiện |
| --- | --- | --- |
| “Tạo biểu đồ doanh thu theo tháng trong Settings” | Một saved report | Dùng các tool có sẵn theo thứ tự tìm Data View, kiểm tra field, preview, rồi lưu. Trả về `reportId` và trạng thái publish thực tế. |
| “Sửa công thức của report Doanh thu” | Định nghĩa report dùng chung | Đọc spec hiện tại qua `es_list_reports(reportId)`, giữ các cấu hình ngoài yêu cầu, preview rồi cập nhật đúng ID. Các block tham chiếu report sẽ dùng công thức mới. |
| “Ẩn toolbar trên biểu đồ này” | Một block trên trang | Lấy UID từ block đã chọn trong chat, đọc cấu hình hiện tại, rồi cập nhật riêng `showToolbar`. |
| “Đổi block này sang report Doanh thu” | Tham chiếu `reportId` của một block | Kiểm tra quyền sửa trang và khả năng sử dụng report đích rồi đổi liên kết. Các block khác tiếp tục dùng liên kết riêng. |

## Công việc cần triển khai

**1. Tái sử dụng bộ chọn block trong chat.** AI Employee v2 đã có **Pick block**, trả về UID của model được chọn. Dùng UID đó làm `blockUid`. Lấy định danh trang từ ngữ cảnh route đang mở và đối chiếu với cây model trên server. Nếu ngữ cảnh hiện tại chỉ cung cấp UID block, giải trang cha trên server. Khi một yêu cầu chỉ nói “block này” mà có nhiều block đính kèm, để người dùng chọn đúng block trước khi ghi. Trong Settings, thao tác tạo mới chỉ cần Data View, thao tác sửa report cần `reportId`.

**2. Đăng ký hai tool backend mới cho employee.** Tên dưới đây là tên đề xuất trong registry. Đăng ký chúng qua adapter AI nội bộ của plugin. Catalog hiện tại còn cấp tool cho MCP, nên bổ sung hai tool tại điểm đăng ký nội bộ để việc triển khai không tự động mở thêm thao tác qua MCP.

| Tool đề xuất | Đầu vào | Kết quả và hành vi |
| --- | --- | --- |
| `elastic-report-es_describe_block` | `blockUid`, `pageUid` nếu có | Xác minh loại model và quyền đọc trang. Trả về UID trang/block, các thuộc tính hiển thị và thông tin report trong phạm vi người dùng được xem. Có thể dùng với block chưa chọn report. |
| `elastic-report-es_configure_block` | `blockUid`, `pageUid`, `changes`, giá trị cũ của các trường định sửa | Áp dụng các trường được hỗ trợ, trả về UID và thay đổi đã lưu. Đặt mặc định `ASK` cho tool ghi. Mỗi lần thực thi đều kiểm tra quyền phía server, kể cả sau khi người dùng xác nhận. |

`changes` nhận `reportId`, `showToolbar`, `compact`, `subscribeDashboardFilters` và `syncGroup`, đúng với form cấu hình hiện tại. Kiểm tra kiểu và từ chối khóa lạ. Ví dụ dưới đây chỉnh một block và giữ nguyên report đang gắn.

```json
{
  "pageUid": "sales-page",
  "blockUid": "monthly-revenue-block",
  "expected": { "showToolbar": true },
  "changes": { "showToolbar": false }
}
```

**3. Lưu qua FlowModel.** Phía server đọc lại model mới nhất, xác minh `use === 'ElasticReportBlockModel'` và xác minh block nằm trong cây của trang đích. Trong một transaction, khóa bản ghi cần sửa, kiểm tra giá trị mong đợi rồi gộp thay đổi vào `stepParams.elasticReportBlockSettings.editReport`. Với block cũ còn thiếu trường, dùng mặc định của model khi so sánh. Giữ toàn bộ các flow và step khác khi gọi repository của Flow Engine vì `patch` gộp nông ở cấp options. Nếu thay đổi đã có hiệu lực, trả kết quả thành công. Nếu trường đích vừa bị người khác đổi sang giá trị khác, trả xung đột để agent đọc lại. Sau khi lưu, client làm mới model đích. Tải lại trang phải cho cùng kết quả.

**4. Áp quyền theo từng đối tượng.**

| Thao tác | Kiểm tra phía server |
| --- | --- |
| Đọc hoặc chạy report | Dùng guard hiện có cho report và Data View. Khi chạy, giữ `lockedFilters` và user context như đường gọi hiện tại. |
| Tạo hoặc sửa report trong Settings | Dùng `assertCanManageReports`. Khi tạo bản nháp, truyền rõ `published: false` vì tool lưu hiện mặc định publish. Khi sửa report cũ, giữ trạng thái publish hiện tại trừ khi người dùng yêu cầu đổi. |
| Chỉnh block | Kiểm tra quyền truy cập route/trang và quyền ghi FlowModel theo ACL của phiên. Upstream khai báo snippet `ui.flowModels` cho `flowModels:*`. Việc gọi repository trực tiếp cần thực hiện kiểm tra này trước khi ghi. Quyền quản lý report tự nó chưa đủ để sửa trang. |
| Thay report của block | Ngoài quyền chỉnh block, áp cùng điều kiện với bộ chọn report của UI, gồm report đã publish và caller được phép truy cập. Khi người khác xem trang, backend vẫn kiểm tra quyền đọc report của chính họ. |

**5. Cập nhật hướng dẫn cho employee.** Bổ sung hai tool vào skill Elastic Report của plugin. Hướng dẫn agent phân biệt thay đổi report dùng chung với thay đổi riêng trên một block. Với yêu cầu gồm cả tạo report và gắn block, xác minh đích và quyền trước khi ghi khi có thể. Nếu report đã lưu nhưng thao tác gắn thất bại, trả về ID report và nguyên nhân. Lần thử lại dùng ID đã lưu để tránh tạo bản sao.

## Trình tự bàn giao và nghiệm thu

| Đợt | Phạm vi | Tiêu chí đạt |
| --- | --- | --- |
| 1. Report trong Settings | Cấu hình employee với các tool report hiện có. Kiểm tra preview, lưu nháp và publish. | Người có quyền tạo được report và mở lại trong Settings. Viewer bị từ chối khi lưu. Trạng thái nháp/publish trả trong chat khớp bản ghi. |
| 2. Block hiện hữu | Triển khai hai tool, dùng Pick block và bổ sung hướng dẫn cho employee. | Hai block cùng dùng một report, ẩn toolbar trên một block, tải lại trang và kiểm tra cả hai. Kiểm tra thêm block chưa gắn report, UID sai trang, role chỉ quản lý report, report đích bị giới hạn, hai người sửa đồng thời và gửi lại cùng yêu cầu. |
| 3. Thêm block mới | Từ bản 0.9.0, chọn **Work context → Đích thêm block báo cáo**, chọn trang/tab và report đã phát hành. Gửi yêu cầu cho Atlas và duyệt công cụ `elastic-report-es_add_report_block`. | Block được thêm ở cuối tab. Nếu tab đã có block hiển thị cùng report, Atlas trả lại UID của block đó. Trang tắt thanh tab sử dụng tab mặc định. |

Đợt 2 sử dụng lại bộ chọn block, kho lưu FlowModel và DB hiện có. Khi triển khai, kiểm chứng cách ánh xạ route sang page/grid trên instance đích, nhất là với trang nhiều tab. Với block tham chiếu một template dùng chung, chỉ cho ghi sau khi xác định thay đổi được lưu riêng cho instance. Các bước nghiệm thu trên là tiêu chí cho bản triển khai sắp tới.

## Điểm đối chiếu trong mã nguồn

- [Đăng ký native tool và MCP trong plugin](src/server/plugin.ts), [catalog tool report](src/server/mcp/ElasticReportToolCatalog.ts) và [guard quyền](src/server/acl-guard.ts).
- [Cấu hình block v2](src/client-v2/models/ElasticReportBlockModel.tsx) và [skill hiện tại của employee](src/ai/skills/elastic-report/SKILLS.md).
- [Bộ chọn block của AI Employee](../@nocobase/plugin-ai/src/client-v2/ai-employees/context/flow-models.tsx), [snippet quyền FlowModel](../@nocobase/plugin-flow-engine/src/server/server.ts) và [cách repository lưu patch](../@nocobase/plugin-flow-engine/src/server/repository.ts).
