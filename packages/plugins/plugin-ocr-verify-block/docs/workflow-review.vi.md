# Duyệt kết quả OCR trong workflow của client v2

Ví dụ này dùng workflow bất đồng bộ để duyệt hóa đơn. Bước trích xuất có nhiệm vụ cung cấp ID của PDF trong `attachments` và JSON OCR. Node **OCR verification** giao một việc cho người duyệt và đợi quyết định. Bước sau dùng dữ liệu đã xác nhận để cập nhật hóa đơn.

## Cấu hình

1. Bật Workflow, Manual workflow, File Preview Auth và OCR Verify Block. Trong workflow bất đồng bộ trên client v2, thêm **OCR verification** ngay sau bước cung cấp kết quả OCR.
2. Gán **PDF attachment ID** cho ID tệp, **OCR JSON** cho object kết quả và **Reviewer ID** cho ID một người dùng. Có thể chọn biến của trigger/bước trước hoặc nhập giá trị cố định. **Metadata**, **Task title** và **Mapping profile name** là tùy chọn. Mapping mặc định đọc từng trường ở `pages[].items[]`.
3. Trong **My manual tasks**, người được giao mở việc, chọn từng trường để đối chiếu PDF, rồi sửa giá trị nếu cần. **Save draft** cho phép đóng, mở lại và tiếp tục. **Accept** gửi cả các chỉnh sửa đang hiển thị. **Reject** cho phép nhập lý do.
4. Ở bước cập nhật hóa đơn, chọn kết quả của node duyệt và dùng `verifiedData` làm giá trị trường JSON. Dùng `metadata.invoiceId` để xác định hóa đơn cần cập nhật. Ví dụ, nếu node có key `review_invoice`, biểu thức lấy JSON là `{{$jobsMapByNodeKey.review_invoice.verifiedData}}`.

Ví dụ cấu hình node khi trigger đã có đủ dữ liệu ở `$context.data`:

```json
{
  "type": "ocr-verify",
  "config": {
    "attachmentId": "{{$context.data.attachmentId}}",
    "ocrData": "{{$context.data.ocr}}",
    "assigneeId": "{{$context.data.reviewerId}}",
    "metadata": { "invoiceId": "{{$context.data.id}}" },
    "title": "Duyệt số liệu hóa đơn",
    "mappingProfileName": "default"
  }
}
```

## Trình tự xử lý

```mermaid
sequenceDiagram
    actor U as Người duyệt
    participant E as Bước cung cấp OCR
    participant W as Workflow
    participant N as Node OCR verification
    participant T as Manual / To-do
    participant V as Màn hình duyệt v2
    participant F as PDF đính kèm
    participant B as Bước cập nhật hóa đơn
    E->>W: ID tệp, JSON OCR, metadata
    W->>N: Ánh xạ đầu vào và người duyệt
    alt Đầu vào hợp lệ
        N->>T: Tạo một việc cho người duyệt
        N-->>W: Job pending, lưu bản OCR và mapping theo job
        U->>T: Mở việc được giao
        T->>V: Mở màn hình theo task ID
        V->>N: Đọc trường OCR và bản nháp
        V->>F: Tải PDF để đối chiếu
        U->>V: Chọn trường, kiểm tra vùng trên PDF và sửa
        opt Lưu nháp
            V->>T: Lưu các chỉnh sửa
            T-->>V: Giữ việc ở trạng thái chờ
        end
        alt Xác nhận
            V->>T: Gửi giá trị hiện tại
            T->>N: Hoàn tất việc và tiếp tục job
            N-->>W: accepted, verifiedData và thông tin người duyệt
            W->>B: Truyền kết quả để cập nhật hóa đơn
        else Từ chối
            V->>T: Gửi chỉnh sửa và lý do nếu có
            T->>W: Kết thúc execution với trạng thái rejected
        else Workflow bị dừng hoặc hết hạn trong khi chờ
            W->>T: Đóng việc đang chờ
            T-->>U: Chỉ xem khi mở lại
        end
    else Thiếu PDF, người duyệt, dữ liệu hoặc mapping hợp lệ
        N-->>W: Báo lỗi trước khi giao việc
    end
```

Khi duyệt, kết quả gồm `decision` (`accepted`), `verifiedData`, `attachmentId`, `metadata`, `taskId`, `reviewerId` và `reviewedAt`. Các trường ngoài phần chỉnh sửa giữ nguyên giá trị và kiểu JSON ban đầu. Giá trị nhập bằng ô văn bản được lưu dưới dạng chuỗi. Khi từ chối, lịch sử việc lưu quyết định, lý do và các chỉnh sửa. Bước sau node duyệt chỉ chạy khi xác nhận.

## Màn hình mẫu

![Mẫu đối chiếu PDF và dữ liệu OCR khi duyệt](review-screen-sample.png)

Đây là bản phác thảo giao diện. Trong ứng dụng, block **OCR Verify** trên trang bản ghi và cửa sổ duyệt của To-do dùng chung trình đối chiếu. Để nhúng màn hình duyệt vào trang hoặc popup của một bản ghi `workflowManualTasks`, thêm block **OCR Verify** và chọn **Current workflow task** trong **Source mode**. Block lấy ID từ bản ghi hiện tại và gửi quyết định qua cùng To-do. Các nút trong To-do tác động tới job workflow. Block đặt trên trang bản ghi lưu vào các trường JSON và trạng thái đã cấu hình.
