# Kết quả triển khai và đo thực tế — 09/12/2026

Đã cài và bật **plugin-table-render-optimizer 0.1.0** trên stack **nocobase-portal**, NocoBase **2.2.52**, cả **app1 và app2**. Hai node đã rolling restart và đều `healthy`. Không sửa core, cấu hình ACL, cache hay danh sách plugin khác.

## Kết quả chuyển trang

Đo trên NocoBase Docker thật, qua `http://localhost:13000`, với collection kiểm thử riêng chứa **1.000 record × 20 field text**, dùng TableBlockModel, DisplayTextFieldModel và API thật. Bảng bật quick edit. Số dưới đây là median của **6 lần chuyển qua lại trang 1/2**, tính từ click đến khi dữ liệu đúng xuất hiện và qua hai `requestAnimationFrame`.

| Đường dẫn | Record/trang | Trước | Sau | Thay đổi |
|---|---:|---:|---:|---:|
| `/v/admin/...` | 20 | 860 ms | 910 ms | Chậm hơn 5,9% |
| `/admin/...` | 20 | 787 ms | 713 ms | Giảm 9,3% |
| `/v/admin/...` | 100 | 3.814 ms | 715 ms | **Giảm 81,2%** |
| `/admin/...` | 100 | 3.577 ms | 741 ms | **Giảm 79,3%** |
| `/v/admin/...` | 200 | 7.674 ms | 736 ms | **Giảm 90,4%** |
| `/admin/...` | 200 | 7.243 ms | 776 ms | **Giảm 89,3%** |

Ở 100–200 record, số dòng DOM giảm từ 100/200 xuống **18**. Với 200 record trên `/v`, tổng DOM của trang giảm từ khoảng **39.295 xuống 4.445 node**. Với 20 record, lợi ích chưa ổn định; có thể chọn **Native** cho các bảng nhỏ nếu cần giữ hành vi hiển thị nguyên bản.

## API và thời gian xử lý ở client

Resource Timing của trình duyệt trên `/v`, cùng 6 mẫu chuyển trang:

| Record/trang | API trước → sau | Sau khi nhận response → hiển thị, trước → sau |
|---:|---:|---:|
| 20 | 78 → 82 ms | 555 → 641 ms |
| 100 | 97 → 71 ms | 2.777 → 502 ms |
| 200 | 99 → 78 ms | 5.718 → 496 ms |

API vẫn ở mức vài chục đến khoảng 100 ms. Phần lớn cải thiện đến từ giảm công việc ở client, gồm cả xử lý trước khi gửi request và sau khi nhận response. Đây không phải bằng chứng tối ưu SQL hay ACL server. Thời gian sau response gồm cập nhật resource, FlowEngine, React, layout và chờ frame, không phải riêng React render duration.

Baseline `/admin` bị đầy buffer Resource Timing mặc định nên không có số API/render tách riêng; giá trị `null` trong dữ liệu thô là **thiếu phép đo, không phải 0 ms**. Script đã tăng buffer lên 10.000 entry cho lượt sau. Thời gian chuyển trang tổng vẫn được đo đầy đủ ở cả hai lượt.

## Load page

Median của **2 lượt reload đã có cache trình duyệt**, từ navigation start đến dữ liệu đầu tiên và hai frame:

| Đường dẫn | Record/trang | Trước | Sau |
|---|---:|---:|---:|
| `/v/admin/...` | 100 | 5,12 s | 1,97 s |
| `/admin/...` | 100 | 5,74 s | 2,48 s |
| `/v/admin/...` | 200 | 8,87 s | 2,15 s |
| `/admin/...` | 200 | 10,20 s | 2,43 s |

Mỗi cấu hình còn có một lượt cold browser cache trong dữ liệu thô. Số mẫu load page nhỏ, chưa dùng để kết luận p95 hay SLA. Plugin này không lazy-load các plugin khác; thời gian bootstrap và tải metadata vẫn còn.

## Kiểm thử chức năng và triển khai

- Pin request qua cấu hình upstream kiểm thử sẵn có của nginx tới từng node; cả **4 tổ hợp app1/app2 × `/v`/`/admin`** đều tải bundle thành công và pass: virtual table, chọn/bỏ chọn dòng, refresh API, quick edit Submit, kiểm tra giá trị bằng API, reload xác nhận persistence, mở action popup OCR của trang có sẵn. Giá trị thử chỉ được ghi vào collection QA.
- Lưu cấu hình **Native/Optimized**, mở lại trang trên cả hai đường dẫn: Native mount 100 dòng, Optimized mount 18 dòng. UID và `use: TableBlockModel` được giữ nguyên.
- Bật **UI Editor** bằng UI: tự chuyển về native; tắt editor: quay lại virtual. Pass trên cả hai đường dẫn.
- Backend trên cả hai node: phiên đăng nhập đọc được dữ liệu; request không có token nhận **401**. Không mô phỏng đầy đủ các role hạn chế quyền field/row trong đợt này.
- Không ghi nhận page exception hay console error mới liên quan plugin trong các lượt đo sau. `/v` có 404 `favicon_no_exist.ico` từ trước khi cài.
- Plugin được thêm bằng `pm add`, tạo symlink package trên app2 tới volume chung, rồi `pm enable`. Restart app1 trước, chờ healthy và kiểm tra registry; sau đó restart app2. Cả hai node resolve package trong `/app/nocobase/storage/plugins/plugin-table-render-optimizer`, version 0.1.0, và có cùng hash cho từng bundle client.
- SHA-256 archive đã đối chiếu trên cả hai node: `68c4ab54a061c2fb86e9f1789e4b1ee29c5e4bea4b822e4944a90b0f2c7af5c4`.
- Đã xóa collection QA, 1.000 record, route và cây model kiểm thử; đọc lại xác nhận không còn collection, route hoặc table model. Dữ liệu nghiệp vụ được giữ nguyên.

## Các vấn đề nền còn tồn tại

Trong log trước cài đặt đã có lỗi DNS `es-report-mock-cluster`, workflow execution trỏ tới workflow không còn tồn tại và PostgreSQL hết connection slot. Sau khi hai node ổn định, mẫu log kiểm tra vẫn có lỗi workflow cũ trên cả hai node. Vì vậy không thể báo cáo rằng toàn bộ log stack sạch lỗi; không thấy lỗi được quy cho plugin optimizer trong các kiểm tra này.

Lệnh CLI `pm --help` trong bước khảo sát đã đưa app1 vào maintenance với `commander.helpDisplayed`. Đã phục hồi bằng restart riêng app1, chờ healthy **trước baseline**; app2 tiếp tục phục vụ. Không dùng `down -v`.

Ưu tiên xử lý tiếp nếu cần giảm độ trễ toàn ứng dụng: nguồn dữ liệu lỗi/DNS, workflow execution treo, ngân sách connection pool tổng giữa các node/data source, sau đó tải metadata và plugin bootstrap. Các phần đó nằm ngoài thay đổi renderer này.

## Giới hạn và tái hiện

Đây là benchmark workload QA chạy trên host thật, không phải dữ liệu nghiệp vụ có relation/JS field phức tạp. Trang OCR hiện có 3 record được dùng để kiểm tra tương thích popup, không dùng để suy ra mức tăng tốc cho bảng lớn. `/admin` ở đây chứa **bảng FlowEngine v2 trong shell legacy**, không phải bảng SchemaComponent v1.

Headless Chrome, context độc lập, viewport 1440×1000, cùng máy, tài khoản, schema và dữ liệu trước/sau. Không throttle CPU/network; có workload nền của stack và restart giữa hai lượt. Đây là đo tuần tự trước/sau, không phải thử nghiệm A/B ngẫu nhiên hay kiểm chứng tải nhiều người dùng. Tree, drag, relation/JS field, nhiều role và memory dài hạn đã có một phần kiểm thử local nhưng chưa được chứng nhận đầy đủ trên host bằng workload này.

Các script `host-fixture.cjs`, `host-benchmark.cjs`, `host-smoke.cjs`, `host-modes.cjs`, `host-editor.cjs` nằm trong `../scripts/`. Chúng dùng phiên CLI trong `~/.nocobase/config.json`, không in token, không dùng profile Chrome cá nhân và đóng browser trong `finally`. Journal fixture bảo vệ việc tạo trùng; không chạy lại seed nếu chưa kiểm tra journal. Lượt sau phải lấy baseline trước khi bật plugin hoặc chọn Native cho đúng bảng QA. Không tắt plugin toàn stack chỉ để tái đo khi đang có người dùng.

Chọn **Table rendering → Native** để rollback từng block. Nếu cần rollback toàn bộ, disable plugin, rolling restart từng node và reload client; không cần migration dữ liệu.

## Bằng chứng

- [Dữ liệu trước](host-before.json), [dữ liệu sau](host-after.json), [deployment, hash, health và tổng hợp](host-deployment.json).
- [Kiểm thử 4 tổ hợp](host-smoke.json), [cấu hình renderer](host-modes.json), [UI Editor](host-editor.json), [journal đã dọn fixture](host-fixture.json).
- [Ảnh bảng thực tế](host-table.png), [kiểm thử local trước triển khai](validation.vi.md), [hướng dẫn plugin](../README.md).
