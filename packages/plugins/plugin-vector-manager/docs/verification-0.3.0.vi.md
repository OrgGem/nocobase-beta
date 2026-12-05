# Nghiệm thu Vector Manager 0.3.0 → 0.3.2 — 05/12/2026

## 1. Phạm vi & các phiên bản đã xác minh

- **Plugin:** `plugin-vector-manager@0.3.2` (`client` v1, `client-v2`, `server`) trên **NocoBase 2.2.52** (2 node HA `nocobase-portal-app1-1`, `nocobase-portal-app2-1` chạy thuần `compose.ha.yml` gốc không override env, phía sau `nocobase-portal-nginx-1`).
- **Vector collector:**
  - `timberio/vector:0.62.0-debian` (`sha256:6266b1d35c844918ff1c48ea2ec4f57c2b0664c46f3e17fc2418d5dda1692068`)
  - `ghcr.io/vectordotdev/vector:0.63.0-debian` (đang chạy thực tế trên `nocobase-vector`)
- **Trạng thái companion cũ & biến môi trường:** `nocobase-vector-controller-1`, `nocobase-vector-docker-reader-1` và `nocobase-vector-db-1` đã **dừng hoàn toàn**; loại bỏ toàn bộ check biến env Docker `VECTOR_*` trên container NocoBase (`VECTOR_ALLOWED_ORIGINS`, `VECTOR_MANAGER_ENCRYPTION_KEY`, `nocobase.override.yml`), tự động khởi tạo 4 biến `VECTOR_API_URL`, `VECTOR_METRICS_URL`, `VECTOR_RETENTION_DAYS`, `VECTOR_INGEST_TOKEN` (`secret`) trong NocoBase **`Variables and secrets`** (`@nocobase/plugin-environment-variables`, tham chiếu `{{$env.*}}`) ngay khi cài/bật/khởi động plugin mà không ghi đè biến đã có.

## 2. Kết quả kiểm thử local & cô lập (Isolated PostgreSQL 16 + Vector 0.62.0 & 0.63.0)

- **Unit / Integration test tuần tự:** 6/6 suite pass (**19/19 test**): `connection.test.ts` (8 — gồm tự khởi tạo 4 biến `$env` an toàn đa node HA, đồng bộ `Variables and secrets` & giải tham chiếu `{{$env.*}}`), `plugin.test.ts` (3 — gồm `install`/`afterEnable` auto-seed & HTTP server NDJSON thật), `ingest-and-store.test.ts` (3), `dashboard.test.tsx` (2), `Configuration.test.tsx` (2), `registration.test.ts` (1).
- **TypeScript & Lint & Artifact:** `scripts/typecheck.mjs` pass (25 file), `yarn eslint --fix` 0 lỗi, `inspect_plugin.py --artifacts --archive plugin-vector-manager-0.3.2.tgz` đạt `success: true`, `errors: []`, `warnings: []`.
- **Kiểm thử stack cô lập & đo tải đại diện (PostgreSQL 16 + disk buffer outage `503`):**

| Phiên bản Vector | Health & Metrics | Phục hồi khi NocoBase trả `503` (150 sự kiện trong disk buffer) | Tốc độ ingest (burst 1.000 sự kiện) | Backlog sau xả | Độ trễ tra cứu `logs` | Mức tăng dung lượng |
| --- | --- | --- | --- | --- | --- | --- |
| `0.62.0-debian` | Healthy, 14 metrics | Đủ `151/151`, 0 trùng | `855 events/s` (`1.170 ms`) | `0` | `6.99 ms` | `819 B/event` (`~800 KiB / 1.000 log`) |
| `0.63.0-debian` | Healthy, 14 metrics | Đủ `151/151`, 0 trùng | `1.082 events/s` (`924 ms`) | `0` | `3.74 ms` | `877 B/event` (`~856 KiB / 1.000 log`) |

## 3. Kết quả sao lưu, chuyển đổi & đối chiếu dữ liệu thực tế (`0.2.0 → 0.3.0`)

- **Bản sao lưu trước cutover:** lưu tại `C:/Users/Gem/nocobase-portal/backup-vector-manager-0.3.0-cutover` (ngoài Git vì chứa dữ liệu thực tế); giữ nguyên các Docker volume `nocobase-vector_logs-db`, `nocobase-vector_vector-config` và bảo toàn `nocobase-vector_vector-buffer` cho container `nocobase-vector` độc lập.
- **Đối chiếu sau nhập (`reconciliation-report.json`):**
  - `sourceLogCount`: **136.144** → `targetLogCountInWindow`: **136.145** (khớp 100% cửa sổ `2026-12-03T15:41:34.204Z` → `2026-12-05T02:41:36.642Z` + 1 sự kiện precheck).
  - `sampleExpected / sampleMatched`: **50 / 50** mã `eventId` mẫu khớp tuyệt đối.
  - `sourceRevisionCount / targetConfigCount`: **5 / 5** (giữ nguyên trạng thái triển khai cũ `applied`, tách biệt với phiên bản mới `saved`).
  - `sourceAuditCount / targetAuditCount`: **15 / 15**; `passed: true`.

## 4. Nghiệm thu thực tế trên `nocobase-portal` (khi `controller` & `docker-reader` đã dừng)

- **Backend HTTP API & NocoBase `Variables and secrets` trên cả 2 node (`app1` & `app2`):**
  - **Tự động khởi tạo biến khi cài/khởi động (`0.3.2`):** Đã thử xóa `VECTOR_API_URL`, `VECTOR_METRICS_URL`, `VECTOR_INGEST_TOKEN` và đặt trước `VECTOR_RETENTION_DAYS=14`; ngay khi `app1`/`app2` khởi động bằng `compose.ha.yml` gốc, plugin tự động tạo lại đủ 3 biến thiếu (`http://vector:8686/health`, `http://vector:9598/metrics`, secret `VECTOR_INGEST_TOKEN` mã hóa `aesEncryptor`) và giữ nguyên `VECTOR_RETENTION_DAYS=14` không ghi đè; cả 2 node kết nối đọc health/metrics ngay lập tức trước cả khi gọi `saveConnection`.
  - **Không cần env Docker `VECTOR_*`:** cả `nocobase-portal-app1-1` và `nocobase-portal-app2-1` chạy bằng `compose.ha.yml` gốc (0 biến `VECTOR_API_URL` / `VECTOR_METRICS_URL` / `VECTOR_INGEST_TOKEN` trong `process.env` container). Khi lưu kết nối qua `vectorManager:saveConnection`, plugin tự đồng bộ sang `Variables and secrets`, trả `null` cho secret khi `environmentVariables:list`, và giải tham chiếu `{{$env.VECTOR_API_URL}}` / `{{$env.VECTOR_METRICS_URL}}` nhất quán trên cả `app1` và `app2`.
  - `overview`: cả `app1` và `app2` trả `200`, `configured: true`, `reachable: true`, `vectorHealthy: true`, `metricsAvailable: true`, không còn trường `container`/`canControl`, dung lượng chỉ tính bảng `vectorManagerLogs`.
  - **Cô lập xác thực & collection:** `POST /api/vectorManager:ingestLogs` từ chối sai token (`401`) và từ chối cả Admin JWT (`401`); `VECTOR_INGEST_TOKEN` bị từ chối (`401`) trên `logs`/`config`; truy cập trực tiếp cả 4 collection riêng trả `403` kể cả với `root`; action `vectorManager:control` đã bị thu hồi.
  - **Ma trận ACL:** role thường nhận `403`; `Viewer` (`.view`) đọc được `overview`/`logs`/`audit` và nhận `403` trên toàn bộ `config`; role cũ có `.control` giữ quyền đọc `logs` (`200`) và **không** được nâng lên `configure` (`403`).
  - **Chống trùng đa node & luồng thu thực tế:** gửi batch NDJSON vào `app1` (`inserted: 1`), gửi lại cùng batch sang `app2` (`inserted: 0`), secret bị che `[REDACTED]`, không rò token trong log container; sự kiện phát sinh thật từ `nocobase-portal` đi qua `nocobase-vector` vào DB và tra cứu thấy ngay qua `vectorManager:logs`.
  - **Vòng đời YAML:** chặn literal secret (`400`), chấp nhận `SECRET[local.vector_ingest]`, lưu bản mới trạng thái `saved`, từ chối `expectedRevision` cũ (`409`), xuất file `.yaml` thành công.
- **Trình duyệt Chrome (Playwright E2E trên cả Client v1, Client v2 & `Variables and secrets`):**
  - Bundle tĩnh `dist/client/index.js` và `dist/client-v2/index.js` trả `200`, **0** lỗi `pageerror`, **0** lỗi `console.error`, **0** lỗi API `4xx/5xx`.
  - Đường dẫn cũ `/admin/settings/vector-manager/control` tự chuyển về `/admin/settings/vector-manager/logs` (v1) và `/v/admin/settings/vector-manager/control` tự chuyển về `/v/admin/settings/vector-manager` (v2).
  - Giao diện v1 & v2 hiển thị `Healthy` / `Reachable`, bảng Prometheus metrics, drawer chi tiết log, không còn nút Start/Stop/Restart; trang Configuration hiển thị **`NocoBase variables ($env)`** + nhãn **`Saved` (`Đã lưu`)**, kiểm tra cú pháp, lưu phiên bản mới và tải xuống file `vector-r12.yaml` thành công.
  - Trang **`/admin/settings/environment` (`Variables and secrets`)** hiển thị đầy đủ các biến `VECTOR_API_URL`, `VECTOR_METRICS_URL`, `VECTOR_INGEST_TOKEN` (đã che secret) và `VECTOR_RETENTION_DAYS`.

## 5. Hướng dẫn Rollback (nếu cần quay về 0.2.0 trong thời gian giữ volume cũ)

1. Khôi phục container companion từ file lưu `compose.legacy-0.2.0.yml`:
   ```powershell
   Set-Location D:/Git/nocobase-beta-port/docker/production-ha/vector
   docker stop nocobase-vector; docker rm nocobase-vector
   docker compose -f compose.legacy-0.2.0.yml up -d db docker-reader controller vector
   ```
2. Cài lại gói `plugin-vector-manager-0.2.0.tgz` trên NocoBase (`yarn nocobase pm update`), áp lại env `0.2.0` và rolling restart `app1` rồi `app2` — hàng `main` trong `vectorManagerSettings` vẫn giữ nguyên `url` và `encryptedToken` cũ của `0.2.0`.
3. Dữ liệu log mới phát sinh trong giai đoạn chạy `0.3.0` vẫn nằm nguyên trong bảng `vectorManagerLogs` của DB NocoBase để đối chiếu khi cần.
