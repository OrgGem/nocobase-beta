# CI cho NocoBase 2

Bộ phiên bản phối hợp gồm `plugin-test-manager@0.8.1`, `plugin-workflow-portainer@0.7.6` và `plugin-workflow-ci@0.3.1`. Cài Test Manager và Portainer trước Workflow CI. Nâng cấp đồng bộ các worker. Để các lượt cũ kết thúc hoặc hủy chúng trước khi chuyển phiên bản. Lượt cũ thiếu bằng chứng phát hành cần chạy lại.

## Bật theo từng pipeline

1. Giữ `deployGateMode=none` trong giai đoạn kiểm tra kết nối. Chạy nâng cấp NocoBase, kiểm tra bảng `testQaStackLeases`, khóa duy nhất trên `ciGateRuns.deliveryKey` và hai trường `promotionStartedAt`, `cleanupPending` lần lượt trên gate và test run. Dùng cùng cấu hình ứng dụng cho các worker xử lý một run.
2. Với mỗi tenant, kiểm tra kết nối PostgreSQL và dùng `testManager:auditTenantStore` trước khi chuyển dữ liệu. Nếu có xung đột, đối chiếu checkpoint theo collection và ID với bản sao lưu. Chỉ chuyển khi dữ liệu đích đã khớp. Đừng tự sửa cờ `externalStoreVerified`. Kiểm tra đọc lại lịch sử, dataset, revision và kết quả của một lần chạy từ đúng tenant.
3. Chọn ít nhất một case bắt buộc. Xác định lớp bằng chứng cần có cho từng case. Cấu hình URL đích trỏ tới ứng dụng QA, healthcheck của Docker và cơ chế dùng schema của ứng dụng. Đảm bảo ứng dụng và runner thấy đúng schema `tm_ci_*`. Mỗi lần chạy lấy lease trên một stack QA riêng, áp dụng image và schema trước khi khởi động runner. Dừng nếu chưa kiểm chứng ứng dụng thực sự đọc và ghi đúng schema.
4. Liên kết pipeline Portainer chỉ build với `deployEnabled=false`, cùng kho và nhánh. Khai báo `protectedBranches`, `qaInstanceId`, `qaEndpointId`, `qaStackId`, `qaAppServices` và stack đích khác QA. Mỗi tên service phải khớp duy nhất với một image trong `buildResult.serviceArtifacts` và hai file Compose. Chỉ cấu hình bộ lọc tên repository sẽ không cung cấp tên service. Kiểm tra bản build đã có digest registry hoặc image config ID và Docker Engine ID. Với image cục bộ, cả ba bước build, QA và triển khai phải chạy trên chính Docker Engine đó.
5. Chọn `portainer_ephemeral` hoặc tích hợp báo cáo bên ngoài. Đặt `APP_PUBLIC_URL` để runner truy cập được máy chủ. Chạy thử PR/MR, một sự kiện lặp và một callback muộn. Kiểm tra commit status, sticky comment, log, diff và tài nguyên còn chờ dọn. PR/MR, push thông thường, Run CI thủ công, hot reload và cluster runner chỉ dùng để kiểm thử.
6. Dùng stack thử nghiệm làm đích đầu tiên. Bật `gate_deploy` để chỉ triển khai khi sạch hoặc `manual_on_diff_mismatch` kèm `gateApproverIds` để QA có thể duyệt lệch baseline thuần túy. Tạo build mới từ commit đã merge trên nhánh được bảo vệ. Kiểm tra lại SHA, image, số replica, sức khỏe từng service và kết quả trước khi chuyển sang stack thật. Thay đổi cấu hình phát hành cần một lượt mới.

## Kiểm tra trước khi phê duyệt

- Chọn **Chờ tôi duyệt** để xem các gate được giao, kể cả các lượt nằm ngoài trang gần nhất. Mở yêu cầu để xem commit, build, image, môi trường, tất cả chênh lệch và dữ liệu chuẩn. Đối chiếu đích trước khi xác nhận. Nếu bằng chứng hoặc phiên bản thay đổi, tạo lượt mới.
- Với QA dùng image, push và MR chỉ được công bố thành công khi xác minh được build đúng pipeline, kho, nhánh và SHA cùng các container thực tế. Thiếu bằng chứng vẫn giữ kết quả kiểm thử nhưng GitHub nhận `error` và GitLab nhận `failed`. Lượt chỉ nhận báo cáo ngoài, không dùng stack hoặc image, tiếp tục theo kết quả test.
- Portainer từ chối bật lại deploy trực tiếp khi đã có gate hoạt động. Một build chỉ tạo lượt CI. Triển khai tại chỗ bằng một stack ở chế độ `settlement` vẫn có thể kích hoạt smoke nếu không có gate liên kết. Runner cluster yêu cầu adapter hỗ trợ và chỉ dùng cho kiểm thử.

## Hợp đồng báo cáo v2

Với runner thụ động `webhook_ingest`, tài khoản điều phối có quyền quản lý kiểm thử gọi `POST /api/testManager:issueRunnerManifest` khi run đang ở `waiting_callback`. Truyền `runId` và `groupId` lấy từ manifest đã chốt, ví dụ `ingest:orders`. Chỉ chuyển manifest và token giới hạn theo lượt chạy, nhóm và lần thử cho runner. Runner một lần nhận sẵn thông tin này qua biến môi trường.

Gửi báo cáo tới `POST /api/testManager:ingestResults` với header `x-test-callback-token` lấy từ `scopedCallbackToken`. Thay các giá trị minh họa bên dưới bằng thông tin từ manifest và kết quả thực tế.

```json
{
  "runId": 123,
  "groupId": "ingest:orders",
  "attempt": 1,
  "reportId": "orders-123-1-001",
  "sequence": 1,
  "groupFinished": true,
  "cases": [
    {
      "caseCode": "orders.health",
      "status": "passed",
      "actualOutput": { "ready": true },
      "uiAssertions": [
        { "path": "status", "passed": true, "expected": "Ready", "actual": "Ready" }
      ]
    }
  ]
}
```

Mỗi nhóm đánh số liên tiếp từ 1 và chỉ đặt `groupFinished=true` ở gói cuối. Khi mất phản hồi HTTP, gửi lại cùng ID và nội dung. Đổi nội dung của một ID đã nhận, bỏ số, báo sai nhóm hoặc gửi thêm kết quả sau khi đóng sẽ gây xung đột. Chỉ chấm sau khi đủ nhóm. Phải có kết quả của các case bắt buộc và bằng chứng cho các lớp đã khai báo. Dữ liệu DB do máy chủ chụp trước khi dọn schema.

## Xử lý kết quả

| Tình huống | Thao tác |
| --- | --- |
| Build sạch | Kiểm tra `testVerdict`, `approvalState` và `deployOutcome` riêng biệt. Chỉ `deployed` xác nhận triển khai thành công. |
| Chỉ lệch baseline | QA xem diff và duyệt trong CI Gate. Nếu plugin Workflow Manual đã bật, tác vụ gắn với từng người được giao. Phiên bản dataset, SHA, build và diff phải còn khớp. Lịch sử test vẫn ghi `diff_mismatch`. |
| Test hồi phục sau retry | Chọn chạy lại toàn bộ suite trên bản build đó hoặc gọi `POST /api/ciManager:rerunReleaseBuild` với `gateRunId` của lượt bị chặn. Lượt mới cần sạch. |
| Mất phản hồi lúc cập nhật stack | Đối chiếu cấu hình và container thực tế. Không gửi lại lệnh triển khai khi chưa rõ kết quả. |
| Rollout không đạt | Chỉ tự động khôi phục image khi pipeline bật `dbBackwardCompatible`, cấu hình build có dòng `CI_DB_BACKWARD_COMPATIBLE=true` và vẫn còn bản tốt gần nhất đã xác minh. Chỉ khai báo tương thích sau khi đã kiểm tra migration. Không tự rollback DB. |
| `ops_intervention_required` | Giữ cờ dừng. Đối chiếu image, số replica, trạng thái ứng dụng và tính tương thích DB. Sau khi vận hành xác nhận an toàn, quản trị viên mới dùng `clearPromotionHalt`. |
| Lỗi dọn tài nguyên | Theo dõi `testRuns.cleanupPending` và thông tin runner/schema của đúng run. Bộ đối soát sẽ thử lại. |

Nếu cần dừng chuyển đổi, tắt gate trên pipeline đang thử, giữ Portainer ở chế độ chỉ build, để các tác vụ đang thực thi kết thúc và kiểm tra lại stack. Không tự chuyển sang deploy trực tiếp hoặc xóa dữ liệu tenant.
