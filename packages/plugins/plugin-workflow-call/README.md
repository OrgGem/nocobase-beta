# Gọi workflow con

`plugin-workflow-call` bổ sung node **Gọi workflow con** (Call workflow) cho cả hai canvas của NocoBase 2.2.52 trong repo này. Cài gói `.tgz` trong Plugin Manager, bật plugin **Workflow**, rồi bật **Workflow: Gọi workflow con**.

## Ví dụ tính phí vận chuyển

1. Tạo workflow B **Tính phí vận chuyển** với trigger **Collection event** trên bảng đơn hàng và chọn chế độ **đồng bộ**. Thêm node **Output** rồi đặt giá trị kiểu số là `30000` hoặc chọn biến từ bước tính phí. Bật B. Trigger gốc của B vẫn chạy theo sự kiện đã cấu hình.
2. Trong workflow A **Xử lý đơn hàng**, thêm node **Gọi workflow con** ở nhóm điều khiển luồng. Chọn B. Mở cấu hình node vừa tạo, đặt tham số `data` là ID đơn hàng từ trigger của A. Collection event của B sẽ dùng ID để tải bản ghi. Với loại trigger khác, điền các tham số mà thao tác chạy theo yêu cầu của trigger đó chấp nhận.
3. Trong node **Update record** tiếp theo của A, chọn đơn hàng cần cập nhật. Ở trường phí vận chuyển, mở bộ chọn biến và chọn **Kết quả node → Gọi workflow con**. Đơn hàng sẽ nhận số `30000`.
4. Trong lịch sử workflow, đối chiếu `parentExecutionId` của B với ID execution của A. Job gọi lưu `childWorkflowId` và `childExecutionId` trong `meta`.

## Kết quả và xử lý lỗi

- A có thể đồng bộ hoặc bất đồng bộ. Mỗi lần gọi sử dụng phiên bản hiện hành đang bật của B. Trigger của B phải hỗ trợ thực thi theo yêu cầu và có chế độ thực thi đồng bộ.
- Node **Output** được thực thi cuối cùng trong B quyết định kết quả. B thành công và không chạy qua Output thì A nhận `null`. Số, boolean, chuỗi, object và mảng giữ nguyên kiểu JSON. Có thể dùng node ánh xạ JSON để chọn các thuộc tính của object.
- Nếu B bị tắt, bị xóa, từ chối đầu vào hoặc kết thúc lỗi, node gọi báo lỗi và nhánh cha dừng theo quy tắc workflow. Nếu B vẫn còn bước đang chờ khi trả về, plugin yêu cầu engine hủy lần thực thi đó. Các lời gọi lồng nhau dùng giới hạn gọi lặp (`stackLimit`) của workflow engine.
- Trên SQLite, hai execution khởi chạy cùng lúc có thể gặp `SQLITE_BUSY` khi engine ghi lịch sử. Nếu engine đã tạo execution con nhưng chưa chạy được, plugin đối chiếu mã của riêng lời gọi để hủy execution đó.

## Cấu hình lưu trong node

```json
{
  "type": "custom-workflow-call",
  "config": {
    "workflowKey": "shipping-fee",
    "inputs": { "data": "{{$context.data.id}}" }
  }
}
```

`workflowKey` là khóa cố định được lưu khi chọn B. Các giá trị trong `inputs` có thể dùng hằng hoặc biến trong phạm vi node ở A. Bộ chọn sử dụng `workflows:list` với `workflowCallTargets=1` và quyền đọc workflow hiện có.
