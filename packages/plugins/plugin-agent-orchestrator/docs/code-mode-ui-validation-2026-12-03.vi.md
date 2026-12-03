# Kiểm thử tiếp Code Mode trên app1/app2 — 03/12/2026

Các điểm tồn tại của lượt này đã được xử lý và kiểm thử tiếp ở [bản 1.5.1](code-mode-v151-validation-2026-12-03.vi.md). Báo cáo dưới đây giữ nguyên bằng chứng của bản 1.5.0.

## Cài đặt và healthcheck

Hai node xác nhận `plugin-agent-orchestrator 1.5.0`, `plugin-ai-sandbox 0.5.0`; runner/runtime dùng bản 0.5.0 đã triển khai ở lượt trước. Không cài lại cùng artifact, không sửa core hoặc source plugin trong lượt kiểm thử này.

Đầu lượt, app2 unhealthy sau khi stack khởi động lại, log báo index `ai_api_usage_groups_is_default` đã tồn tại. Restart riêng app2 khi app1 healthy đã khôi phục readiness. Đây là phục hồi vận hành; chưa chứng minh đã loại bỏ nguyên nhân tranh chấp index khi nhiều node khởi động đồng thời.

Health cuối lúc **22:16:59, UTC+7**: readiness/liveness/app:getInfo đều HTTP 200 trên app1 và app2, Docker healthy, runner và engine healthy. Hai app không restart thêm trong thời gian test UI.

## Kiểm thử UI và API

Dùng portal `https://portal.gems.id.vn`, trình duyệt độc lập đã đăng nhập, model thật `codex-minipod` với service sẵn có. Chỉ truy vấn hai collection giả `cm_ui_*`; không đổi credential provider. UI chạy bằng quyền quản trị, nên không dùng kết quả UI này để chứng minh giới hạn dữ liệu của reader.

| Trường hợp | Kết quả quan sát |
| --- | --- |
| Gửi lần đầu | Hiện dialog Code Mode với đường dẫn root → specialist → worker, tool `dataSourceQuery (ASK)` và giới hạn execution. |
| Cancel trước Allow | API trace rỗng, không có execution. |
| Allow một lần | Grant được tạo; các lượt tiếp theo không hỏi lại, kể cả sau reload và mở lại hội thoại. |
| Thực thi thực tế | Một execution thành công, hai query chạy đồng thời, tổng amount đúng là 210 trên sáu dòng giả. |
| Quyền từng tool | Cả hai call ghi `permission=ASK`, `approvalSource=code-mode-grant`, cùng generation và authority digest. |
| Trace | API có wrapper và hai child spans; Execution Tracing trên UI hiện `orchestrator_code` cùng hai `dataSourceQuery` sau khi detail tải xong. |
| Revoke qua UI | Gửi tiếp yêu cầu Allow lại; bấm Cancel không tạo execution mới. |
| Revoke xuyên node | Preview disabled và gửi trực tiếp trả HTTP 409 trên cả app1/app2. Execution count vẫn là 1. |
| ACL đối chứng | Reader chỉ thấy 3 dòng tổng 60, không thấy `secret`; collection cấm trả reader 403, admin 200 trên cả hai node. |

Session `6b55d197-9576-4743-8ce9-97a13241d061`; execution `31b17158-775d-41ad-b089-4f047c4734b2`; generation `7e1d19ba-b00f-40ce-85d8-3c8a0a06130f`.

Execution mất **2.288 ms**. Runner round trip 1.791 ms, tạo container 104,6 ms, run 1.635,2 ms, cleanup 38,9 ms. Hai call bắt đầu cách nhau khoảng 1 ms. Không gọi toàn bộ thời gian run là cold start: nó gồm Node, RPC, tool và code. Thời gian từ gửi yêu cầu thành công đến câu trả lời lưu cuối khoảng 185 giây; phần lớn nằm ngoài sandbox.

## Các điểm chưa đạt

- **UI stream có lỗi mạng** lúc 22:10:08 UTC+7, trước khi sandbox bắt đầu lúc 22:10:13. Backend tiếp tục hoàn thành và lưu câu trả lời lúc 22:10:30. Reload rồi mở lại hội thoại đọc được kết quả. Chưa xác định chính xác tầng gây ngắt stream; không kết luận do sandbox hoặc Cloudflare chỉ từ một lỗi mạng. Console còn có warning đăng ký trùng của runtime. Vì vậy không báo UI E2E sạch lỗi console/network.
- **LLM delegation chưa ổn định:** trong ba lượt được gửi sau Allow, hai lượt specialist chỉ trả lời hứa delegation, không gọi worker. Một lượt thực sự chạy Code Mode. Lượt cuối root báo rõ không có kết quả tính toán. Đã chứng minh UI không hỏi Allow lại, nhưng **chưa đạt hai execution UI thành công liên tiếp cùng grant**. Bằng chứng hai execution dùng lại grant trên backend ở báo cáo deployment trước vẫn là bài test riêng.
- Prompt thành công dùng khóa `rows` chưa chỉ rõ kiểu số, model trả lại sáu dòng được phép thay vì count. Tổng đúng nhưng không tính là đạt mục tiêu output chỉ chứa số tổng hợp. Lượt tiếp theo đã yêu cầu rõ `rowCount: number`, nhưng specialist không gọi worker nên chưa kiểm chứng được kết quả đó trên UI.
- Cancel chặn backend đúng, nhưng còn placeholder “is thinking…” và thông báo `canceled` trên client cho đến khi tải lại dữ liệu. Không sửa core để xử lý biểu hiện này trong lượt cài đặt/kiểm thử.

Đây là kết quả kiểm thử có phát hiện lỗi, **không phải chứng nhận toàn bộ UI pass**, cũng không phải benchmark direct so với Code Mode trên model thật.

## Dọn dẹp và bằng chứng

Đã revoke grant, disable ba employee và hai binding thử nghiệm, xóa API key 65, role/membership/scope và hai collection giả. Key bị thu hồi trả 401 trên cả hai node; file token tạm đã xóa. Giữ lịch sử audit/profile để truy nguyên. Không thay đổi dữ liệu nghiệp vụ.

- [Bằng chứng UI/API/ACL/trace/cleanup/health](code-mode-ui-validation-evidence-2026-12-03.json)
- [Deployment và test LLM/backend trước đó](code-mode-v15-deployment-2026-12-03.vi.md)

Ưu tiên tiếp theo: tái hiện và xử lý ngắt stream khi LLM im lặng lâu; xử lý trạng thái Cancel tại extension point của plugin; kiểm tra điều kiện hoàn thành delegation để câu trả lời hứa thực hiện không được tính là hoàn thành tác vụ đọc. Sau đó chạy lại UI với output schema rõ ràng và hai execution liên tiếp.
