# Review UX desktop — Document Understanding

Ngày: 2026-12-09. Phạm vi: source hiện tại trên `main`, manifest 2.1.4, bao gồm các thay đổi chưa commit đang có trong workspace. Đây là review tĩnh và đề xuất thiết kế; chưa xác minh giao diện đang chạy, chưa triển khai thay đổi sản phẩm.

Phân tích mở rộng bằng Software Architect: [Đặc tả chức năng desktop](desktop-functional-spec.vi.md) và [Architecture blueprint](desktop-architecture.vi.md). Khảo sát bổ sung xác nhận plugin `plugin-workflow-document-understanding` đã có HITL task và đăng ký với Workflow Task Center; thiết kế mới cần tái sử dụng và thống nhất trải nghiệm này.

## 1. Quyết định thiết kế chính

Chuyển trải nghiệm từ sáu tab theo thành phần kỹ thuật sang ba khu vực theo công việc: **Requests**, **Flows**, **Cài đặt**. Người mới được dẫn qua thiết lập ban đầu; người vận hành vào thẳng danh sách request. Tạo flow dùng wizard toàn trang. Xem kết quả dùng workspace đối chiếu tài liệu và output, có thể mở bằng URL riêng.

Phân biệt rõ ba việc:

- **Thiết lập hệ thống:** kết nối engine, kiểm tra queue, thiết lập quyền. Làm một lần và sửa khi cần.
- **Tạo flow:** định nghĩa một quy trình tái sử dụng, chạy thử rồi kích hoạt.
- **Tạo request:** chọn flow có sẵn, cung cấp tài liệu, kiểm tra và gửi. Không buộc người vận hành cấu hình engine hay mapping.

“Flow” là tên sản phẩm cho cấu hình xử lý. Backend tiếp tục dùng pipeline/operation/job và NocoBase Workflow theo hợp đồng hiện tại; không tạo thêm engine thực thi hay bảng trạng thái tiến trình riêng chỉ để phục vụ UI.

## 2. Phát hiện từ mã nguồn

| Ưu tiên | Hiện trạng và bằng chứng | Ảnh hưởng | Hướng xử lý |
| --- | --- | --- | --- |
| P1 | `PluginSettings.tsx:103` mở mặc định Service Config, đặt sáu tab cấu hình và vận hành ngang hàng. | Người dùng phải tự suy ra thứ tự thiết lập; người vận hành quay lại vẫn vào cấu hình. | Landing theo mức sẵn sàng và quyền; điều hướng Requests / Flows / Cài đặt. |
| P1 | `OperationsTab.tsx:514` dùng drawer 680 px chỉ trình bày output và metadata; `JobsTab.tsx:410` dùng drawer 720 px, xếp timeline, input, step results, final result theo chiều dọc. | Khó đối chiếu input/output, phải cuộn nhiều; hai nơi xem cùng quá trình nhưng thông tin khác nhau. | Một Request Inspector dùng chung, trang chi tiết toàn chiều rộng với input/output cạnh nhau. |
| P1 | `actions.ts:122` cố định `limit: 50`, trả `res.items`; bảng Operations phân trang cục bộ. `DocumentUnderstandingService.ts:590` listJobs không truyền giới hạn/phân trang hoặc projection field. | Operations không tra cứu được phần lịch sử ngoài 50 kết quả của truy vấn; Jobs có nguy cơ tải payload lớn khi lịch sử tăng. | Phân trang, lọc, sắp xếp phía server; list chỉ trả summary, detail tải khi mở. |
| P1 | `OperationsTab.tsx:119` và `JobsTab.tsx:141` refresh danh sách; active detail được lấy riêng lúc mở. | Drawer đang mở có thể giữ trạng thái/kết quả cũ dù bảng đã cập nhật, đặc biệt khi chờ duyệt. | Refresh request đang xem; giữ scroll, focus và nội dung review chưa gửi. |
| P1 | `PipelinesTab.tsx:905` tạo/sửa bằng modal 800 px; mapping và condition nhập JSON; workflow key nằm trong quá trình chỉnh sửa. | Thiếu hướng dẫn theo thứ tự; người dùng phải hiểu cú pháp trước khi tạo được flow. | Wizard toàn trang, chọn action theo nghiệp vụ, mapping bằng field picker, JSON ở chế độ nâng cao. |
| P1 | `OperationsTab.tsx:157` và `JobsTab.tsx:324` đặt `approved: true`; form duyệt chung gồm switch và note. | Quyết định duyệt được chọn sẵn; chưa phản ánh đầy đủ trường dữ liệu mà từng wait yêu cầu. | Hiển thị ngữ cảnh và biểu mẫu theo wait; chọn rõ “Phê duyệt” hoặc “Từ chối”, không chọn sẵn. |
| P2 | `OperationsTab.tsx:421` có business/action/variant mặc định; danh sách option phụ thuộc lựa chọn nhưng không thấy logic reset giá trị con khi đổi business/action. | Có khả năng giữ lựa chọn cũ không còn tương thích. | Reset và validate các trường phụ thuộc; lọc catalog theo quyền, lỗi tại đúng trường. |
| P2 | `PipelinesTab.tsx:728` và `EndpointsTab.tsx:245` nuốt mọi lỗi trong catch với giả định lỗi Form đã hiển thị. | Lỗi mạng/server khi lưu có thể không có thông báo hữu ích. | Phân biệt lỗi validation và lỗi API, giữ dữ liệu nhập, cho thử lưu lại. |
| P2 | `ApiKeysTab.tsx` chủ yếu là role policy, hướng dẫn native API keys và import legacy profile. | Tên tab tạo kỳ vọng sai; tác vụ chuyển đổi cũ chiếm vị trí quá nổi bật. | Chuyển vào Cài đặt → Quyền & tích hợp; legacy import nằm trong Bảo trì. |

Đây là đánh giá UX và hành vi đọc được từ source, không phải kết quả đo usability hoặc tải thực tế. Các mức P1/P2 là mức ưu tiên sản phẩm trong bản review này.

## 3. Điều hướng và quyền

| Khu vực | Nội dung | CTA chính |
| --- | --- | --- |
| Requests | Danh sách, cần xử lý, chi tiết input/output, lịch sử các bước | Tạo request |
| Flows | Mẫu dựng sẵn, flow đã cấu hình, trạng thái, chạy thử, chỉnh sửa | Tạo flow |
| Cài đặt | Engine, kết nối/action tùy chỉnh, quyền, API, tình trạng hệ thống | Lưu thay đổi theo từng nhóm |

Không cần một dashboard thống kê riêng ở bản đầu. Đặt các số liệu cần thiết trên Requests và cho nhấp vào để lọc. Các số đếm phải được tính từ toàn bộ dữ liệu trong phạm vi quyền/bộ lọc, không lấy từ trang đang hiển thị.

Header hiển thị role thực thi và tenant hiện tại. Tenant là thông tin suy ra từ policy, không phải trường tự do để đổi phạm vi. Người chỉ có runtime permission cần có lối vào workspace vận hành riêng: các entry hiện tại ở `client-v2/plugin.tsx:34` và `client/index.tsx:35` đều đăng ký dưới plugin settings. Chỉ giấu các tab quản trị là chưa đủ để đáp ứng quyền này.

Giữ một role thực thi tại một thời điểm; khi đổi role, xóa cache dữ liệu thuộc role cũ và kiểm tra lại quyền truy cập request đang mở. Admin cấu hình và người thực thi là hai khả năng khác nhau.

## 4. Thiết lập lần đầu

Nếu hệ thống chưa sẵn sàng, admin thấy checklist gồm bốn bước. Người vận hành thấy phần thiếu và thông tin cần quản trị viên xử lý, không thấy nút cấp quyền rộng cho chính mình.

1. **Chọn cách xử lý:** engine tích hợp hoặc dịch vụ ngoài. Chỉ hiện cấu hình phù hợp; chọn LLM/OCR theo nhu cầu thực sự.
2. **Kiểm tra khả năng chạy:** kiểm tra kết nối, model, parser/OCR và workflow queue; mỗi lỗi có hành động xử lý tại chỗ. Đồng bộ catalog/chuẩn bị workflow là thao tác có trạng thái rõ ràng, không phải nút kỹ thuật người dùng phải tự đoán thứ tự.
3. **Chọn quyền sử dụng:** chọn role có sẵn và tenant, business/action/pipeline cần cấp. Hiển thị chính xác quyền trước khi admin lưu. Không dùng quick-enable wildcard làm đường mặc định.
4. **Tạo flow đầu tiên:** chọn mẫu và đi thẳng vào wizard bên dưới. Hoàn tất khi có flow chạy thử thành công và được kích hoạt.

Nếu engine tích hợp đã hoạt động, không yêu cầu tạo HTTP endpoint. Nếu chỉ chạy trong UI, không yêu cầu tạo API key. Native NocoBase API key chỉ xuất hiện khi chọn kênh tích hợp API.

## 5. Wizard tạo flow mới

Wizard toàn trang có thanh bước phía trên, nội dung giữa và footer cố định: **Quay lại · Lưu nháp · Tiếp tục**. Bước hiện tại phải hoàn tất validation trước khi tiến; được quay về sửa mà không mất dữ liệu. Có chỉ báo lưu thật sự, không hiển thị “Đã lưu” khi chỉ nằm trong React state.

| Bước | Người dùng làm gì | Điều kiện hoàn tất |
| --- | --- | --- |
| 1. Mục tiêu | Đặt tên, chọn mẫu: trích xuất hóa đơn, đọc tài liệu, so sánh tài liệu, rà soát; hoặc tự tạo | Tên và loại xử lý hợp lệ |
| 2. Đầu vào | Khai báo tài liệu và các trường cần nhập; thêm tài liệu mẫu, chọn trang, nhận diện tài liệu A/B khi so sánh | Kiểu file, số file, dung lượng, trường bắt buộc hợp lệ theo backend |
| 3. Các bước xử lý | Chọn action, sắp thứ tự, cấu hình từng bước, nối output bước trước vào input bước sau | Action khả dụng, mapping hợp lệ, không tham chiếu bước tương lai |
| 4. Kết quả & kiểm duyệt | Chọn trường đầu ra, tên hiển thị, định dạng; cấu hình bước duyệt nếu nghiệp vụ hỗ trợ | Đầu ra rõ ràng; các trường quyết định và người có quyền xử lý được xác định |
| 5. Chạy thử | Chạy bằng role đã chọn; xem tài liệu, từng bước và kết quả bằng cùng inspector dùng ở Requests | Hiển thị lỗi/thiếu quyền tại đúng bước; kết quả thử gắn với cấu hình đã chạy |
| 6. Kích hoạt | Xem tóm tắt, kiểm tra readiness, chọn kênh UI/API/Workflow/AI Tool nếu backend hỗ trợ | Kích hoạt thành công; cung cấp “Tạo request đầu tiên” và liên kết tích hợp phù hợp |

Luồng xử lý minh họa: **Nhận tài liệu → Đọc nội dung → Trích xuất → Kiểm tra → Người dùng duyệt (nếu cần) → Trả kết quả**. Đây là mẫu trình bày; chỉ hiển thị bước thực sự tồn tại. Một action đơn lẻ không bị ép thêm OCR/LLM ngoài nhu cầu, và không giả vờ có telemetry nội bộ mà engine chưa cung cấp.

Editor bước dùng ba vùng trên màn hình rộng: danh sách bước khoảng 240 px; form cấu hình ở giữa; schema/kết quả mẫu khoảng 320–400 px ở phải. Mapping có hàng “Trường đích / Nguồn dữ liệu / Giá trị mẫu”. Picker chọn Đầu vào request hoặc Kết quả bước trước, sau đó sinh biểu thức backend. JSON dành cho trường hợp nâng cao; dữ liệu JSON không biểu diễn được bằng form phải được giữ nguyên và thông báo rõ.

`condition`, retry, timeout, output alias và workflow key nằm trong mục Nâng cao. Alias có thể sinh tự động ổn định. Nếu đổi thứ tự khiến mapping không hợp lệ, báo đúng bước và chặn chạy thử cho đến khi sửa.

**Ranh giới cần bổ sung:** hiện `PipelineDef` có `enabled` nhưng chưa có vòng đời nháp/phiên bản/kích hoạt đầy đủ. Không được chỉ đổi tên `enabled=false` thành “Nháp” rồi cho chạy thử qua đường thực thi production. Cần thiết kế contract lưu nháp, chạy thử được cấp quyền, và snapshot cấu hình trước khi hứa hỗ trợ quy trình này. Khi sửa flow đang hoạt động, request đang chạy phải giữ cấu hình đã nhận; bản chỉnh sửa chỉ tác động request mới sau kích hoạt. Nếu chưa làm revision, bản đầu phải công bố giới hạn và dùng cơ chế bản sao có kiểm soát.

Chạy thử là thực thi thật, có thể dùng token và gọi endpoint ngoài; hiển thị điều này ngay cạnh nút chạy và kiểm soát tác động của từng action. Nhãn “Chạy thử” không được ngụ ý tự động rollback các tác động bên ngoài.

## 6. Requests — màn hình vận hành chính

Saved views ban đầu: **Tất cả · Cần xử lý · Đang chạy · Có lỗi**. Có thêm bộ lọc loại chạy Thực tế/Chạy thử để tách lịch sử nhưng không làm mất audit.

Bộ lọc: tìm theo request ID, correlation ID hoặc tên tài liệu; flow/action; trạng thái; nguồn UI/API/Workflow/AI; khoảng thời gian. Lưu bộ lọc, sort và trang vào URL để quay lại đúng vị trí và chia sẻ.

Cột mặc định: **Request / Tài liệu**, **Flow hoặc tác vụ**, **Trạng thái & bước hiện tại**, **Nguồn**, **Thời gian tạo**, **Thời lượng**, **Thao tác**. Role, token, cost và technical ID là cột tùy chọn hoặc metadata chi tiết. Chi phí thiếu dữ liệu phải hiện “Chưa có dữ liệu”, không thay bằng 0.

Một request có thể có operation, history job và workflow execution tương ứng. Không nối thẳng hai mảng Operations + Jobs thành hai dòng trùng nhau. Dùng quan hệ `operationId`, execution và parent/child đã xác minh để tạo một dòng cấp request; tác vụ con nằm trong chi tiết. `RunHistoryLedger.recordOperationStart` đã liên kết operation/history và có nhánh parent job — đây là cơ sở để thống nhất view, không phải lý do xóa các bảng hiện hữu. Dữ liệu cũ thiếu liên kết phải có fallback có nguồn rõ ràng.

| Trạng thái nghiệp vụ | Cách hiển thị/hành động |
| --- | --- |
| Tiếp nhận / Trong hàng đợi | Thông báo đã nhận, thời gian chờ; Hủy nếu được phép |
| Đang xử lý / Đang thử lại | Tên bước và thời gian; không dựng phần trăm giả |
| Cần bổ sung / Chờ duyệt | CTA nổi bật “Bổ sung thông tin” hoặc “Xem và quyết định” theo loại wait |
| Đang yêu cầu hủy | Giữ trạng thái trung gian cho đến khi backend xác nhận |
| Hoàn tất | Xem kết quả, tải dữ liệu được phép |
| Thất bại / Hết thời gian | Lý do, bước lỗi, kết quả từng phần nếu có, Tạo request từ dữ liệu này |
| Đã hủy | Lịch sử và kết quả từng phần, nếu có |

Giữ mã trạng thái kỹ thuật trong phần chẩn đoán; chuẩn hóa nhãn giao diện nhưng không làm mất khác biệt như `RETRY_PENDING` và `CANCEL_REQUESTED`. Thao tác được quyết định bởi trạng thái hiện tại cộng với quyền, và backend luôn kiểm tra lại.

“Tạo request từ dữ liệu này” tạo bản mới để kiểm tra trước khi gửi, giữ liên kết với request gốc; không đổi request cũ thành đang chạy. Resume chỉ dành cho request đang chờ và phải dùng wait/state version mới nhất.

## 7. Request Inspector: đối chiếu input/output

Nhấp một dòng mở preview nhanh; hành động “Mở chi tiết” chuyển sang trang toàn chiều rộng có URL riêng. Cùng một component nội dung được tái sử dụng cho preview, trang chi tiết và kết quả chạy thử.

```text
← Requests / REQ-1042       Trích xuất hóa đơn · Hoàn tất      [Tải kết quả] [⋯]
Tệp: invoice.pdf           12 trang · 18 giây                  [Request trước/sau]
──────────────────────────────────────────────────────────────────────────────
 Tổng quan & kết quả | Các bước | Lịch sử | Kỹ thuật
───────────────────────────────────┬──────────────────────────────────────────
 ĐẦU VÀO                           │ ĐẦU RA
 [invoice.pdf ▼]  [Trang 3 / 12]    │ [Dữ liệu dễ đọc] [JSON]
                                   │ Số hóa đơn       INV-2026-042
 PDF / ảnh / văn bản               │ Ngày             09/12/2026
 Zoom · Tìm kiếm · Tải tệp          │ Tổng tiền        12.500.000 VND
                                   │ Bảng dòng hàng …
 [Tham số đã gửi]                  │ [Sao chép] [Tải JSON]
───────────────────────────────────┴──────────────────────────────────────────
```

Hai pane có thể thay đổi độ rộng. Mặc định 45/55; mỗi pane cuộn độc lập với toolbar cố định. Không đặt timeline dài trước kết quả. Tab “Các bước” có danh sách bước ở trái, input/output thực tế của bước được chọn ở phải.

Các dạng output: bảng trường và dòng hàng cho trích xuất; văn bản có cấu trúc cho tóm tắt; danh sách phát hiện cho kiểm tra; bảng khác biệt cho so sánh; danh sách file cho tài liệu sinh ra. Mọi loại đều có JSON fallback với tìm kiếm, thu gọn, sao chép, tải xuống. Không cố dùng một bảng phẳng cho mọi response.

Nếu response có evidence/page reference hợp lệ, nhấp trường kết quả mở đúng tài liệu/trang. Chỉ highlight vùng khi có tọa độ thật. Confidence và nguồn trích dẫn không được suy đoán từ giá trị trả về.

Đầu vào cần phân biệt tài liệu gốc, tham số người dùng gửi và giá trị hiệu lực sau defaults/lockedFields nếu backend ghi nhận được. Snapshot lịch sử phải độc lập với cấu hình hiện tại. Dữ liệu cũ không có snapshot phải hiển thị “Không được ghi nhận”, không dựng lại và gắn nhãn là input thực tế.

Tài liệu không preview được: hiện metadata và nút tải theo quyền. Artifact hết hạn/xóa: báo rõ, vẫn giữ kết quả và metadata được phép. Preview/download cần dùng endpoint được xác thực, không dựa vào public URL hay đường dẫn storage. Không đưa token, credential hoặc checkpoint riêng tư vào UI để giải quyết nhu cầu “xem raw input”.

WAITING_INPUT: hiển thị dữ liệu cần xác nhận và nguồn cạnh nhau; form theo schema của wait nếu có. Quyết định duyệt không được chọn trước. Nếu state version đã thay đổi, tải trạng thái mới, giải thích đã được xử lý ở nơi khác, giữ note để người dùng có thể sao chép. Khi bổ sung workflow human step mới, dùng Manual node/task type của NocoBase Workflow, không tạo hộp thư phê duyệt và engine trạng thái song song.

## 8. Chi tiết desktop và trạng thái tương tác

- Thiết kế mục tiêu 1440–1920 px; vẫn sử dụng được ở 1280×720 và khi zoom. Menu cục bộ thu gọn được, tránh chồng hai sidebar rộng với shell NocoBase.
- Request detail ưu tiên diện tích đọc tài liệu. Ở vùng hẹp hơn, chuyển input/output thành tab rõ ràng; không giữ hai pane quá nhỏ và chữ bé.
- Font nội dung khoảng 14 px; JSON 13–14 px. Dùng spacing/token Ant Design v5 của host, hỗ trợ theme, thay các màu nền trắng/xám cố định khi thực hiện.
- Thanh hành động cố định; mỗi ngữ cảnh một CTA chính. Drawer cho xem nhanh, modal cho xác nhận ngắn; cấu hình dài là page.
- Tên file/request có nút hoặc link truy cập bằng bàn phím. Trạng thái có chữ và icon, không chỉ màu. Mũi tên đổi thứ tự bước là phương án thay cho kéo thả.
- Empty state phân biệt chưa có request, bộ lọc không có kết quả và không có quyền. Lỗi tải giữ dữ liệu cũ cùng thông báo lỗi/thời gian cập nhật.
- Poll chỉ dữ liệu cần thiết khi tab visible, tránh request refresh chồng nhau, dừng khi kết thúc, giảm tần suất khi lỗi. Refresh nền không làm mất selection hoặc nhảy scroll. SSE chỉ cân nhắc sau, không phải điều kiện để làm UI tốt.
- Tạo request mới: Chọn flow → Tải tài liệu & điền form → Kiểm tra → Gửi → Mở detail ngay. Không buộc đi lại wizard tạo flow.

## 9. Công việc backend cần có

| Nhu cầu UI | Có thể tái sử dụng | Phần cần thiết kế/bổ sung |
| --- | --- | --- |
| Readiness thiết lập | getConfig, getHealth, getWorkflowQueueStatus, setupWorkflowQueue, listCatalog | Kết quả checklist theo nhu cầu, quyền và lỗi có cách khắc phục |
| Requests thống nhất | jobs, operations, RunHistoryLedger, operationId/executionId | Read model có liên kết, chống trùng, phân trang, filter/sort và số đếm cùng phạm vi quyền |
| Inspector | getOperation, getJobStatus, timeline, stepResults, finalResult, artifact download | Summary/detail tách riêng; input/artifact metadata được phép; state chính xác, provenance có cấu trúc nếu có |
| Form dễ dùng | inputSchema, catalog, inputMapping, outputMapping | Schema/UI metadata theo action, validate mapping, xử lý schema chưa hỗ trợ bằng advanced editor |
| Nháp → thử → kích hoạt | create/updatePipeline, enabled, executePipeline | Quy tắc draft/revision/test execution, snapshot, đánh dấu test run, validation trước activate |
| Chạy lại | submitOperation, executePipeline | Bản mới liên kết bản gốc, idempotency khi gửi lại do lỗi mạng, kiểm tra artifact và quyền hiện tại |
| Chờ người dùng | wait/waitState, resumeOperation/resumeJob, expectedStateVersion | UI theo loại wait và conflict; tích hợp workflow todo cho bước human mới |

Tên API mới chưa chốt. Ưu tiên mở rộng hợp đồng có sẵn hoặc thêm read facade tương thích; không thay API public đang dùng chỉ vì đổi navigation. Không đặt pagination sau khi tải toàn bộ payload về client. Không dùng cấu hình pipeline hiện tại để suy diễn input/output của lần chạy cũ.

UI chính hiện nằm ở `src/client-v2`; client v1 import lại phần này. Khi triển khai phải kiểm tra cả hai entry và context provider, giữ chiều import v1 → v2; không đưa `@nocobase/client` vào v2. Nhãn mới cần vi-VN, en-US và zh-CN.

## 10. Thứ tự triển khai và tiêu chí nghiệm thu

**Đợt 1 — Requests và kết quả:** thiết kế read model/phân trang trước, workspace theo quyền, Requests thống nhất, inspector hai pane, refresh detail, sửa lỗi phản hồi lưu và duyệt chọn sẵn. Đây là phần mang lại lợi ích vận hành ngay.

**Đợt 2 — Tạo flow theo bước:** readiness, wizard, mẫu nghiệp vụ, mapping picker, lưu nháp/chạy thử/kích hoạt với contract đã chốt. Dùng lại inspector của đợt 1.

**Đợt 3 — Hoàn thiện:** evidence navigation khi dữ liệu hỗ trợ, preset bộ lọc, so sánh lần chạy, xuất dữ liệu theo schema, tối ưu tải khi có số liệu thực tế.

Tiêu chí nghiệm thu đề xuất, chưa phải kết quả đã đo:

1. Người mới tạo được flow mẫu và gửi request đầu tiên bằng form, không bắt buộc nhập JSON, endpoint hoặc workflow key.
2. User chỉ có quyền runtime mở được Requests và không phải xin quyền quản trị plugin để vận hành.
3. Mở một request là thấy input và output; tìm được bước lỗi trong tối đa hai tương tác tiếp theo.
4. Tra cứu được request nằm ngoài 50 bản ghi mới nhất; count, filter và phân trang nhất quán theo quyền.
5. Một operation có history job chỉ xuất hiện một lần ở cấp request; request con vẫn truy vết được.
6. Request đang mở cập nhật trạng thái mà không đóng drawer, mất note hoặc nhảy scroll; đổi role không để lộ dữ liệu cache cũ.
7. Sửa draft không thay cấu hình của request đang chạy; reload có thể tiếp tục draft đã lưu.
8. Lỗi lưu, mất kết nối, preview hết hạn, output trống và resume conflict đều có thông báo và hành động tiếp theo rõ ràng.
9. Hoàn tất luồng tạo, xem kết quả và duyệt bằng bàn phím; kiểm tra ở 1280×720, 1440×900, 1920×1080 và zoom.
10. Test liên quan đến contracts/phân trang/quyền/mapping/state conflict, lint và build cả entry phù hợp trước UI test. Việc cài gói mới lên Docker để test phải tuân thủ xác nhận đích triển khai trong AGENTS.local.md.

## Tham khảo UI

Ant Design mô tả Steps cho công việc nhiều bước có thứ tự và Table cho dữ liệu cần tìm kiếm, lọc, sắp xếp, phân trang: [Steps](https://ant.design/components/steps/), [Table](https://ant.design/components/table/). Đây là tham khảo pattern; tài liệu online hiện ở major mới hơn, triển khai phải dùng API tương thích Ant Design v5 của dự án.
