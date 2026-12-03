# Sửa readiness app1/app2 — 03/12/2026

Đã cài `plugin-cluster-manager@1.5.1` trên `nocobase-portal-app1-1` và `nocobase-portal-app2-1`, NocoBase 2.2.52. Không sửa core, base plugin hoặc điều kiện healthcheck Docker.

## Nguyên nhân và thay đổi

Readiness cũ dùng `!ctx.app.maintainingMessage`. Core giữ lại chuỗi `Loading data sources...` sau khi command đã kết thúc, nên tất cả dependency checks thành công nhưng endpoint vẫn trả 503.

Plugin nay đọc trạng thái command qua `getMaintaining()`, kết hợp `stopped` và `await isStarted()`. Chỉ bỏ qua thông báo cũ khi command kết thúc không lỗi; command đang chạy, command lỗi, ứng dụng chưa start hoặc đã stop vẫn trả 503. Các checks database, cache, Redis, Pub/Sub, queue, lock và Worker ID vẫn chạy. Chi tiết lỗi vẫn chỉ dành cho caller đã xác thực.

## Kiểm chứng và gói triển khai

- 16 test trong `src/server/__tests__/health.test.ts` pass: thông báo cũ, trạng thái command, lỗi command, start/stop, lỗi từng dependency và giới hạn chi tiết công khai.
- ESLint `--fix`, kiểm tra TypeScript tập trung vào hai file nguồn/test và build plugin đều pass.
- Gói `plugin-cluster-manager-1.5.1.tgz` SHA256: `bbedf87cf947e819300eb841d4d6d4eec7f3495be3e20e6dfa53359a163dc3bb`.
- Gói được dựng từ bản 1.5.0 đang triển khai, chỉ thay `package.json`, `src/server/actions/health.ts`, `dist/server/actions/health.js` và thêm test. Hash comparison xác nhận 1.853 file còn lại không đổi; không mang các thay đổi khác trong workspace lên production.
- Artifact inspector: không lỗi/cảnh báo, có client v1/v2, server, locales và externalVersion.
- Backup: `/app/nocobase/storage/backups/cluster-readiness-20261203/plugin-cluster-manager-before`.

Đã restart rolling, chờ app1 sẵn sàng rồi mới restart app2. Trong startup, HTTP gateway vẫn trả 503 `APP_COMMANDING`; sau startup, readiness/liveness/`app:getInfo` đều trả 200 và Docker health là `healthy`. Bản sửa không ép readiness thành 200 trong lúc ứng dụng chưa sẵn sàng.

Snapshot UTC `2026-12-02T19:47:03.723Z`: cả hai node có `status: ready`, `maintaining: null`, `failed: []`, không OOM. Các lần restart ngoài lượt rolling ban đầu làm gián đoạn một lượt LLM; không có bằng chứng xác định nguồn restart. Xem bằng chứng cuối phiên và thử LLM thật trong [báo cáo Code Mode](../../plugin-agent-orchestrator/docs/code-mode-real-llm-validation-2026-12-03.vi.md).

Kiểm tra lại UTC `2026-12-02T20:17:11.419Z`, sau thử LLM và dọn fixture: cả hai node vẫn readiness/liveness/`app:getInfo` HTTP 200, Docker healthy, Cluster Manager 1.5.1. Sandbox runner 0.4.0 và engine healthy. LLM có các lỗi riêng về sinh code/đáp án và upstream credential/availability; không coi đó là readiness của hai app còn lỗi.

Docker healthcheck hiện gọi `app:getInfo`; vì vậy kiểm tra lần này gọi riêng readiness và liveness, không suy ra readiness từ nhãn Docker `healthy`.

## Cập nhật gộp vào gói `1.5.1` đầy đủ (03–04/12/2026)

Bản vá `readiness` ở trên là bản trung gian đầu tiên của `1.5.1`; sau đó gói `plugin-cluster-manager-1.5.1.tgz` đã gộp đầy đủ đợt sửa lỗi HA (lọc `docker.sock`, `tasks:cancel`/`retry`, `acl-cache` đa Redis DB, cô lập reader Redis Streams, thứ tự `idempotencyMiddleware`, `workerTemplate` API/UI, rolling restart bất đồng bộ qua `probeUrl` và hot-reload/deploy `.tgz` qua đĩa tạm) và được triển khai, kiểm chứng lại E2E API + UI trên `nocobase-portal-app1-1` và `nocobase-portal-app2-1`.
