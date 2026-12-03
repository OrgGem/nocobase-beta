# Code Mode với LLM thật sau khi sửa readiness — 03/12/2026

Readiness đã được sửa và triển khai bằng [Cluster Manager 1.5.1](../../plugin-cluster-manager/docs/readiness-fix-2026-12-03.vi.md), không sửa core. Code Mode qua model thật đã chạy thành công trên app1/app2 và kiểm quyền backend hoạt động. Tuy nhiên, **chưa chứng nhận luồng LLM/UI ổn định**: một số lượt sinh code sai, timeout hoặc trả lời sai về kết quả tool. Không dùng HTTP 200 hay execution `success` riêng lẻ để kết luận nghiệp vụ đúng.

## Môi trường và dữ liệu

- NocoBase 2.2.52; Orchestrator 1.4.0; Sandbox plugin, runner và runtime 0.4.0.
- Service OpenAI-compatible đã cấu hình sẵn; model thực `codex-minipod`. Không dùng mock provider trong các lượt của báo cáo này, không đổi credential/service hiện có.
- Ba employee, hai profile/binding và hai collection riêng, tiền tố `cm_real_20261203`/`cm_real_*`. Dữ liệu giả: sáu dòng amount 10…60, tổng 210.
- Reader dùng native API key gắn role giới hạn: chỉ collection cho phép, fields `id, amount`, scope `amount <= 30`. Collection thứ hai không được cấp quyền. Không dựa vào đổi `X-Role` của admin.
- Lượt đầu dùng prompt mặc định của core và timeout delegation 120 giây. Sau timeout, chỉ fixture tăng lên 300 giây. Sandbox vẫn tối đa 30 giây/execution, 20 call, concurrency 4.
- Lượt sau thử chế độ `chatSettings.systemPromptMode: raw` có sẵn, chỉ trên employee kiểm thử, với mô tả native result format. Không đổi prompt agent nghiệp vụ hoặc các chính sách quyền.

## Kết quả đã kiểm chứng

| Ca | Kết quả quan sát |
| --- | --- |
| Chưa Allow | `sendMessages` bị chặn HTTP 409 trước khi gọi LLM |
| Allow ở app2, đọc thật tại app2 | HTTP 200, đáp án `{"total":60,"rows":3,"hasSecret":false}`, khoảng 178 giây cho cả luồng |
| Dùng lại cùng grant ở app1 | Không grant lại; cùng generation `e31cacfa-701c-4724-b6bb-971617127710`; đáp án đúng, khoảng 50,8 giây |
| Tổng hợp ngay trong sandbox tại app1 | LLM tự viết `Promise.all`, parse native records và tính tổng; code trả JSON 60/3/false, không trả raw rows. Execution mất 1.726 ms |
| Kiểm quyền từng call | Hai call đọc thành công có `permission: ASK`, `approvalSource: code-mode-grant`, authority, args/result digest và thời gian riêng |
| Song song | Hai call app1 bắt đầu cách nhau 1 ms; thời gian chạy chồng nhau, không chỉ suy ra từ chuỗi `Promise.all` |
| Đọc collection bị cấm | Trong một execution thật, call đầu thành công, call thứ hai `CODE_MODE_CALL_REJECTED`, không result bytes/digest |
| Đối chứng ACL | Cùng collection bị cấm: admin HTTP 200, reader HTTP 403; arguments của call bị chặn hợp lệ theo schema đang cài |
| UI Allow | Chrome portal hiển thị reader `dataSourceQuery (ASK)`, giới hạn 20/4/30 giây và nút `Allow in this conversation`; click Allow lưu grant và bắt đầu gọi model |

Execution đọc/tổng hợp app1: `5460b5cf-7dbb-4b34-9c11-b020804a17f9`. Execution ACL âm: `c850c296-ebfb-4850-bfe3-cd06de2f28e9`; call bị từ chối: `91c271b4-b192-4707-9386-b38ec064068b`. Các ID liên kết được với execution tracing và hội thoại con trong hệ thống.

Audit chỉ lưu hashes/metrics cho kết quả trung gian; mã sinh và kết quả compact được kiểm tra từ lịch sử tool của fixture. `resultBytes` trong audit execution là tổng bytes kết quả reader đã xử lý, không phải kích thước riêng của summary gửi model.

## Các lượt không đạt và giới hạn

1. Một lượt đầu bị restart ngoài lượt rolling làm ngắt; không tính là test pass. Giữ dấu vết hội thoại bị ngắt, không sửa trạng thái audit thành công giả.
2. Với timeout 120 giây, code đã chạy nhưng tầng delegation hết hạn trước đáp án cuối. Một ca âm khác vượt timeout HTTP 5 phút; đã abort và revoke grant của lượt đó.
3. Model có lúc chỉ `console.log`, dùng sai `status: ok`, đọc nhầm response object thành mảng, hoặc trả raw pages rồi tính ở bước LLM. Chỉ lượt app1 có assertion riêng mới được tính là tổng hợp hoàn toàn trong sandbox. Câu hỏi sau mô tả `status: success`, `JSON.parse(content).records` và field descriptors; không cung cấp sẵn code hay đáp án số.
4. UI đầu tiên gọi hai reader thật thành công nhưng code xử lý kết quả sai; UI hiển thị `Code Mode execution failed; no result was returned.` Backend không vì thế bỏ qua ACL hoặc che dấu execution lỗi.
5. Ca ACL âm đã chặn dữ liệu đúng nhưng model dùng regex tìm chữ `permission` trong lỗi đã redacted nên trả `denied:false`; coordinator còn trả lời rằng không có kết quả. Vì vậy **backend ACL pass, câu trả lời LLM của lượt này fail**. Trace là bằng chứng quyết định, không phải diễn giải của model.
6. Thử model có sẵn `gpt-6.2-sol` bị upstream trả `401 expired_secret_key`, bề mặt NocoBase HTTP 500. Không thay key hoặc cấu hình provider để né lỗi; model này chưa được kiểm thử thành công.
7. Lượt UI thứ hai kết thúc idle với câu hứa delegate nhưng không có execution. Lượt retry API cuối với `codex-minipod` trả upstream 503 `Mini-pod executor is initializing` sau khoảng 156,5 giây, NocoBase trả HTTP 500. Trace được trả về vẫn chứa execution cũ; báo cáo tách `newExecutionIds` để không đếm nhầm execution cũ thành một lần retry pass. Những lỗi upstream này độc lập với readiness app1/app2 đã xanh.

Các mẫu latency trên gồm ba tầng agent và provider thật, không đủ làm benchmark hay chứng minh tiết kiệm token. So sánh trực tiếp/Code Mode có kiểm soát vẫn nằm trong [benchmark 90 lượt](code-mode-benchmark-2026-12-03.json) và [báo cáo triển khai](code-mode-implementation-report-2026-12-03.vi.md). Không trộn số liệu mock, benchmark local và LLM thật.

Để nâng mức tin cậy của LLM, kết quả thử này chỉ ra nhu cầu mô tả rõ return contract của reader và mã lỗi an toàn cho guest, đồng thời kiểm tra kết quả nghiệp vụ cuối cùng. Đây là phát hiện từ thử thực tế, chưa phải thay đổi đã triển khai trong lượt sửa readiness.

## Bằng chứng và kết thúc phiên

Xem [JSON bằng chứng](code-mode-real-llm-evidence-2026-12-03.json) để đối chiếu healthcheck cuối phiên, execution/call trace, code sinh thật của ca pass, các lượt không đạt và kết quả dọn fixture. Không chứa API key hoặc credential provider.

Kiểm tra cuối UTC `2026-12-02T20:17:11.419Z` (03:17 ngày 03/12/2026, UTC+07): cả app1/app2 vẫn `healthy`; readiness, liveness và `app:getInfo` đều HTTP 200. Runner 0.4.0 và engine cũng healthy. Hai app không restart thêm từ các mốc 19:50:23 và 19:51:16 UTC trong phần kiểm thử ổn định cuối phiên.

Đã revoke toàn bộ grant fixture, disable ba employee và hai binding, xóa API key tạm, role/membership/scope và hai collection dữ liệu giả. Key đã bị từ chối HTTP 401 ở cả app1/app2; query xác nhận không còn employee/binding fixture đang enabled, role hay key tạm. Xóa file token cục bộ. Giữ profile, employee/binding đã disable và audit để đối chiếu lịch sử; service/model credential hiện có không bị thay đổi.
