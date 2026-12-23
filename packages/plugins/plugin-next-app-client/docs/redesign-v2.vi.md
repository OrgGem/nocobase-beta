# Next App Client: phân tích và thiết kế lại

Mục tiêu: xây nhiều ứng dụng nằm ngoài `/admin`, có trải nghiệm và bộ block giống desktop client.

Cơ sở: đọc mã ở checkout này (core 2.2.57). Instance Docker local đang chạy 2.2.52, đã bật `@nocobase/plugin-ui-layout`, chưa bật plugin này. Layout tùy biến đã thử trên giao diện ở giai đoạn 0 (mục 6). Chưa chạy test tự động.

## 1. Kết luận

**Không nên viết thêm một desktop client thứ hai.** NocoBase 2.x đã cho phép đăng ký thêm "desktop client" ở đường dẫn bất kỳ: mỗi bản ghi `uiLayouts` kiểu `desktop` được render bằng chính `AdminLayoutModel` của `/admin`, có cây route riêng và quyền riêng.

Plugin nên trở thành lớp **quản lý ứng dụng** mỏng trên cơ chế đó. Phần lớn mã hiện tại được xóa.

Lưu ý: NocoBase còn có `@nocobase/plugin-multi-portal` không nằm trong bản OSS (mã core có tham chiếu `multiPortals`, test preset khẳng định không kèm theo). Nhiều khả năng là bản thương mại và giải đúng bài toán này. Nếu bạn có license, hãy cân nhắc dùng nó trước khi tự làm.

## 2. Hiện trạng plugin

Plugin có hai lane (v1 khoảng 2.200 dòng, v2 khoảng 1.400 dòng) cùng đăng ký `/hub/:appPath`, cộng hai collection `nextAppConfig`, `nextAppRoutes` chạy song song với `desktopRoutes`.

| # | Vấn đề | Bằng chứng | Hệ quả |
| --- | --- | --- | --- |
| 1 | App không có trang riêng, chỉ chọn lại trang đã tạo ở Desktop | `src/client-v2/NextAppRoutesManager.tsx:204` | Không xây được app độc lập |
| 2 | Người dùng cần quyền ở **cả** route Hub và route Desktop | `src/server/projectRoutes.ts:31` | Muốn thấy trang trong app thì cũng thấy nó ở `/admin` |
| 3 | **Cấp dư quyền**: chọn một trang con, client gửi kèm id group cha, server mở rộng thành mọi con của group | `src/client-v2/routes.ts` (`permissionIds`), `src/server/plugin.ts:371-376` | Role nhận quyền cả các trang anh em |
| 4 | Shell v2 tự viết (header + sider), không có UI Editor, thêm menu, kéo thả, topbar | `src/client-v2/NextAppRuntime.tsx:109` | Không giống desktop client |
| 5 | Thay `routeRepository` bằng bản chỉ đọc, thiếu `createRoute`, `updateRoute`, `moveRoute`, `activateLayout` | `src/client-v2/HubRouteRepository.ts`, `createHubEngine.ts` | Thao tác menu/tab trong block không hoạt động |
| 6 | Trang legacy trong app v2 bị đẩy sang lane v1 | `NextAppRuntime.tsx` (nhánh `legacy`) | Trải nghiệm đứt đoạn |
| 7 | `nextAppConfig:list` mở cho mọi user đăng nhập | `src/server/plugin.ts:89` | Lộ danh sách app |
| 8 | ACL snippet `pm.nextApp`, `ui.nextApp` lệch quy ước `pm.plugin-<name>` | `src/server/plugin.ts:62,73` | Khó quản trị |

Lỗi số 3 cần sửa ngay nếu có môi trường nào đang dùng plugin, dù có làm lại hay không.

## 3. Những gì core cho sẵn

Một layout `desktop` tùy biến dùng lại nguyên `AdminLayoutModel`, nên có:

- Toàn bộ block, field, action, flow của desktop (table, form, details, filter, kanban, chart và block của plugin khác).
- UI Editor, thêm và kéo thả menu, group, link, trang, tab.
- Popup, drawer, deep link `view/*`, giữ trạng thái trang, thu gọn trên màn hình hẹp.
- Cây route riêng theo layout: `desktopRoutes` ↔ `uiLayouts` (M2M), `RouteRepository` cache theo layout, server lọc `listAccessible` theo `layout`.
- Đăng ký tự động: `plugin-ui-layout` đọc `uiLayouts:listEnabled` khi client khởi động.

## 4. Khoảng trống của core với layout tùy biến

| Khoảng trống | Vị trí trong core | Xử lý |
| --- | --- | --- |
| Không có menu tạo layout (`UiLayoutsPage` tồn tại nhưng không được đăng ký) | `plugin-ui-layout/src/client-v2/plugin.tsx` | **Plugin làm** |
| Màn phân quyền role chỉ có Desktop (`/admin`) và Mobile | `LayoutAwareDesktopRoutesPermissionsTab.tsx:474-487` | **Plugin làm** |
| **Tab thêm trong app bị gán vào layout `/admin`** nên biến mất khỏi app | `PageTabModel.tsx:341-348` gọi `desktopRoutes:updateOrCreate` không kèm `layout`; server mặc định `admin-layout-model` | **Plugin làm** (mục 5.3) |
| Xóa layout chỉ xóa liên kết, route thành mồ côi | `collections/desktopRoutes.ts` (CASCADE trên bảng nối) | **Plugin làm** |
| Trang quản lý route chỉ có desktop và mobile | `pages/RoutesPage.tsx:108` | Dùng UI Editor trong app |
| Sau đăng nhập mặc định về `/admin` | `nocobase-buildin-plugin/index.tsx:323` | Giai đoạn 3 |
| Trang legacy (v1) trả 404 | `LayoutContentRoute.tsx:32` | Chấp nhận, chỉ dùng trang modern |
| Nút AI employee chỉ hiện dưới `/admin` | `plugin-ai/.../ChatButton.tsx:77` | Hạn chế, không vá core |
| Link Settings, Workflow tasks gắn cứng `/admin` | `TopbarActionModel.tsx:187`, `plugin-workflow/src/client-v2/constants.ts:35-41` | Hạn chế, người dùng app bị đưa ra ngoài app |
| Logo và tiêu đề lấy chung từ system settings | layout admin | Giai đoạn 3 |

Hai điểm cần hiểu đúng:

- **Tách app ở mức menu/route, không ở mức dữ liệu.** ACL collection vẫn theo role cho toàn hệ thống. Cần tách dữ liệu thì cấu hình ACL/scope hoặc dùng sub-app.
- Role có `allowNewMenu` (mặc định `admin`, `member`) tự nhận quyền trang mới của mọi app. Role khách ngoài nên tắt.

## 5. Thiết kế mới

### 5.1 Kiến trúc

```
Settings > Next Apps (plugin)          Roles > tab "App routes" (plugin)
        │ nextApps:*                           │ roles.desktopRoutes:add/remove
        ▼                                      ▼
   uiLayouts (core) ◄──── M2M ────► desktopRoutes (core) ──► flowModels (core)
        │ uiLayouts:listEnabled
        ▼
   plugin-ui-layout.registerLayout() ──► AdminLayoutModel | MobileLayoutModel tại /v/hub/<slug>
```

### 5.2 Dữ liệu

Không thêm collection. Mỗi app là một bản ghi `uiLayouts`:

| Trường | Giá trị |
| --- | --- |
| `uid` | `next-app-<slug>` (tiền tố đánh dấu bản ghi do plugin quản lý) |
| `routeName` | `hub-<slug>` (không chứa dấu chấm) |
| `routePath` | `/hub/<slug>`, giữ URL cũ |
| `layoutType` | `desktop` hoặc `mobile` |
| `title`, `enabled`, `authCheck` | do người quản trị đặt, `authCheck` cố định `true` ở giai đoạn đầu |

Giữ `layoutType` chuẩn để `plugin-ui-layout` và API flow surfaces hiểu được. Khi cần logo, tiêu đề, trang đích riêng thì mới thêm collection phụ.

Client hiện đại chạy dưới `/v/`, nên URL thực tế là `/v/hub/<slug>`.

### 5.3 Server

- Resource `nextApps`: `list`, `create`, `update`, `destroy`. Chỉ thao tác bản ghi `uid` bắt đầu bằng `next-app-`, nên không thể đụng layout `admin`/`mobile`.
- Kiểm tra slug: `^[a-z0-9]([a-z0-9-]*[a-z0-9])?$`, không trùng, không dùng từ dành riêng. Slug không đổi sau khi tạo.
- `destroy`: trong một transaction, xóa các route chỉ thuộc layout đó rồi xóa layout.
- ACL: một snippet `pm.plugin-next-app-client` chứa `nextApps:*`. Không cấp `loggedIn` cho action nào.
- Vá lỗi tab: pre-action cho `desktopRoutes:updateOrCreate`, chạy trước handler của `plugin-ui-layout`. Khi request không có `layout` mà route cha thuộc một layout `next-app-`, gán `layout` theo route cha.
- Khai báo phụ thuộc `@nocobase/plugin-ui-layout`; báo lỗi rõ nếu chưa bật.

### 5.4 Client (chỉ lane v2)

- Trang Settings: bảng app, tạo, sửa, bật/tắt, xóa, mở app. Nhắc tải lại trang sau khi lưu vì layout đăng ký lúc khởi động.
- Tab trong Roles: chọn app, xem cây route bằng `desktopRoutes:listRolePermissionTargets?layout=<uid>`, cấp/thu bằng `roles.desktopRoutes:add` và `:remove`. **Không dùng `:set`** vì sẽ ghi đè quyền của mọi layout khác.
- Redirect `/next-app/*` → `/hub/*`.
- Không còn layout model, route repository hay engine tự viết.

Ước tính còn khoảng 5 file mã nguồn chính thay cho hơn 25.

### 5.5 Xóa

Toàn bộ `src/client/`, `client.js`, `client.d.ts`, `NextAppRuntime.tsx`, `HubRouteRepository.ts`, `createHubEngine.ts`, `NextAppRoutesManager.tsx`, `routes.ts`, `projectRoutes.ts`, các action `nextAppRoutes:*`.

### 5.6 Chuyển dữ liệu cũ

Chỉ cần nếu có môi trường đang dùng plugin (local thì không).

1. Mỗi `nextAppConfig` → một `uiLayouts`.
2. Cây `nextAppRoutes` → `desktopRoutes` gắn với layout mới. Group và link sao chép thẳng.
3. Trang trỏ tới trang Desktop: **nhân bản** flow model sang `schemaUid` mới. Dùng chung sẽ vi phạm việc tách quyền và `schemaUid` phải là duy nhất theo route.
4. Trang legacy: ghi vào log để tạo lại thủ công.
5. `rolesNextAppRoutes` → `rolesDesktopRoutes`. Rà lại quyền vì lỗi số 3 có thể đã cấp dư.

Giữ định nghĩa collection cũ thêm một phiên bản rồi mới bỏ. Đây là thay đổi phá vỡ, nên phát hành `2.0.0`.

## 6. Lộ trình

| Giai đoạn | Nội dung | Điều kiện đạt |
| --- | --- | --- |
| 0. Kiểm chứng | Tạo thủ công một `uiLayouts` `/hub/demo` trên Docker local, chưa viết mã | Bật UI Editor, tạo group/trang/tab, thêm table và form, popup, refresh deep link; menu `/admin` không đổi; user không có quyền bị chặn |
| 1. Lõi | Resource `nextApps`, trang Settings, tab phân quyền, ACL, test server | Tạo app từ UI, hai app tách menu, xóa app không để lại route mồ côi |
| 2. Dọn dẹp | Xóa lane v1 và runtime tự viết, migration nếu cần | Build, pack, cài lên Docker chạy được |
| 3. Trải nghiệm | Trang đích sau đăng nhập theo role, logo/tiêu đề theo app (`layoutType` riêng + model kế thừa `AdminLayoutModel`), layout công khai | Làm theo nhu cầu thực tế |

Giai đoạn 0 quyết định toàn bộ thiết kế: nếu 2.2.52 còn lỗi với layout tùy biến thì biết ngay trước khi viết mã.

### Kết quả giai đoạn 0 (instance local 2.2.52)

Cách thử: Playwright headless với phiên CLI (role `admin`), trên bản ghi `uiLayouts` `next-app-demo` tại `/hub/demo`.

| Hạng mục | Kết quả |
| --- | --- |
| Layout desktop, UI Editor | Đạt |
| Tạo group, trang qua giao diện | Đạt |
| Block Table trên Users, thêm cột, action "Add new" | Đạt. Menu "Add block" có cả block của custom plugin |
| Popup chứa form "Add new", tải lại đúng link popup | Đạt. Chưa bấm gửi form |
| Menu `/admin` | Không đổi (13 route như trước) |
| Tab thứ hai | **Lỗi**: hiện ngay sau khi tạo, tải lại thì mất; mở link tab ra trang trống (xem mục 4) |
| User không có quyền bị chặn | **Chưa thử**: token CLI bỏ qua header `X-Role`, cần một tài khoản riêng |

Ghi nhận thêm:

- Route mới của app được cấp tự động cho `admin` và `member` (`allowNewMenu`), nên mọi member thấy menu app ngay. Trang Settings của plugin cần nói rõ điều này khi tạo app.
- `uiLayouts:list` và `create` trả 403 với role `admin`, chỉ `root` làm được. Plugin bắt buộc có resource và snippet riêng như mục 5.3.
- Lỗi 404 duy nhất trên console là `favicon_no_exist.ico`, không liên quan.

Kết luận: hướng thiết kế dùng được, với điều kiện plugin vá lỗi tab. Dữ liệu thử (layout, trang "Demo orders", group "Demo group", tab "Demo tab 2") còn nguyên trên instance local.

### Kết quả giai đoạn 2

- Đã xóa lane v1, runtime v2 tự viết, `projectRoutes.ts`, các action và hook `nextAppRoutes`, snippet `pm.nextApp`/`ui.nextApp`.
- **Khác với mục 5.5:** vẫn giữ `client.js` và một `src/client/` tối thiểu. Server khai báo URL client cũ cho mọi plugin đang bật (`plugin-manager/options/resource.ts`) và client cũ nạp tất cả một lượt, nên thiếu file sẽ làm hỏng cả giao diện cũ. Stub này chỉ chuyển `/hub/*`, `/next-app/*` sang client `/v/`.
- Không viết migration (mục 5.6): chưa biết có môi trường nào dùng dữ liệu cũ. Collection cũ được giữ nguyên nên vẫn chuyển được sau.

## 7. Cần bạn quyết định

1. Có license `plugin-multi-portal` không?
2. Có môi trường nào đang dùng dữ liệu `nextAppRoutes` cần chuyển không?
3. Người dùng app có cần Workflow tasks và AI employee ngay trong app không? Nếu có, hai hạn chế ở mục 4 cần thay đổi ở core hoặc trang riêng do plugin cung cấp.
