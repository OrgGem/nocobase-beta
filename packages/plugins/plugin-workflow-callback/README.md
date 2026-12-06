# Chờ callback trong NocoBase Workflow

Plugin bổ sung hai node vào nhóm **Control** của workflow bất đồng bộ trên NocoBase 2.2.52 (client v1 và v2). Trong trình quản lý plugin, cài gói `plugin-workflow-callback-1.0.0.tgz`, bật **Workflow** và **Workflow: Callback**, rồi chạy upgrade theo quy trình của môi trường để đồng bộ collection.

## Cấu hình một workflow

1. Tạo tài khoản riêng cho hệ thống tích hợp. Quản trị viên tạo role mới bằng `POST /api/roles:create` với body `{"name":"callback_sender","title":"Callback sender","snippets":["pm.plugin-workflow-callback.receive"]}`. Snippet cấp action `workflowCallbacks:receive`. Gán role cho tài khoản tích hợp, sau đó tạo API key của NocoBase cho tài khoản này và chọn đúng role đó.
2. Thêm **Đăng ký callback**. Điền ID tài khoản tích hợp và thời hạn nhận kết quả tính từ lúc đăng ký. Giá trị mặc định là 900 giây, cho phép từ 1 giây đến 30 ngày. Để đối chiếu đơn hàng, điền tên trường `orderId` cùng giá trị dự kiến từ workflow.
3. Thêm **HTTP Request** để gọi hệ thống ngoài. Gửi cho đối tác `waitId` hoặc URL gồm địa chỉ công khai của ứng dụng cộng với `callbackPath` do node đăng ký trả về. Nếu có proxy hoặc sub-app, dùng đúng địa chỉ công khai của sub-app. Lần gửi lại cùng một công việc dùng cùng mã. Hai lần đăng ký độc lập sinh hai mã khác nhau.
4. Thêm **Chờ callback**. Trong **Wait ID từ node đăng ký**, chọn biến `waitId` của node đăng ký ở bước 2. Có thể đặt hai node liền nhau nếu một kênh khác đã chuyển mã cho đối tác. Mỗi mã chỉ gắn được với một job, trong cùng execution ngoài transaction scope.
5. Node sau đọc `outcome`, `body` và `waitId` từ kết quả của **Chờ callback**. Ví dụ, với node key `callback_step`, dùng `{{$jobsMapByNodeKey.callback_step.body.status}}` để đọc trường `status`. Body đến sớm được lưu ngay và vẫn có mặt khi execution đến node chờ.

Mặc định hết hạn làm job thất bại. Bật **Tiếp tục khi hết hạn** để nhận `{"outcome":"timeout","body":null,"waitId":"…"}` và rẽ nhánh bằng Condition. Timeout chung của execution và thao tác hủy workflow vẫn có hiệu lực.

## Gọi callback

```http
POST /api/workflowCallbacks:receive/<waitId>
Authorization: Bearer <NocoBase API key>
Content-Type: application/json

{"eventId":"evt-438","orderId":"DH-1001","status":"approved"}
```

Có thể thay header Authorization bằng `X-API-Key: <NocoBase API key>`. Cả hai dùng cơ chế xác thực và thu hồi token của NocoBase. Mỗi request dùng một kiểu header. Body có thể là object hoặc mảng JSON, tối đa 64 KiB sau khi serialize. Khi cấu hình trường đối chiếu, gửi object có trường đó ở cấp đầu tiên.

| HTTP | Ý nghĩa |
| --- | --- |
| 202 | Đã ghi bền kết quả. Workflow tiếp tục qua hàng đợi. |
| 200 | Cùng callback đã được nhận với nội dung JSON tương đương, kể cả khi thứ tự key khác nhau. |
| 400 / 413 / 415 | Body hoặc header chưa hợp lệ, body quá lớn hoặc sai Content-Type. |
| 401 / 403 | Thiếu hoặc sai thông tin xác thực, hoặc role thiếu quyền. |
| 404 | Mã không tồn tại, đã được dọn hoặc thuộc tài khoản tích hợp khác. |
| 409 | Sai giá trị đối chiếu, hoặc một kết quả khác đã được nhận cho cùng mã. |
| 410 | Chưa có kết quả hợp lệ trước hạn, hoặc job/execution đã dừng. |

## Khôi phục

DB lưu cả payload và thời điểm cần đánh thức workflow trong cùng transaction, đồng thời đánh thức ngay khi nhận callback. Worker trên các node phục vụ workflow quét các bản ghi đến hạn mỗi 5 giây, tối đa 100 bản ghi mỗi lượt. Khi gửi vào queue lỗi hoặc worker dừng, bản ghi đủ điều kiện gửi lại sau 30 giây. Node kiểm tra job thật dưới khóa execution của workflow engine trước khi chạy tiếp. Ở bước sau có tác dụng bên ngoài, dùng `waitId` làm khóa idempotency nếu dịch vụ đích hỗ trợ, để xử lý cả trường hợp chính bước đó bị ngắt giữa lúc gọi dịch vụ và ghi kết quả.

Bản ghi callback được giữ thêm bảy ngày kể từ khi worker xác nhận job hoặc execution đã kết thúc, sau đó được dọn tự động. Lịch sử job của workflow dùng chính sách lưu trữ của NocoBase.
