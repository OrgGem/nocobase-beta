# Build Guide Workflow operations

Từ Build Guide 1.2.3, toàn bộ lượt build chạy qua NocoBase Workflow (`plugin-workflow-build-guide`). Bộ hàng đợi/worker legacy đã được gỡ bỏ hoàn toàn; các guide đã phát hành trước đó vẫn tiếp tục đọc được.

## Prerequisites

- Dùng các package cùng một bản tương thích: `plugin-build-guide-block@1.2.3` và `plugin-workflow-build-guide@0.2.0` (hoặc mới hơn).
- Bật sẵn các plugin AI, Workflow và Workflow Loop mà graph cần. Adapter phụ thuộc vào Build Guide, AI, Workflow và Loop; không cài adapter trước plugin phụ thuộc.
- Xác nhận mọi HTTP và Workflow worker instance chạy cùng bản code. Nếu triển khai tách worker `workflow:process`, kiểm chứng role/queue đó riêng trong staging.
- Sao lưu database và tệp đính kèm trước upgrade. Các collection/field đồng bộ qua `yarn nocobase upgrade`; migration tự động chuyển các Space sang `engine = 'workflow'`, đánh dấu `published = true` cho guide đã hoàn tất trước đây, và đóng các run legacy còn treo ở trạng thái `queued`/`running`.

## Setup and verification

1. Cài và bật Build Guide cùng `plugin-workflow-build-guide`, sau đó chạy `yarn nocobase upgrade`.
2. Với quyền root, gọi resource action `workflowBuildGuide:setup`. Chỉ tiếp tục khi kết quả báo `enabled: true`, không có `blockers`, và revision hiện hành là graph do adapter quản lý.
3. Kiểm tra provider/model trong AI. Tạo hoặc chọn một Space thử nghiệm, cấu hình nguồn/chương và chạy Build.
4. Theo dõi status endpoint/UI: `queued`, `running`, `completed`, `failed`, `cancelled` hoặc `unknown`; kiểm tra execution/job bằng quyền tương ứng. Chỉ dựa vào `canCancel`/`canRetry` trả về từ server để bật thao tác.
5. Xác nhận published guide vẫn đọc được khi rebuild thất bại và sau khi run mới hoàn tất. Kiểm tra HTML/Markdown, User Guide block, picker v1/v2 và `search-guides`.
6. Không tạo revision managed mới khi run revision cũ còn hoạt động. Drain run trước khi provision lại, vì native Workflow có thể disable revision cũ cùng key.

`failed` và `cancelled` mới đủ điều kiện retry theo capability của server. Không retry mù một run `unknown`: xác minh trạng thái provider/Workflow trước; nếu cần dừng, chỉ dùng cancel khi server báo `canCancel`.

## Upgrade and rollback notes

1. Trước khi nâng cấp hoặc rollback, tạm dừng tạo build mới và chờ các run workflow đang hoạt động hoàn tất hoặc hủy bằng thao tác được server cho phép.
2. Giữ adapter và Workflow plugin bật đến khi không còn run workflow hoạt động hoặc đang cần reconcile. Không disable workflow revision đang xử lý run.
3. Không drop collection, xóa artifacts/checkpoints hoặc downgrade schema trong rollback. Nếu trạng thái run là `unknown`, giữ dữ liệu và đối soát execution/job/provider trước khi retry.

## Dependency and lifecycle diagnostics

- `workflowBuildGuide:status` trả `build_guide_unavailable` nếu domain plugin/collections chưa sẵn sàng; setup trả 503 thay vì chạy reconcile lỗi mỗi 30 giây.
- Build trả 503 nếu adapter hoặc managed workflow chưa sẵn sàng; không tạo run hay thay đổi nội dung published.
- Reconciliation dừng timer và chờ lượt đang chạy trước khi app đóng database.
- Client tiếp tục lấy trạng thái run đang được cache là `queued`/`running` sau khi Space đã xóa `activeRunId`; bảng chuyển sang trạng thái cuối mà không cần tải lại trang.
