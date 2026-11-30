**Đánh giá và phương án hoàn thiện AI API Gateway**

Ngày đánh giá: 30/11/2026. Package: `plugin-ai-api`, phiên bản `1.1.7`, nhánh `main`, HEAD tại lúc đánh giá `66574193ab`.

Tên “AI API Manager” trong yêu cầu được hiểu là AI API Gateway. Repo còn có `plugin-api-manager` 1.0.5, một gateway API tổng quát riêng. Báo cáo này tập trung vào `plugin-ai-api`, không phải đánh giá toàn bộ `plugin-api-manager`.

**Kết luận:** plugin đã có nền tảng chức năng khá đầy đủ cho một cổng AI nội bộ. Phần cần đầu tư ngay là tính nhất quán của chính sách truy cập, vòng đời quota và khả năng vận hành nhiều node. Tôi đề xuất hoàn thiện theo hướng **cổng AI dùng chung cho các ứng dụng và đội nhóm trong NocoBase**, sau khi xử lý các phát hiện bên dưới.

**Phạm vi và bằng chứng**

- Đọc mã server, điểm đăng ký client v1/v2, các trang quản trị, schema, tài liệu routing và test liên quan; lần theo đường đi request, quyền, định tuyến, billing và lưu Responses.
- Server: `yarn test packages/plugins/plugin-ai-api/src/server --run --reporter=dot` — 34 file, 473 test pass.
- Client: `yarn test:client packages/plugins/plugin-ai-api --run --reporter=dot` — 3 file, 11 test pass.
- Locale: `yarn test packages/plugins/plugin-ai-api/src/__tests__/locale.test.ts --run --reporter=dot` — 1 file, 2 test pass.
- Kiểu dữ liệu SDK: `yarn tsc --project packages/plugins/plugin-ai-api/tsconfig.test.json --noEmit` — pass; chỉ xác nhận phạm vi cấu hình test này, không phải typecheck toàn bộ plugin.
- Chạy thêm bốn phép thử gọi mã nguồn thực qua `node --no-node-snapshot -r tsx/cjs`, với provider/database giả lập: hai rate limiter độc lập, quyết toán stream thiếu usage, gọi trực tiếp model bị tắt và classifier khi hết quota.
- Test database có log `ERR_MODULE_NOT_FOUND` của một số plugin ngoài phạm vi và test client có cảnh báo môi trường antd-mobile; các suite nêu trên vẫn kết thúc thành công.
- Chưa kiểm thử giao diện trên trình duyệt, provider thật, tải đồng thời trên nhiều container, hoặc khóa giao dịch PostgreSQL/MySQL. Các phép thử giả lập không thay thế những kiểm chứng này.
- Không sửa mã thực thi, không build/pack/cài Docker, không commit; chỉ bổ sung báo cáo này.

**1. Chức năng hiện có và mức hoàn thiện**

| Nhóm | Đã có | Điều cần hoàn thiện |
| --- | --- | --- |
| API tương thích OpenAI | Models, Chat Completions, Completions, Embeddings, Responses; streaming, function tools và structured output | Chuẩn hóa hành vi mặc định, kiểm thử qua SDK thật trên HTTP, công bố ma trận tính năng hỗ trợ |
| Xác thực và phân quyền | NocoBase Bearer/API key; tích hợp principal OIDC; kiểm tra role, employee, nhóm, service/model; xử lý thu hồi key | Chính sách bật/tắt model cần nhất quán trên mọi đường gọi; thiếu quản trị ngân sách theo ứng dụng/key |
| Routing | Alias, nhóm model theo khả năng, độ phức tạp, classifier tùy chọn, kiểm tra context, lý do lựa chọn | Chưa phải chuyển dự phòng khi provider đang lỗi; cần tính đủ chi phí classifier và công cụ mô phỏng quyết định |
| Quota và giá | Ngân sách request/token/chi phí, theo user hoặc chia sẻ nhóm, kỳ ngày/tháng, múi giờ, giữ trước quota, snapshot giá/cache price | Khôi phục sau crash, quyết toán khi stream thiếu usage, bao phủ agent và lời gọi phụ trợ |
| Usage | Bản ghi request, model thực, trạng thái, token, chi phí, thống kê tổng và kết nối app-observability | Phân trang thật, chi tiết request, bộ lọc nhóm/ứng dụng/key, cảnh báo và theo dõi chất lượng vận hành |
| Responses state | Lưu mặc định, nối lịch sử bằng previous_response_id, giới hạn theo chủ sở hữu, xóa và hết hạn 30 ngày | Chính sách lưu theo nhóm/ứng dụng; giới hạn dung lượng và quan sát việc dọn dẹp |
| File và ảnh | Xử lý file/file_url, chặn địa chỉ nội bộ, kiểm tra DNS/redirect, giới hạn kích thước, điểm mở rộng PDF | Giới hạn tổng file/byte và số lượt tải đồng thời trên mỗi request; trải nghiệm quản trị renderer |
| UI và tích hợp NocoBase | Sáu trang quản trị, tab quyền AI API, entry v1/v2, locale en-US/zh-CN/vi-VN | Luồng thiết lập lần đầu, kiểm tra cấu hình/quyền, trang tự xem usage của người dùng |

Client v1 tái sử dụng các trang từ client-v2; đây là chiều import được phép. Phát triển tiếp nên giữ logic trang ở v2, tránh thêm phụ thuộc từ v2 sang `@nocobase/client`.

**2. Những điểm cần sửa trước khi mở rộng**

Các mục P1 ảnh hưởng trực tiếp đến tính đúng đắn, kiểm soát chi phí hoặc tích hợp; P2 ảnh hưởng khả năng quản trị. Mức độ của F5 phụ thuộc việc triển khai có nhiều process/node hay không. Repo có cấu hình HA, nhưng topology đang chạy chưa được kiểm chứng trong đợt này.

**F1 — P1: Tắt model trong metadata chưa chặn lời gọi trực tiếp.**

Model có `enabled: false` bị loại khỏi danh mục và virtual routing. Tuy nhiên, đường gọi `model: "service/model"` chỉ kiểm tra service và quyền nhóm; `loadModelMetadata` lại lọc `enabled: true`, khiến metadata đã tắt được xử lý như không có metadata. Phép thử với `svc/retired`, metadata tắt và quyền nhóm cho phép trả HTTP 200, provider được gọi một lần.

Hậu quả: quản trị viên tưởng đã ngừng cung cấp một model nhưng client biết ID vẫn sử dụng được. Đây là sự không nhất quán của thao tác tắt model; quyền nhóm vẫn được kiểm tra.

Sửa: dùng cùng một kiểm tra trạng thái model cho request trực tiếp, alias, embeddings và agent. Giữ `hidden` là ẩn danh mục và `enabled: false` là ngừng phục vụ như tài liệu routing mô tả. Thêm test trực tiếp cho model tắt, không chỉ test danh mục/alias.

Nguồn: [kiểm tra quyền model](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/utils/user-permissions.ts:145), [đọc metadata](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/utils/direct-llm-context.ts:318), [đường gọi chat](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/routes/chat-completions.ts:148).

**F2 — P1: Stream bị ngắt có thể không được trừ token và chi phí.**

`finalizeLlmBilling` chỉ dùng số giữ trước khi thiếu usage nếu `succeeded` là true. Khi provider đã bắt đầu nhưng client ngắt trước usage cuối, hệ thống giải phóng toàn bộ reservation, tăng requestCount nhưng không cộng token/chi phí. Phép thử với chính sách `use_reserved` xác nhận kết quả `usage_unavailable`, token 0 và chi phí 0 trong quota bucket.

Hậu quả: quota token/chi phí có thể thấp hơn tài nguyên thực tế đã sử dụng. Provider vẫn có thể tính phí phần đã xử lý; không thể suy ra “miễn phí” chỉ từ việc chưa nhận usage. OpenAI cũng nêu rõ stream bị ngắt có thể không nhận được usage cuối. [Tài liệu Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create).

Sửa: phân biệt chưa gửi provider, đã gửi nhưng chưa biết usage, và đã biết usage. Giữ trạng thái chưa quyết toán hoặc ước tính có giới hạn theo chính sách, rồi đối soát; không coi số ước tính là chi phí thực tế. Test ngắt trước token đầu, giữa stream và sau khi có usage.

Nguồn: [quyết toán billing](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/billing.ts:326), [xử lý stream lỗi](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/routes/chat-completions.ts:502).

**F3 — P1: Reservation không có cơ chế khôi phục sau khi process chết.**

Các tổng `reservedRequests/reservedTokens/reservedCost` được ghi vào database, nhưng chi tiết reservation nằm trong `ctx.state`. Nếu process chết sau commit giữ quota và trước `finally`, chi tiết để giải phóng bị mất. Không thấy lease, bản ghi reservation theo request hoặc tiến trình đối soát trong plugin.

Hậu quả: quota khả dụng của kỳ hiện tại bị giảm sai, có thể chặn người dùng tới khi đổi kỳ hoặc can thiệp thủ công. Đây là kết luận từ luồng mã; chưa thực hiện kill container để tái hiện.

Sửa: lưu reservation theo request ID, số lượng giữ trước, trạng thái và hạn lease; quyết toán và thu hồi phải có tính idempotent để chạy lại không tính hai lần. Khôi phục chỉ phần của request đã hết lease, không reset toàn bộ bucket vì còn request hợp lệ ở node khác. Công việc này là bảo trì hạ tầng, dùng cơ chế khóa/queue sẵn có của ứng dụng.

Nguồn: [ghi reservation](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/billing.ts:246), [giữ chi tiết trong context](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/billing.ts:301), [finalizer của router](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/routes/router.ts:356).

**F4 — P1: Hết quota vẫn gọi classifier; chi phí classifier chưa vào billing.**

Virtual routing gọi model phân loại độ phức tạp trước `prepareLlmBilling`. Classifier chỉ lấy kết quả true/false, không ghi usage vào ledger chính. Phép thử đặt `requestLimit: 0` vẫn ghi nhận một lời gọi classifier rồi request mới bị từ chối HTTP 429. Cache hạn chế trường hợp lặp lại cùng nội dung nhưng không ngăn các nội dung mới.

Hậu quả: ngân sách đã hết vẫn phát sinh upstream call, và số liệu usage không phản ánh tổng chi phí phục vụ request. Giới hạn này đã được ghi trong tài liệu routing nhưng cần xử lý để plugin trở thành cổng quản trị chi phí đầy đủ.

Sửa: kiểm tra/ngân sách hóa classifier trước khi gọi; ghi lời gọi phụ với parent request ID. Có thể dùng ngân sách hạ tầng riêng cho classifier nếu không phân bổ cho người dùng, nhưng vẫn phải đo và giới hạn. Khi không đủ ngân sách classifier, chọn heuristic theo chính sách rõ ràng hoặc từ chối.

Nguồn: [classifier trong routing](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/utils/virtual-models.ts:464), [provider invocation](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/utils/complexity-classifier.ts:163), [billing sau routing](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/routes/chat-completions.ts:209).

**F5 — P1 khi chạy HA: Rate limit chỉ có hiệu lực từng process.**

Limiter lưu timestamp trong `Map` và được tạo riêng trên mỗi instance plugin. Hai limiter độc lập cùng cấu hình 60/phút đã chấp nhận tổng cộng 120 request của cùng user trong phép thử. Đây là giới hạn đã được chú thích trong mã; cần nâng cấp khi workload chạy nhiều node.

Sửa: dùng bộ đếm chung với thao tác nguyên tử, khóa phân biệt app và chủ thể bị giới hạn. Chốt rõ quota theo user, nhóm, key hay tổng provider. Thêm giới hạn số request đang xử lý để bảo vệ các stream dài; đây là giới hạn khác RPM. Redis có mẫu distributed limiter với Lua thực thi nguyên tử; cần dùng phiên bản Redis và adapter phù hợp môi trường hiện có. [Tài liệu Redis](https://redis.io/docs/latest/develop/use-cases/rate-limiter/java-jedis/).

Nguồn: [RateLimiter](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/utils/rate-limiter.ts:12), [khởi tạo mỗi plugin](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/plugin.ts:41).

**F6 — P1 cho client OpenAI: Chat/Completions mặc định trả stream.**

`isStreamingRequested(undefined)` trả true; chỉ `stream: false` mới tắt. Test và Swagger hiện cũng xác nhận lựa chọn này, nên không phải một nhánh mã vô tình. Tuy vậy, nó khác hợp đồng OpenAI, nơi `stream` mặc định false. Client gọi SDK thông thường không truyền `stream` có thể nhận SSE khi đang chờ đối tượng completion. Responses của plugin đã có mặc định false.

Sửa: thống nhất mặc định false cho endpoint tuyên bố tương thích OpenAI, kiểm tra kiểu dữ liệu stream, cập nhật Swagger và test. Khi phát hành, ghi rõ thay đổi và cập nhật các client nội bộ vốn dựa vào mặc định true để gửi `stream: true` tường minh. [Hợp đồng Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create), [Completions](https://developers.openai.com/api/reference/resources/completions/methods/create).

Nguồn: [stream mặc định](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/utils/streaming.ts:15), [test hành vi hiện tại](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/__tests__/openai-format.test.ts:6).

**F7 — P2: Trang Usage chỉ tra cứu được 100 bản ghi đầu tiên của bộ lọc.**

UI luôn gọi list với `pageSize: 100`; Table chỉ phân trang trên mảng trả về, không truyền page/total hoặc gọi server khi đổi trang. Khi có hơn 100 request trong khoảng chọn, số tổng vẫn bao phủ cả khoảng nhưng danh sách không thể đi tới các bản ghi phía sau.

Sửa: phân trang phía server, giữ tổng số bản ghi, thêm tìm kiếm request ID và màn hình chi tiết. Tiêu chí nghiệm thu: tạo 150 request, điều hướng tới request thứ 101 mà không phải đổi khoảng thời gian.

Nguồn: [list request](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/client-v2/pages/UsagePage.tsx:109), [Table](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/client-v2/pages/UsagePage.tsx:275).

**3. Giới hạn tính năng cần làm rõ với người dùng**

- **Agent mode chưa được quota/billing bao phủ như direct LLM.** Schema cấu hình ghi rõ phạm vi direct LLM; agent gọi `setAiApiUsageUnavailable` và có response token bằng 0. Cần hiển thị rõ “chưa có số liệu”, sau đó bổ sung giới hạn request, bước thực thi, thời gian và ngân sách cho agent qua extension point hợp lệ. Không trình bày 0 token như số tiêu thụ thực. [Nguồn](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/routes/agent-completions.ts:463).
- **Fallback hiện là chọn ứng viên trước khi gọi provider.** Tài liệu chủ ý không retry/chuyển model sau khi bắt đầu thực thi, để tránh trộn output và gọi tool lặp. Tính năng dự phòng khi provider lỗi cần thiết kế riêng với điều kiện được phép retry, giới hạn số lần và ghi nhận chi phí mọi lần gọi. [Nguồn](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/docs/model-routing.md).
- **Chi phí hiện là số tính từ usage và bảng giá cấu hình.** Chưa nên coi là hóa đơn đã đối soát với provider, nhất là classifier, agent, usage thiếu và các loại phí chưa mô hình hóa.
- **Responses lưu mặc định trong 30 ngày.** Đã có `store: false` và kiểm tra chủ sở hữu; phần mở rộng nên cho admin đặt thời gian lưu, cấm lưu ở một số nhóm/ứng dụng và giới hạn dung lượng. [Nguồn](D:/Git/nocobase-beta-port/packages/plugins/plugin-ai-api/src/server/utils/response-store.ts:38).
- **Nhiều test pass không chứng minh mọi client/provider tương thích.** Bộ test hiện có rất hữu ích cho logic nội bộ; cần thêm kiểm thử SDK qua HTTP và hành vi provider, đặc biệt vì test hiện tại cũng cố định mặc định stream khác OpenAI.

**4. Ba phương án phát triển**

| Phương án | Phù hợp khi | Phạm vi | Đánh đổi |
| --- | --- | --- | --- |
| A. Gateway nội bộ gọn | Ít ứng dụng, quản trị tập trung, chủ yếu direct LLM | Sửa F1–F7; hướng dẫn cấu hình, health check, tra cứu usage đầy đủ | Ít công sức nhất; chưa quản trị tốt nhiều ứng dụng độc lập |
| B. Cổng AI dùng chung — đề xuất | Nhiều đội/ứng dụng cùng dùng provider và ngân sách | A + định danh ứng dụng/key, ngân sách, dashboard, cảnh báo, kiểm thử routing, chính sách dữ liệu | Cần hoàn thiện ledger và chính sách quyền trước khi mở rộng |
| C. Dịch vụ AI thương mại | Cấp API cho khách hàng ngoài hệ thống, có thu phí/SLA | B + tenant isolation được kiểm chứng, hợp đồng giá, đối soát, hóa đơn, vòng đời thuê bao và vận hành SLA | Phạm vi sản phẩm lớn; cần yêu cầu kinh doanh cụ thể trước khi thiết kế |

Phương án B tận dụng tốt phần đã xây: quyền NocoBase, nhóm quota, bảng giá, Responses, routing và observability. Phương án A là mốc phát hành đầu tiên của B, tránh một đợt thay đổi quá lớn.

**5. Lộ trình đề xuất và tiêu chí nghiệm thu**

| Đợt | Kết quả cần đạt | Việc chính | Tiêu chí hoàn thành |
| --- | --- | --- | --- |
| 1. Chính sách và chi phí đúng | Quản trị viên tin được thao tác tắt model và ngân sách | F1–F6; ledger reservation theo request; trạng thái actual/estimated/unknown; công bố phạm vi agent | Model tắt không gọi upstream; hết quota không phát sinh classifier trái chính sách; ngắt stream và kill process không làm sai quota; quyết toán lại không tính trùng; HTTP/SDK mặc định trả JSON |
| 2. Quản trị sử dụng được | Admin tự cấu hình và điều tra lỗi | F7; trình hướng dẫn cấu hình; test connection; kiểm tra quyền hiệu lực; chi tiết request; dashboard | Admin biết lý do 403/429, tra được request bất kỳ, thấy model thực và lý do routing; người dùng chỉ xem usage thuộc quyền của mình |
| 3. Kiểm soát nhiều ứng dụng | Mỗi ứng dụng có phạm vi và ngân sách riêng | Liên kết API key với ứng dụng/project; ngân sách và hạn dùng; cảnh báo 80/100%; audit thay đổi | Thu hồi một key không ảnh hưởng ứng dụng khác; báo cáo và quota khớp cùng định danh; cảnh báo không lặp trên nhiều node |
| 4. Routing có thể đo và tối ưu | Giảm chi phí mà giữ chất lượng/độ ổn định | Mô phỏng routing; bộ tác vụ đánh giá; sức khỏe provider; circuit breaker; dự phòng có giới hạn; tối ưu tổng chi phí | So sánh cùng bộ tác vụ về chất lượng, latency và tổng chi phí; không lặp tool hoặc chuyển model giữa output đang phát; mọi lần gọi phụ đều có usage/trạng thái |

Đợt 1 là điều kiện để dùng plugin làm điểm kiểm soát ngân sách đáng tin cậy. Đợt 2 tạo giá trị vận hành ngay. Chỉ triển khai đợt 3–4 theo nhu cầu thực tế; chưa có cơ sở để chốt thời gian hoặc chi phí phát triển từ một lần review mã.

**6. Những tính năng nên thiết kế cụ thể**

1. **Trình hướng dẫn thiết lập và chẩn đoán.** Đi theo chuỗi service → model → giá/metadata → nhóm/quyền → thử request. Test không có dữ liệu nhạy cảm; hiển thị lỗi cấu hình tại bước tương ứng. Công cụ kiểm tra quyền phải dùng cùng logic server với request thật.
2. **Chi tiết request và dashboard vận hành.** Tra request ID; hiển thị alias, model được chọn, ứng viên bị loại, thời gian tới token đầu, tổng thời gian, trạng thái stream, usage và mức độ chắc chắn của chi phí. Bổ sung tỷ lệ lỗi/429, p95 latency, chi phí theo nhóm/model/ứng dụng, tỷ lệ usage chưa xác định. Tận dụng app-observability thay vì tạo hệ thống trace riêng.
3. **Ngân sách theo ứng dụng/key.** Mở rộng liên kết với cơ chế API key hiện có của NocoBase; giữ một nguồn xác thực. Hiện quyền nhóm/user chưa đủ để phân biệt hai ứng dụng dùng chung một user. Tách rõ giới hạn người gọi, nhóm ngân sách và giới hạn tổng provider.
4. **Ngân sách và telemetry cho agent.** Ghi nhận các lời gọi con của một phiên agent, tổng bước/thời gian/usage; tận dụng lifecycle hook công khai. Nếu upstream chưa cung cấp usage, công bố giới hạn và áp dụng cơ chế dự phòng có giới hạn; không sửa core/base plugin trong phạm vi custom plugin này.
5. **Mô phỏng và đánh giá routing.** Chế độ mô phỏng không gọi model tính phí, hiển thị quyết định heuristic và capability/context/ACL. Chạy classifier hoặc benchmark thật là thao tác riêng có thống kê usage. Dùng tập tác vụ đại diện cho tiếng Việt, tools, ảnh, JSON/schema, context dài và nối Responses.
6. **Tối ưu tổng chi phí.** Thuật toán hiện xếp ứng viên trong nhóm theo giá cache-input. Nên đánh giá tổng input chưa cache + input cache + output + phí cố định + classifier, và chỉ so sánh giá trên cùng cơ sở tiền tệ. Dùng cache-hit quan sát được; giá cache rẻ không tự chứng minh request hiện tại sẽ cache-hit. Giữ chất lượng/capability/context/quyền là ràng buộc trước tối ưu chi phí.
7. **Chính sách dữ liệu và dung lượng.** Retention theo nhóm/ứng dụng, tùy chọn không lưu Responses, giới hạn lưu trữ, audit hành động xóa. Request trace mặc định chỉ lưu metadata cần thiết; quyền xem prompt/output phải tách khỏi quyền xem thống kê.
8. **Cảnh báo và xin tăng hạn mức.** Phát event khi gần hết/vượt ngân sách hoặc provider lỗi liên tiếp. Cảnh báo và quy trình phê duyệt tăng hạn mức dùng NocoBase Workflow/notification và Manual node khi cần người duyệt; không thêm một workflow engine riêng.
9. **Giới hạn tài nguyên theo request.** Tổng số file, tổng byte sau tải/giải mã, số tải đồng thời, deadline và hủy upstream khi client ngắt ở cả streaming/non-streaming. Giới hạn request body hiện có không bao phủ toàn bộ dữ liệu tải từ nhiều URL.

**7. Ranh giới kiến trúc nên giữ**

- `plugin-ai-api` sở hữu giao thức AI, chính sách model, định tuyến và sổ usage/quota AI.
- `@nocobase/plugin-ai` tiếp tục sở hữu provider registry và AI Employee runtime; sử dụng API mở rộng sẵn có.
- `plugin-api-manager` tiếp tục xử lý gateway API tổng quát. Nếu phối hợp, xác định rõ một nơi chịu trách nhiệm retry/rate limit của từng tầng để tránh retry nhân lên.
- Billing/quota cần lưu bền vững trong database; limiter tốc độ có thể dùng Redis. Cache không được trở thành nguồn sự thật cho quyền hay số dư.
- Collection/resource mới phải có ACL tương ứng; thay đổi schema hiện có phải có phương án upgrade/migration phù hợp quy tắc repo.
- Tính năng client ưu tiên triển khai ở v2 và dùng chung theo chiều import được phép; user-facing strings đi qua i18n.

**8. Kiểm chứng cần bổ sung trước phát hành**

| Tình huống | Kết quả mong đợi |
| --- | --- |
| 2–3 node cùng phục vụ một user | Tổng request không vượt giới hạn toàn cụm; không nhân quota theo số node |
| Kill process sau reserve | Có thể khôi phục phần giữ trước mà không giải phóng request còn sống trên node khác |
| Ngắt stream trước usage cuối | Không ghi chắc chắn chi phí 0; có trạng thái và chính sách quyết toán rõ |
| Hết quota, prompt mới cần classifier | Không gọi classifier ngoài ngân sách được cấp |
| Model tắt; client gửi ID cụ thể | Bị từ chối trước upstream trên mọi endpoint liên quan |
| Client SDK bỏ trường stream | Chat/Completions trả completion JSON theo hợp đồng đã công bố |
| Agent nhiều bước | Giới hạn thời gian/bước/request có hiệu lực, usage thiếu được hiển thị đúng |
| Trên 100 bản ghi usage | Phân trang, tìm kiếm và tổng số liệu nhất quán |
| API key bị thu hồi/quyền nhóm đổi | Chính sách mới có hiệu lực trên các node trong giới hạn đồng bộ đã định |
| Lịch sử Responses của người khác | Không đọc, nối hoặc xóa được; giữ các kiểm thử owner scope hiện có |

Sau khi thực sự phát triển, chạy test liên quan, lint, build/pack theo workflow repo; kiểm thử Docker/UI/provider thật là bước riêng. Quy tắc cục bộ yêu cầu xác nhận đích và gói trước khi cài feature mới vào Docker.

**Mốc phát triển đầu tiên đề xuất:** gom F1, F2, F3, F4 thành phần “chính sách model và kế toán quota”; xử lý F5 nếu dùng HA; chuẩn hóa F6 cùng kiểm thử SDK; hoàn thiện F7 và chi tiết request để người vận hành kiểm chứng các thay đổi ngay trong UI.
