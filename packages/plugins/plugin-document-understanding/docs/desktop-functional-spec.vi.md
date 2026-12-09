# Document Understanding — Đặc tả chức năng desktop

Trạng thái: **Đề xuất để triển khai**, 2026-12-09. Áp dụng NocoBase 2.x, plugin 2.1.4 trong workspace hiện tại. Phân tích bằng Software Architect / Requirements Analysis, mở rộng [review UX](desktop-ux-review.vi.md); thiết kế kỹ thuật ở [architecture blueprint](desktop-architecture.vi.md).

Tài liệu phân biệt chức năng hiện có và chức năng đề xuất. Không mô tả các đề xuất như tính năng đã triển khai; chưa có số liệu usability hoặc kiểm thử UI runtime cho thiết kế này.

## 1. Mô hình sản phẩm

Người dùng cần trả lời được năm câu hỏi ở mọi thời điểm: tôi đang xử lý tài liệu gì, bằng flow nào, hệ thống đang ở bước nào, kết quả là gì, và tôi cần làm gì tiếp theo.

| Khái niệm trên UI | Ý nghĩa | Quan hệ backend |
| --- | --- | --- |
| Flow | Quy trình xử lý tái sử dụng với đầu vào, các bước, đầu ra | Pipeline và cấu hình nghiệp vụ; có thể chỉ gồm một action |
| Phiên bản flow | Nội dung cấu hình bất biến tại một thời điểm | Đề xuất thêm revision nghiệp vụ; khác workflowRevisionId hiện có |
| Action | Một khả năng như đọc, trích xuất, so sánh, phân tích | Catalog business/action/variant hoặc custom endpoint |
| Request | Một lần người dùng/hệ thống yêu cầu xử lý | Root operation hoặc pipeline job; các bản ghi liên quan được gom dưới một định danh UI |
| Bước thực thi | Một bước thực sự đã hoặc sẽ được engine thực hiện | Workflow job, pipeline step, operation con khi có |
| Task cần xử lý | Việc của người dùng để request tiếp tục | Task HITL của plugin workflow đi kèm / wait đã được cấp quyền |
| Artifact | File đầu vào, file trung gian hoặc file kết quả | DU artifact với phạm vi quyền và vòng đời riêng |

Không đồng nhất “chạy thành công” với “tài liệu hợp lệ”. Ví dụ, kiểm tra hợp đồng chạy thành công nhưng phát hiện ba vấn đề vẫn là **Xử lý hoàn tất — Có 3 điểm cần xem xét**. Không dùng badge Failed cho kết luận nghiệp vụ không đạt. Tương tự, xử lý đã xong nhưng webhook chưa gửi được phải tách thành trạng thái bàn giao kết quả.

## 2. Người dùng và phạm vi quyền

Đây là persona thiết kế, không phải yêu cầu tạo bốn role cố định trong NocoBase. Một người có thể được cấp nhiều khả năng; mỗi phiên DU vẫn chọn một role thực thi.

| Khả năng | Người vận hành | Người thiết kế flow | Người kiểm duyệt | Quản trị hệ thống |
| --- | --- | --- | --- | --- |
| Xem request | Theo phạm vi được cấp | Theo phạm vi được cấp | Request liên quan task và quyền đọc | Chỉ khi có quyền runtime phù hợp |
| Gửi request | Có nếu được cấp submit/executePipeline | Có nếu được cấp runtime | Không mặc định | Không tự suy ra từ quyền quản trị |
| Lưu/chỉnh flow | Không mặc định | Theo quyền thiết kế | Không mặc định | Theo quyền quản trị |
| Chạy thử | Không mặc định | Cần quyền thử và quyền thực thi action | Không mặc định | Cần quyền tương ứng |
| Kích hoạt flow | Không mặc định | Có thể cấp riêng với sửa nháp | Không mặc định | Có nếu được cấp |
| Duyệt/bổ sung | Chỉ khi là người được phép | Không tự suy ra từ quyền sửa flow | Theo task, role, tenant và trạng thái | Không tự bỏ qua quyền task |
| Cấu hình engine/quyền | Không | Không mặc định | Không | Có |
| Tải file/kết quả | Theo quyền download | Theo quyền download | Theo quyền download | Theo quyền download |

Phân tách quyền thiết kế/kích hoạt/chạy thử là đề xuất mới. Bản hiện tại có management ACL và runtime ACL; cần thiết kế mapping trước khi mở editor cho người không phải quản trị viên. API vẫn là nơi kiểm tra quyền cuối cùng; UI disable nút chỉ để giải thích.

## 3. Bản đồ màn hình

```text
Document Understanding
├─ Requests                        [Tạo request]
│  ├─ Tất cả / Cần xử lý / Đang chạy / Có lỗi
│  └─ Chi tiết request
│     ├─ Kết quả & tài liệu
│     ├─ Các bước
│     ├─ Lịch sử & quyết định
│     └─ Kỹ thuật
├─ Flows                           [Tạo flow]
│  ├─ Đang hoạt động / Có bản nháp / Lưu trữ
│  ├─ Thư viện mẫu
│  └─ Chi tiết flow
│     ├─ Tổng quan / Cấu hình / Chạy thử / Phiên bản / Requests
│     └─ Wizard tạo hoặc sửa bản nháp
└─ Cài đặt
   ├─ Engine & model
   ├─ Kết nối và action tùy chỉnh
   ├─ Quyền sử dụng
   ├─ Tích hợp API / Workflow / AI Tool
   └─ Tình trạng hệ thống & bảo trì
```

Đường dẫn dưới đây là ngữ nghĩa route đề xuất, chưa phải URL NocoBase đã đăng ký: `/du/requests`, `/du/requests/:requestRef`, `/du/flows`, `/du/flows/:id/edit`, `/du/settings`. Khi triển khai gắn vào extension route của đúng runtime. Bộ lọc, request đang chọn và tab chi tiết được giữ trong URL. Không đưa payload, token hoặc tên file nhạy cảm vào query string; ô tìm kiếm tên tài liệu có thể giữ trong session state nếu chính sách yêu cầu.

Landing: quản trị viên chưa hoàn tất prerequisites vào checklist; người dùng đã sẵn sàng vào Requests; người không có role runtime thấy lý do và người cần liên hệ. Không ép thiết lập API key khi chỉ dùng UI.

## 4. Thiết lập hệ thống lần đầu

| Bước | Form và thông tin | Hành động | Điều kiện qua bước |
| --- | --- | --- | --- |
| Cách xử lý | Tích hợp sẵn / dịch vụ ngoài; mô tả khác biệt | Chọn và lưu | Cấu hình tối thiểu hợp lệ |
| Engine | Service/model; OCR khi cần; kết nối ngoài khi được chọn | Kiểm tra kết nối | Kiểm tra thực chất thành công hoặc lỗi rõ ràng |
| Hạ tầng thực thi | Workflow queue, plugin phụ thuộc, catalog | Chuẩn bị hoặc sửa cấu hình thiếu | Thành phần cần cho use case khả dụng |
| Quyền | Role có sẵn, tenant, action/pipeline được phép | Kiểm tra và lưu quyền | Có ít nhất một role thực thi phù hợp cho bước tiếp theo |
| Flow đầu tiên | Các mẫu phù hợp engine và quyền | Tạo từ mẫu | Chuyển sang wizard với dữ liệu đã điền |

Mỗi kiểm tra có `passed / failed / unknown / notApplicable`, thời điểm kiểm tra và hành động sửa. HTTP 200 của health endpoint không tự chứng minh mọi chức năng khỏe. Không yêu cầu vision model cho use case chỉ đọc PDF có text. Không coi quota hoặc timeout tạm thời của nhà cung cấp là “chưa cấu hình”.

Check kết nối và test action là hai việc khác nhau. Nếu thao tác kiểm tra phát sinh chi phí hoặc gửi tài liệu ra ngoài, mô tả ngay trước thao tác. Các bước đã có cấu hình hợp lệ được đánh dấu sẵn; chạy lại checklist không reset dữ liệu.

## 5. Quản lý flow

### 5.1 Danh sách và thư viện mẫu

Mỗi dòng: tên, mục đích, revision đang hoạt động, có bản nháp hay không, lần sửa gần nhất, tình trạng readiness, số request trong kỳ. Filter theo loại nghiệp vụ và trạng thái. Search tên/mô tả. Chỉ lấy số liệu trong phạm vi người dùng được phép xem.

Hành động: **Tạo request**, **Chỉnh bản nháp**, **Chạy thử**, **Nhân bản**, **Xem phiên bản**, **Tạm dừng nhận request**, **Lưu trữ**. Menu tuân theo quyền. Xóa cứng chỉ cân nhắc cho nháp chưa từng chạy và không có liên kết; flow từng được dùng mặc định lưu trữ để giữ audit.

Mẫu gồm tên nghiệp vụ, tài liệu đầu vào, kết quả mẫu, khả năng engine cần có và số bước. Ẩn catalog code khỏi nhãn chính nhưng cho tra cứu trong phần kỹ thuật. Không đồng bộ catalog để ghi đè flow người dùng đã sửa; mẫu cập nhật phải được áp dụng có chủ đích vào nháp mới.

### 5.2 Vòng đời phải nhìn thấy được

- Flow có thể vừa đang hoạt động ở revision 3 vừa có bản nháp revision tiếp theo. Không ép thành một trạng thái duy nhất “Draft/Active”.
- “Lưu nháp” chỉ lưu cấu hình. “Chạy thử” thực thi một snapshot của nháp. “Kích hoạt” đổi revision nhận request mới.
- “Tạm dừng” chặn request mới nhưng không tự hủy request đã nhận. Muốn hủy phải dùng thao tác request riêng.
- “Khôi phục revision” là kiểm tra rồi kích hoạt lại cấu hình cũ; không sửa lịch sử, không hoàn tác những tác động đã xảy ra ngoài hệ thống.
- Nhân bản tạo flow mới, không tự sao chép quyền thực thi, secret hoặc callback nhạy cảm.

### 5.3 Wizard: mục tiêu và đầu vào

**Bước 1 — Mục tiêu.** Tên dễ đọc, mô tả ngắn, chọn mẫu hoặc bắt đầu trống. Nếu chọn một action đơn lẻ, wizard điền sẵn một bước. Không thêm OCR/LLM không cần thiết để làm sơ đồ trông đủ bước.

**Bước 2 — Đầu vào.** Thiết kế form cho người gửi request: trường, kiểu, bắt buộc, mô tả, default, enum; nhóm tài liệu có tên nghiệp vụ. Với so sánh, có “Tài liệu gốc” và “Tài liệu đối chiếu”, không phụ thuộc thứ tự kéo file. Với bộ hồ sơ, file có vai trò rõ ràng.

Các giới hạn hiển thị lấy từ server sau khi kết hợp ingress, cấu hình hệ thống và action. Repo hiện có giới hạn upload khác nhau giữa operation và pipeline; UI không hardcode một con số cho mọi đường gửi. Chọn trang theo từng file; trường hợp backend chỉ hỗ trợ chọn trang chung phải giải thích giới hạn trước khi gửi.

Tài liệu mẫu dùng để kiểm tra form và mapping. Không mặc nhiên nhúng nội dung file mẫu vào revision production; chỉ lưu reference có quyền và hạn sử dụng. Khi file mẫu hết hạn, cho thay file mà không mất cấu hình flow.

### 5.4 Wizard: các bước xử lý

Layout ba vùng: danh sách bước, cấu hình bước được chọn, đầu ra/schema mẫu. Mỗi bước có tên nghiệp vụ, action, nguồn input, output alias ổn định và nhóm Nâng cao.

| Chức năng editor | Hành vi yêu cầu |
| --- | --- |
| Thêm bước | Tìm theo mục đích; hiện điều kiện engine/quyền; action chưa dùng được có lý do |
| Đổi action | Hiển thị mapping sẽ mất tương thích; giữ trường tương thích; không reset âm thầm |
| Nối dữ liệu | Chọn nguồn: Input request / Kết quả bước trước / Giá trị cố định; hiển thị kiểu và giá trị mẫu |
| Đổi thứ tự | Kéo hoặc nút lên/xuống; kiểm tra các tham chiếu; không cho tham chiếu vòng hoặc bước tương lai |
| Xóa bước | Chỉ rõ bước/output nào đang phụ thuộc; chặn hoặc yêu cầu sửa các tham chiếu |
| Điều kiện | Bản đầu chỉ hỗ trợ toán tử có contract được kiểm chứng; lựa chọn ngoài khả năng engine không xuất hiện |
| Khi lỗi | Dừng / bỏ qua / thử lại; mô tả hậu quả cho output và các bước sau |
| Thử một bước | Chỉ triển khai khi có input snapshot hợp lệ; không giả vờ đã chạy các bước trước |
| JSON nâng cao | Bảo toàn giá trị không được visual editor hỗ trợ; báo lỗi có vị trí; không tự xóa field lạ |

Ví dụ mapping UI: `Mã khách hàng ← Đầu vào request.customerCode`, `Nội dung ← Kết quả bước “Đọc tài liệu”.text`. UI sinh biểu thức hiện có, không bắt người mới gõ `$step[...]`.

Mapping hiện tại không phải ngôn ngữ expression tổng quát. Không quảng cáo script, hàm, vòng lặp, array transformation hoặc nested interpolation nếu executor chưa hỗ trợ. Với flow cần nhánh/loop/parallel phức tạp, dùng NocoBase Workflow và node DU; bản đầu không xây thêm canvas workflow tổng quát trong plugin.

### 5.5 Wizard: output và kiểm duyệt

Người thiết kế chọn trường trả ra, nhãn, nhóm, thứ tự, kiểu hiển thị; cấu hình này là metadata trình bày gắn với revision. Schema validation và presentation metadata tách nhau để nhãn UI không thay đổi contract API.

Các output có thể là scalar, object, bảng dòng, văn bản, findings, file hoặc comparison. Action không có output schema dùng JSON và dữ liệu mẫu; field picker ghi rõ “suy ra từ mẫu”, không coi mẫu là contract chắc chắn.

Kiểm duyệt chỉ bật nếu action/workflow có điểm chờ được hỗ trợ. Có hai loại: quyết định approve/reject và bổ sung dữ liệu theo schema. “Có cờ humanSignOffRequired trong output” không mặc nhiên có task đang chờ; nếu workflow đã kết thúc thì phải hiển thị yêu cầu xác nhận riêng, không hiện Resume giả.

Bản đầu tái sử dụng task của `plugin-workflow-document-understanding`. Chọn người duyệt theo role hiện hành; phân công cá nhân, cơ chế nhận việc, hạn xử lý và escalation chỉ mở khi backend đã có contract. Kiểm tra trước khi kích hoạt để tránh điểm chờ không có ai đủ quyền xử lý.

### 5.6 Wizard: chạy thử và kích hoạt

Chạy thử gồm file mẫu, input, role thực thi, nội dung flow đã lưu và dấu nhận biết TEST. Nhấn chạy tạo request có mode=test và snapshot riêng, xuất hiện trong Requests khi bật filter test. Kiểm tra nguyên flow là chức năng bắt buộc; chạy từng bước là chức năng sau.

Inspector chạy thử hiển thị input/output từng bước, thời lượng, warning, lỗi và chi phí nếu có. Cho “Sửa bước này” quay về đúng vị trí. Nếu sửa cấu hình sau khi test, kết quả cũ vẫn được giữ nhưng đánh dấu không còn tương ứng bản hiện tại.

Kích hoạt kiểm tra lại schema, mapping, endpoint, queue, quyền cần thiết và test snapshot. Policy mặc định đề xuất: yêu cầu một test thành công trên đúng content hash; một lần test không chứng minh mọi tài liệu đều xử lý tốt. Người có quyền đặc biệt có thể bỏ qua gate nếu sản phẩm cần, nhưng phải là chức năng được thiết kế/audit riêng, không phải fallback tự động khi test lỗi.

Trước kích hoạt hiển thị thay đổi so với revision đang chạy: bước thêm/xóa, model, mapping, output và điểm duyệt. Chọn kênh sử dụng không tự cấp ACL hoặc tự tạo native API key. Workflow và AI Tool phải dùng identity/quyền hiện có.

## 6. Tạo request

| Giai đoạn | UX | Lỗi cần xử lý |
| --- | --- | --- |
| Chọn flow | Chỉ flow hoạt động và được phép chạy; hiện revision, loại đầu vào/đầu ra | Flow vừa tạm dừng, quyền vừa thay đổi |
| Chuẩn bị tài liệu | Dropzone, browse, danh sách từng file, vai trò, trang, dung lượng, upload progress | File hỏng, sai loại, quá lớn, trùng file, upload gián đoạn |
| Điền tham số | Form từ schema; locked field hiện giá trị/lý do không chỉnh được | Thiếu field, kiểu sai, lựa chọn phụ thuộc không còn hợp lệ |
| Kiểm tra | Tóm tắt file, số trang, flow revision, role, effective defaults, tác động ngoài | Revision mới xuất hiện; file hết hạn |
| Gửi | Khóa double click; trả requestRef và mở detail sau khi backend nhận | Timeout không biết đã nhận hay chưa; retry cùng khóa gửi |

Mặc định request sử dụng revision đã hiển thị ở bước kiểm tra. Nếu revision đó không còn được phép nhận request, server trả conflict; UI yêu cầu xem lại thay đổi thay vì âm thầm đổi sang bản mới. Có thể cung cấp tùy chọn “luôn dùng bản hiện hành” cho tích hợp, nhưng phải là contract rõ ràng.

Một request có nhiều tài liệu không đồng nghĩa batch nhiều request. Bản đầu: nhiều file là một bộ input cho một flow. Nếu thêm batch sau, cần group ID và kết quả thành công/thất bại riêng cho từng request.

Tạo request từ lịch sử: sao chép dữ liệu được phép vào màn hình kiểm tra, chọn revision nguồn hoặc hiện hành, xác minh file còn dùng được, tạo request mới có liên kết nguồn. Không gọi hành động này “Resume”; không sao chép idempotency key của lần chạy cũ.

## 7. Requests: quản lý hàng ngày

View mặc định Tất cả; view Cần xử lý hiển thị task người hiện tại có quyền quyết định, không phải mọi request WAITING_INPUT. Quản trị viên có thể có filter khác “Tất cả request đang chờ” theo quyền.

Filter chính: khoảng thời gian, trạng thái xử lý, flow, nguồn, production/test. Filter nâng cao: correlation ID, request ID, business/action, người gửi nếu dữ liệu có quyền. Search tên file chỉ khi index/metadata hỗ trợ; không hứa tìm full text bên trong PDF ở bản đầu.

Danh sách dùng phân trang server, 25/50/100 dòng theo cấu hình. Không tải input/output lớn vào list. Khi mở detail rồi quay lại, giữ filter, vị trí cuộn và row selection. Có refresh nền, timestamp dữ liệu và nút refresh thủ công; không che cả bảng bằng spinner mỗi chu kỳ.

Cột chính: Request/tài liệu, flow/revision, trạng thái/bước hiện tại, nguồn, thời gian tạo, thời lượng. Không hiển thị tất cả technical ID thành tag ở đầu màn hình. Người dùng chọn thêm cột token/cost khi cần.

Action theo trạng thái và quyền:

| Tình trạng | CTA chính | Hành động phụ |
| --- | --- | --- |
| Đang tải file ở client | Tiếp tục tải | Bỏ file, hủy chuẩn bị; chưa có request xử lý |
| Đã tiếp nhận/đang xếp hàng | Xem tiến trình | Yêu cầu hủy |
| Đang xử lý/đang thử lại | Xem bước hiện tại | Yêu cầu hủy nếu backend hỗ trợ |
| Chờ quyết định | Xem và quyết định | Xem nguồn/bằng chứng |
| Chờ bổ sung | Bổ sung thông tin | Xem lý do và deadline |
| Hoàn tất | Xem/tải kết quả | Tạo request từ dữ liệu này |
| Thất bại/hết thời gian | Xem lỗi và dữ liệu từng phần | Tạo request mới, mở bước cấu hình nếu có quyền |
| Đang yêu cầu hủy | Xem trạng thái | Không lặp nút Hủy như thao tác mới |
| Đã hủy | Xem lịch sử | Tạo request mới |

Export list chỉ xuất các cột metadata được chọn trong phạm vi quyền và filter. Export kết quả là thao tác khác. Bulk approve, bulk rerun và bulk cancel không nằm trong MVP; cần thiết kế riêng để tránh áp một quyết định lên các tài liệu không được xem xét.

## 8. Request Inspector

### 8.1 Tổng quan và layout

Header: ID dễ sao chép, tên tác vụ, revision, trạng thái xử lý, kết luận nghiệp vụ nếu có, nguồn và hành động chính. Thời lượng phân biệt chờ queue, xử lý và chờ người dùng khi có đủ dữ liệu. Không dùng tổng thời gian chờ duyệt để mô tả tốc độ model.

Desktop: pane trái tài liệu/input, pane phải kết quả. Sidebar bước chỉ mở khi vào tab Các bước hoặc khi cần review, tránh ba sidebar cạnh nhau với navigation của NocoBase. Tỷ lệ pane nhớ theo người dùng trên thiết bị; không lưu nội dung file vào browser storage.

Preview nhanh giữ danh sách ở nền; trang chi tiết có URL riêng cho công việc dài. Cả hai dùng cùng inspector, không có hai logic format dữ liệu khác nhau. Request trước/sau đi theo snapshot bộ lọc đang mở; request mới tới không làm nhảy thứ tự bất ngờ.

### 8.2 Input: ba lớp khác nhau

1. **Tài liệu:** file, vai trò, số trang, trang được chọn, preview, tải theo quyền.
2. **Dữ liệu đã gửi:** các tham số người gửi thực sự cung cấp, nếu được ghi nhận.
3. **Dữ liệu có hiệu lực:** tham số sau defaults và policy, trường locked và lý do.

Lớp 2/3 cần snapshot riêng khi submit; dữ liệu lịch sử thiếu lớp nào hiển thị không được ghi nhận. Không hiển thị toàn bộ private checkpoint vì nó chứa principal/callback/internal data. Raw JSON là business payload được phép, không phải DB dump.

### 8.3 Output: renderer theo loại dữ liệu

| Loại | Cách xem mặc định | Tương tác |
| --- | --- | --- |
| Trích xuất | Nhóm field + bảng dòng hàng | Copy field, xem nguồn nếu có |
| OCR/parse | Văn bản/Markdown đã xử lý an toàn | Tìm kiếm, copy, liên kết trang |
| Phân tích | Tóm tắt + findings theo mức độ do engine cung cấp | Lọc findings, mở evidence |
| So sánh | Bảng khác biệt + tài liệu A/B | Nhảy đến mục khác nhau; không dựa vào màu đơn thuần |
| Tạo tài liệu | Danh sách artifact kết quả | Preview/tải file |
| Không rõ schema | JSON có tìm kiếm/thu gọn | Copy/download, không cố flatten sai cấu trúc |

Output rỗng, chưa có output, output bị ẩn theo quyền, output đã hết retention và output từng phần là năm trạng thái khác nhau. Giá trị hợp lệ `false`, `0`, chuỗi rỗng hoặc `null` không bị đánh đồng với “chưa có kết quả”.

Mỗi trường có thể có nguồn (artifact/page/bounding box), confidence và warning nếu backend cung cấp. Không tự bịa confidence; mức 0.92 của một model không mặc nhiên tương đương model khác. Không biến threshold thành cam kết đúng/sai.

MVP chỉ đọc kết quả. Nếu bổ sung chỉnh kết quả bằng tay, lưu bản hiệu chỉnh cùng người sửa, thời gian, lý do và dữ liệu gốc; không overwrite output model. Quyết định review và hiệu chỉnh dữ liệu là hai hoạt động riêng.

### 8.4 Các bước và lịch sử

Timeline bước hiển thị pending/running/waiting/succeeded/skipped/failed/cancelled khi engine có dữ liệu. Chọn bước xem input đã resolve, output, attempt, lỗi và thời lượng. Metadata cấu hình không được gắn nhãn là input thực tế. Bước chưa được instrument chỉ hiện thông tin biết chắc.

Lịch sử ghi sự kiện người dùng và hệ thống: nhận request, bắt đầu, wait, quyết định, retry, cancel, kết thúc, bàn giao. Hiển thị timestamp thống nhất theo timezone UI và có timestamp đầy đủ để copy. Trace/correlation ID chuyển sang Kỹ thuật.

Tab Kỹ thuật gồm business/action, operation/job/execution ID, raw status, schema version, engine/model, usage và lỗi được lọc dữ liệu nhạy cảm. Chỉ mở link workflow execution khi user có quyền truy cập; thiếu quyền không được làm toàn bộ detail lỗi.

## 9. Duyệt và bổ sung thông tin

Luồng thống nhất: mở task → tải wait mới nhất → xem tài liệu/kết quả cần quyết định → nhập form → gửi quyết định → backend kiểm tra quyền/version → refresh request và task center.

Request workspace và Workflow Task Center phải chỉ vào cùng một task. Nguồn đã có: `plugin-workflow-document-understanding/src/server/hitl-tasks.ts` và `src/client-v2/HitlTasks.tsx`. Không tạo task thứ hai chỉ vì người dùng mở từ Requests.

Approve/reject không chọn sẵn. Rejection reason có thể bắt buộc theo schema/policy đã cấu hình. Field boolean có giá trị false là một lựa chọn hợp lệ; validation required không được coi false là thiếu. Bổ sung thông tin không nhất thiết có trường approved.

Nếu hai người xử lý cùng lúc, người thứ hai nhận conflict, thấy người/thời điểm đã xử lý nếu được phép, không bị mất note đang nhập. Nếu quyền bị thu hồi, server từ chối dù form đang mở. Nếu request bị hủy/hết hạn, task đóng theo engine, không để user bấm gửi thành công giả.

SLA, nhắc việc và escalation là phần mở rộng sử dụng workflow/todo hiện có; cần chính sách nghiệp vụ cụ thể trước triển khai. Quy tắc không tự duyệt request mình gửi chỉ áp dụng khi tổ chức yêu cầu và phải kiểm tra server, không chỉ giấu nút.

## 10. Cài đặt và tích hợp

| Nhóm | Chức năng | Quy tắc UX |
| --- | --- | --- |
| Engine/model | Provider, model reasoning, OCR/vision, giới hạn | Form theo mode, health tại chỗ, hiện ảnh hưởng tới request mới |
| Kết nối tùy chỉnh | Endpoint, auth reference, input/output schema, sync/polling | Wizard ngắn theo loại kết nối; sample response đã che secret |
| Quyền | Native role, tenant, action/pipeline allowlist, defaults/locked fields | Chọn role từ danh sách được phép, preview quyền trước lưu |
| API | Hướng dẫn native API key, ví dụ payload đúng revision/schema | Dùng placeholder token; không tự cấp key hoặc copy token vào URL |
| Workflow | Node DU, service identity, flow/revision policy | Nêu rõ identity chạy nền; không hỏi token người dùng trong node |
| AI Tool | Pipeline được expose, description, schema | Enabled flow không tự đồng nghĩa mọi AI agent được gọi |
| Vận hành | Queue, request bị kẹt, usage, trạng thái bàn giao | Sửa chữa có mục tiêu, không biến retry thành chạy lại toàn bộ tác vụ |
| Bảo trì | Catalog sync, legacy import, retention khi có | Legacy tách khỏi onboarding thường ngày |

Callback delivery: nếu output đã tạo nhưng callback lỗi, UI ưu tiên kết quả và badge “Bàn giao chưa thành công”; retry delivery không chạy lại OCR/LLM. Chức năng theo dõi/retry callback cần xác minh contract lưu delivery hiện có trước khi đưa vào MVP.

## 11. Quy tắc frontend và trải nghiệm desktop

- Vùng làm việc 1440–1920 px, chấp nhận 1280×720; khi viewport/zoom không đủ, đổi pane thành tab có nhãn, không co chữ xuống 11 px.
- Font form/nội dung khoảng 14 px, JSON 13–14 px; spacing/theme bằng token Ant Design v5 của host.
- Một CTA chính mỗi màn hình. Delete/cancel khác với đóng cửa sổ. Nội dung dài không nằm trong modal chồng modal.
- Wizard lưu server sau debounce khi hợp lệ cho draft; có “Đang lưu / Đã lưu / Lưu thất bại”. Draft có thể chưa hoàn chỉnh; lỗi cấu hình được lưu dưới dạng nội dung nháp nhưng không cho test/activate.
- Khi hai tab sửa draft, optimistic concurrency trả conflict; UI cho xem khác biệt hoặc tải bản mới, không last-write-wins âm thầm.
- Không giữ tài liệu hoặc note nhạy cảm lâu dài trong localStorage. Ưu tiên server draft có quyền; view preferences chỉ chứa lựa chọn giao diện.
- Keyboard cho danh sách, form, tab, pane và thứ tự bước; focus quay về đúng dòng sau đóng preview; trạng thái có chữ/icon và aria-live vừa đủ, không đọc lại cả bảng mỗi refresh.
- Empty, loading, partial, failed, forbidden và expired có nội dung riêng. Lỗi mạng không bị hiển thị thành “Không có request”.
- vi-VN, en-US, zh-CN; nhãn nghiệp vụ dịch được, ID/code giữ nguyên. Long text không phá cột hoặc che action.

## 12. Scope và nghiệm thu

| Bắt buộc trong lần cải tiến đầu | Tiếp theo khi có nền tảng | Chưa đưa vào phạm vi |
| --- | --- | --- |
| Requests có phân trang/quyền, inspector hai pane, task review thống nhất | Saved views dùng chung, so sánh lần chạy, batch có group | Canvas DAG tùy ý riêng của DU |
| Wizard theo schema, draft/revision, test và activate đúng snapshot | Evidence highlight có tọa độ, schema phong phú | Script tùy ý trong mapping |
| Runtime entry tách settings, readiness, phản hồi lỗi rõ | Hiệu chỉnh output có audit, escalation | Toàn bộ hệ thống quản lý tài liệu/DMS |
| Current-role isolation, idempotency gửi request, conflict handling | Callback delivery console và replay có mục tiêu | Exactly-once với mọi API ngoài |

Các kịch bản nghiệm thu:

1. Admin đã có engine có thể tạo flow mẫu, chạy thử và kích hoạt mà không mở màn hình endpoint.
2. Người vận hành chỉ có runtime permission vào được Requests và gửi request, không vào được cấu hình hệ thống.
3. Người mới tạo/gửi flow mẫu mà không cần nhập JSON hay workflow key.
4. Đổi action hoặc thứ tự bước báo lỗi mapping ngay đúng vị trí; JSON không hỗ trợ được bảo toàn.
5. Lưu draft, đóng trang, mở lại còn cấu hình; ghi đè từ tab cũ bị phát hiện.
6. Test cấu hình A rồi sửa thành B thì kết quả test A không còn đủ điều kiện kích hoạt B.
7. Request được nhận bằng revision A tiếp tục dùng A khi B được kích hoạt; kết quả ghi đúng revision.
8. Timeout khi gửi và gửi lại cùng key chỉ mở cùng một request; nội dung khác cùng key bị conflict.
9. Tra cứu được request thứ 51 trở về trước; filter/count/list cùng phạm vi.
10. Operation, history job và tác vụ con không tạo các dòng root trùng nhau; record legacy không có relation được ghi rõ.
11. Detail đang mở tự cập nhật mà không mất note hoặc vị trí đọc; trạng thái kết thúc dừng poll.
12. Giá trị output false/0/null không biến thành “chưa có kết quả”; lỗi một renderer vẫn có JSON fallback.
13. File không preview hoặc hết retention không khiến phần kết quả biến mất.
14. Hai reviewer gửi cùng wait chỉ một quyết định có hiệu lực; người còn lại thấy conflict rõ ràng.
15. Task xử lý từ Requests được cập nhật ở Task Center, và ngược lại.
16. Role switch không flash payload cũ; download/preview/export luôn kiểm tra quyền hiện tại.
17. Cancel pending được phân biệt với cancelled; retry delivery không rerun business action.
18. Request thành công nhưng kết luận không đạt hiển thị hai thông tin độc lập.
19. Kiểm tra bằng bàn phím và ở ba kích thước desktop; nhãn dài và zoom không làm mất CTA.
20. Các mục tiêu thời gian ở blueprint được đo trên bộ dữ liệu thử đã nêu, không tự nhận đạt sau khi chỉ build.

## Nguồn pattern

Wizard sử dụng [Ant Design v5 Steps](https://5x.ant.design/components/steps/) cho tác vụ có thứ tự. Form dựng từ schema phải tôn trọng `properties`, `required` và quy tắc field bổ sung; chỉ khai báo `properties` không tự làm field thành bắt buộc, theo [JSON Schema object](https://json-schema.org/understanding-json-schema/reference/object). Đây là tham khảo pattern; schema subset hỗ trợ phải được công bố và kiểm thử trong dự án.
