# Kết quả kiểm tra local — 0.1.0

Ngày kiểm tra: 09/12/2026. Source NocoBase 2.2.57, Ant Design 5.24.2, React 18, Chrome headless. Chỉ thay đổi custom plugin; không cài gói vào Docker, không sửa core hoặc dữ liệu người dùng.

## Kiểm tra đã hoàn thành

- 18 test plugin: registry và schema cũ, cấu hình/native/designer, identity và tree traversal, cập nhật đúng record sau sort/page, ACL metadata, chặn quick edit khi không có quyền, giữ field options, một refresh cho mỗi lần đổi trang/sort, move thành công/thất bại, selection/expand và vòng đời ResizeObserver.
- 56 test table của core, thuộc 13 file, đều pass.
- TypeScript kiểm tra source, test và browser fixture của plugin bằng public exports thật của checkout; không tính lỗi trong file upstream vào kết quả plugin.
- ESLint sửa và kiểm tra source, test, shims và script; không còn lỗi hoặc warning lint.
- Build cả hai entry `client`/`client-v2`, server, locale và `externalVersion`.
- Headless Chrome kiểm tra virtual DOM, tree expand, selection, editor còn tồn tại khi hàng bị unmount, kéo chuột và kéo bàn phím qua nhiều vùng virtual. Không có lỗi console/page trong fixture.

Test core có một số cảnh báo sẵn có từ antd-mobile, thiếu action trong fixture và React `act`; các test vẫn pass. Cảnh báo registry ghi đè `TableBlockModel` là hành vi chủ động của plugin. Declaration shim trỏ tới `src` được đóng gói; không quảng bá rằng build `--no-dts` đã sinh declaration mới.

## Benchmark renderer

So sánh cùng một bề mặt AntD Table với cell giả lập, bật/tắt virtual. Mỗi trường hợp có 20 cột, 5 lần làm nóng và 20 lần cập nhật đo. Thời gian hiển thị là proxy qua hai `requestAnimationFrame`; React Profiler ghi `actualDuration` riêng. Không phải benchmark đầy đủ renderer native NocoBase, FlowEngine field/action hoặc API.

| Số hàng | Median không virtual | Median virtual | Giảm | Hàng đang mount khi virtual |
|---:|---:|---:|---:|---:|
| 20 | 33,9 ms | 33,2 ms | 2% | 17 |
| 50 | 47,6 ms | 33,6 ms | 29% | 17 |
| 100 | 84,3 ms | 33,9 ms | 60% | 17 |
| 500 | 401,4 ms | 40,2 ms | 90% | 17 |
| 1.000 | 831,0 ms | 36,5 ms | 96% | 17 |

Ở 1.000 hàng, median React render giảm từ 434,8 xuống 28,2 ms; p95 thời gian hiển thị giảm từ 950,6 xuống 48,0 ms. Fixture virtual không ghi nhận long task trong các mẫu đo. Kiểm tra heap sau forced GC và listener qua 50 lần cập nhật tiếp theo đạt ngưỡng giới hạn của script; kết luận này không bao gồm cache/fork của core.

Dữ liệu thô, phiên bản Chrome và số liệu bộ nhớ: [browser-results.json](browser-results.json). Lệnh tái hiện có trong [README](../README.md).

## Tương thích và phần còn phải kiểm chứng

Host Docker hiện tại là 2.2.52. Các file hợp đồng được dùng — TableBlockModel, TableColumnModel, QuickEditFormModel, PluginManager và FlowEngine registry — không khác giữa revision 2.2.52 `68de086c18dc59726026bd4a9f1b002ef392c22d^` và checkout 2.2.57. Dải phiên bản của gói ứng viên là 2.2.52–2.2.57; đây là kiểm chứng source, chưa phải chứng nhận runtime trên Docker.

**Cập nhật 09/12/2026:** Đã được người dùng xác nhận và đã cài/enable 0.1.0 trên `nocobase-portal` app1/app2, rolling restart, kiểm thử cả `/v` và `/admin`. Xem [báo cáo triển khai thực tế](deployment.vi.md) cho benchmark host, các thao tác đã pass và các giới hạn còn lại. Các số benchmark renderer phía trên vẫn chỉ là fixture local; không dùng thay cho số liệu host.

Rollback: chọn `Native` cho một block hoặc tắt plugin rồi reload. Không cần migration ngược.
