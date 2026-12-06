# Vòng đời công việc cho NocoBase 2.2

`plugin-team-tasks` quản lý yêu cầu từ tiếp nhận đến phát hành. Người làm việc trên Table block chuẩn. Người duyệt nhận việc trong **Workflow → My manual tasks**. Plugin dùng connector `plugin-data-source-postgres` của fork và nút `@nocobase/plugin-workflow-manual`.

## Quy trình mặc định

| Bước | Người phụ trách gửi | Bằng chứng trước khi gửi | Đầu mối duyệt đề xuất | Khi từ chối |
| --- | --- | --- | --- | --- |
| Tiếp nhận | Điều phối tiếp nhận | Yêu cầu, tác động, ưu tiên | Product Owner | Điều phối bổ sung yêu cầu |
| Phân tích | BA | Phạm vi, tiêu chí nghiệm thu, ước lượng | Product Owner và Tech Lead cùng duyệt | BA chỉnh phân tích |
| Phát triển | Trưởng nhóm phát triển | Merge request và kết quả CI | Người rà soát mã độc lập | Nhóm phát triển sửa |
| Kiểm thử | QA Engineer | Báo cáo test và lỗi còn mở | QA Lead | Nhóm phát triển sửa và gửi qua kiểm thử lại |
| UAT | Điều phối UAT | Kết quả nghiệm thu nghiệp vụ | Business Sponsor | Nhóm phát triển sửa, QA kiểm thử, nghiệp vụ nghiệm thu lại |
| Go-live | Người phụ trách triển khai | Khung giờ, kế hoạch triển khai và hoàn tác | Release Manager và Service Owner cùng duyệt | Người phụ trách triển khai chỉnh kế hoạch |

Mỗi lần duyệt thành công chuyển task sang người phụ trách bước kế tiếp. Ở Phân tích và Go-live, tất cả người duyệt được cấu hình phải đồng ý, một người từ chối sẽ trả việc. Ở bốn bước còn lại, quyết định đầu tiên có hiệu lực. Người gửi và người duyệt phải là các tài khoản khác nhau. Người từ chối ghi lý do. Quản trị viên có thể đổi đích trả về trong phạm vi bước hiện tại hoặc trước đó.

Sau khi duyệt go-live, task ở **Chờ triển khai**. Người phụ trách phát hành ghi mã lần triển khai và kết quả kiểm tra thực tế rồi chọn **Xác nhận đã triển khai** để đóng. Quyết định triển khai và thời điểm triển khai được lưu riêng.

Cách chỉ định người duyệt theo trạng thái, tách đường đồng ý và đường trả lại, tham khảo cách Jira Service Management cấu hình một bước duyệt. [Atlassian – Add an approval step to a workflow](https://support.atlassian.com/jira-service-management-cloud/docs/add-an-approval-to-a-workflow/)

## Cài và khởi tạo

1. Bật Data Source Manager, `plugin-data-source-postgres` từ phiên bản 2.1.1, Workflow, Manual node và `plugin-team-tasks` trên NocoBase 2.2.x của fork.
2. Trong **Data Source Manager**, thêm kết nối **External PostgreSQL** có khóa **`teamTasks`**, trỏ tới database nghiệp vụ và schema **`team_tasks`**. Có thể dùng kết nối đã lưu của connector. Tài khoản kết nối cần quyền tạo hai schema `team_tasks`, `team_tasks_store` khi khởi tạo lần đầu và DDL trong hai schema này. Cấu hình kết nối, SSL và thông tin xác thực thuộc Data Source Manager.
3. Mở **Settings → Vòng đời công việc → Nguồn và workflow**, chọn **Khởi tạo nguồn và workflow**. Thao tác chạy migration trong một transaction PostgreSQL, nạp hai view cùng khóa bản ghi và tạo sáu workflow Manual với khóa ổn định. Có thể chạy lại để hoàn thành phần còn thiếu sau gián đoạn. Workflow đã có và cấu hình của dự án được giữ lại.
4. Trong **Đầu mối theo dự án**, nhập mã dự án và tên kỹ thuật của vai trò NocoBase được tạo yêu cầu, rồi chọn người phụ trách, người duyệt, đích trả lại và số giờ duyệt cho sáu bước. Ví dụ, project `OPS` nhận yêu cầu từ vai trò `ops-members`. Danh sách người dùng hỗ trợ tìm theo tên. Chỉ những dự án đã lưu đủ sáu bước mới nhận task.
5. Trong phân quyền nguồn `teamTasks`, cấp `list/get` cho hai collection **`tasks`** và **`taskReviews`** theo dự án mà vai trò được xem. Ví dụ, scope cho vai trò `ops-members` là `project = OPS` trên từng collection. Giao quyền trang điều phối qua snippet `pm.plugin-team-tasks` cho người quản trị. Vai trò được tạo yêu cầu, quyền đọc bảng và quyền quản trị có thể giao riêng.
6. Trong UI Builder, thêm Table block nguồn **`teamTasks → tasks`**, chọn các cột mã, dự án, tiêu đề, ưu tiên, bước, người phụ trách, trạng thái và hạn duyệt. Bật **Tạo công việc** ở thanh công cụ và **Xử lý bước** ở hành động trên dòng. Thêm Table block **`teamTasks → taskReviews`** để xem bằng chứng, lý do trả lại và lịch sử theo `taskId`. Có thể đặt view lọc `ownerId = người dùng hiện tại` hoặc `status = in_review`.
7. Người phụ trách mở dòng task, ghi bằng chứng rồi gửi duyệt. Người duyệt mở phiếu trong **My manual tasks**. Ở client v2 của fork 2.2.52, nút trong chi tiết phiếu mở trang Manual của client v1. Nội dung phiếu hiển thị tên task, mô tả, bằng chứng và hạn duyệt. [NocoBase – Manual node](https://nocode.docs.nocobase.com/workflow/nodes/manual)

## Dữ liệu và vận hành

| Vị trí | Nội dung |
| --- | --- |
| PostgreSQL ngoài · `team_tasks_store.projects`, `routes` | Mã dự án, vai trò tiếp nhận và quy tắc theo bước |
| PostgreSQL ngoài · `team_tasks_store.tasks` | Mô tả công việc, ưu tiên, bước, phiên bản, người tạo và xác nhận triển khai |
| PostgreSQL ngoài · `team_tasks_store.reviews` | Một lượt gửi theo task và phiên bản, bằng chứng, người gửi, danh sách duyệt đã chốt, đích trả lại, hạn, các quyết định và mã execution |
| PostgreSQL ngoài · `team_tasks.tasks`, `team_tasks."taskReviews"` | Hai view chỉ đọc cho Table block, bộ lọc và phân quyền |
| Nguồn hệ thống NocoBase | Tài khoản, vai trò, metadata nguồn, cấu hình workflow, execution, job, phiếu Manual và phản hồi của người duyệt |

Người phụ trách hiện tại theo cấu hình dự án. Khi đổi đầu mối, danh sách người duyệt, hạn và đích trả về của phiếu đã gửi vẫn theo bản chụp khi gửi. Bằng chứng và mô tả nghiệp vụ được đọc từ PostgreSQL ngoài khi mở phiếu. Workflow giữ mã tham chiếu, người duyệt và kết quả thao tác gồm lý do trong bản ghi Manual. Khi sao lưu hoặc khôi phục, cần phối hợp hai database để bảo toàn liên kết theo ID.

Sáu workflow được dùng chung cho các dự án. Ví dụ, khi lưu thêm dự án `FIN`, bước UAT sẽ lấy danh sách người duyệt của `FIN`. Quản trị viên thay người duyệt tại **Đầu mối theo dự án**. Nếu bổ sung node vào workflow, giữ nút Manual có khóa `team_task_gate`, biểu mẫu `teamTaskReview` cùng hai quyết định `approve` và `reject` để plugin đối chiếu kết quả.

**Theo dõi duyệt** hiển thị số phiếu chờ, quá hạn và thời điểm gửi sớm nhất theo dự án và bước. SLA tính theo giờ liên tục kể từ lúc gửi. Để tra một trường hợp cụ thể, mở lịch sử task rồi dùng `workflowId` và `executionId` trong Workflow. Đối soát nền xử lý theo lô, dùng khóa sự kiện cố định khi gửi lại và lấy kết quả từ phiếu Manual thật. Workflow bị hủy hoặc lỗi sẽ ghi nhận lượt bị gián đoạn và trả về bước đang làm để gửi lượt mới. Có thể dùng **Đối soát phiếu chờ** để chạy ngay lô đến hạn. Giữ lịch sử execution của sáu workflow cho đến khi kết quả đã được đối soát.

### API nghiệp vụ

Các action dùng phiên đăng nhập NocoBase. Người phụ trách bước được xác định trên server. Mã dự án của task được cố định lúc tạo.

| Action | Tham số chính | Kết quả |
| --- | --- | --- |
| `teamTasks:intakeProjects` | Phiên và vai trò hiện tại | Dự án được tạo yêu cầu |
| `teamTasks:createTask` | `project, title, description?, priority?, requestKey` | ID task. Dùng lại cùng UUID và nội dung khi retry |
| `teamTasks:submit` | `taskId, revision, evidence` | Lượt duyệt duy nhất của phiên bản |
| `teamTasks:reviewDetail` | `filterByTk` là ID của phiếu Manual | Bằng chứng của phiếu thuộc người đăng nhập |
| `workflowManualTasks:submit` | ID phiếu và `result = { teamTaskReview: { reason }, _: "approve" hoặc "reject" }` | Quyết định của người được giao |
| `teamTasks:release` | `taskId, revision, evidence` | Xác nhận triển khai sau go-live |

Ví dụ, cùng một người bấm **Gửi duyệt** hai lần trên phiên bản 4 với cùng bằng chứng sẽ nhận cùng mã lượt duyệt. Khi QA trả về phát triển, task tăng phiên bản. Một cửa sổ trình duyệt còn mở phiên bản 4 phải tải lại trước khi gửi.

### Kiểm tra trong checkout

`yarn test packages/plugins/plugin-team-tasks/src/server/__tests__/lifecycle.test.ts --run` kiểm tra ma trận bước. Đặt `TEAM_TASKS_TEST_POSTGRES=1` rồi chạy `yarn test packages/plugins/plugin-team-tasks/src/server/__tests__/external-workflow.integration.test.ts --run` để dựng PostgreSQL 16 tạm qua Docker và chạy cùng NocoBase test server. Test đóng container riêng sau khi chạy. Build từ root bằng `yarn nocobase build plugin-team-tasks --no-dts`, rồi chạy `npm pack` tại thư mục plugin.
