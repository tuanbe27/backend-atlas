const fs = require('node:fs');
const read = i => JSON.parse(fs.readFileSync('measurements/T' + i + '.json', 'utf8'));
const [image, host, trials, probes, volume, network, secrets, cache] = [1,2,3,4,5,6,7,8].map(read);
const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
const run = GITHUB_RUN_ID
  ? '[CI ' + GITHUB_RUN_ID + '](' + GITHUB_SERVER_URL + '/' + GITHUB_REPOSITORY + '/actions/runs/' + GITHUB_RUN_ID + ')'
  : 'Chạy cục bộ';
const values = (key, field) => trials.map(row => row[key][field]).join(', ');
const yes = value => value ? 'có' : 'không';

console.log(`# Lab 9 — Số đo minh hoạ

${run}. Nguồn: tám JSON trong artifact \`docker-deploy-measurements\`.
Dùng \`npm run --silent benchmark\` trong thư mục lab sau khi đặt các JSON dưới \`measurements/\`.
Docker Engine ${image.engine}, driver ${image.storage}; base Node ghim ở ADR 0001:
${image.baseBytes} byte. Dùng cùng trường Size của docker image inspect trên **một**
runner, không lấy số byte trên Codespace trừ số byte trên CI hay suy ra dung lượng
tải từ registry. Nguồn: [docker image inspect](https://docs.docker.com/reference/cli/docker/image/inspect/)
và [image store](https://docs.docker.com/engine/storage/containerd/) (đọc 14/12/2026).
Không phải benchmark production. Cùng base Linux, cùng source; thời gian bao gồm
Docker CLI, phụ thuộc cache, mạng và tải runner. Build đầu dùng \`--no-cache\`, không
ép tải lại base. Thời gian dừng tính từ khi gọi \`docker stop -t 8\` tới khi CLI trả về,
sau HTTP 102 xác nhận đơn hàng đã bắt đầu chờ 2 giây.

| Phép đo | Một stage, shell/npm | Tách stage, init + Node |
|---|---:|---:|
| T1 · Size (byte) | ${image.before} | ${image.after} (giảm ${image.percentSmaller}%) |
| T8 · Build đầu (ms) | ${cache.naiveMs} | ${cache.initialMs} |
| T8 · Đổi một file source (ms) | không đo | ${cache.sourceEditMs} |
| T3 · Dừng (ms), ${trials.length} lượt | ${values('before', 'stopMs')} | ${values('after', 'stopMs')} |
| T3 · HTTP | ${values('before', 'http')} | ${values('after', 'http')} |
| T3 · Exit | ${values('before', 'exit')} | ${values('after', 'exit')} |
| T3 · Node ghi nhận SIGTERM | ${trials.filter(t => t.before.signalReceived).length}/${trials.length} | ${trials.filter(t => t.after.signalReceived).length}/${trials.length} |
| T3 · Exit 137 (SIGKILL), không OOM | ${trials.filter(t => t.before.exit === 137 && !t.before.oom).length} | ${trials.filter(t => t.after.exit === 137 && !t.after.oom).length} |
| T3 · Số dòng theo run sau stop | ${values('before','saved')} | ${values('after','saved')} |
| T7 · Giá trị giả trong history | ${yes(secrets.naiveCanaryVisible)} | ${yes(!secrets.optimizedHistoryClean)} |

- T1: liệt kê ${image.filesListed} đường dẫn trong /app, còn ${image.devFound}/${image.devChecked} đường dẫn dev.
- T2: UID ${host.uid}; read-only: ${yes(host.readOnly)}; thử ghi /app: ${host.write}. /tmp ghi được.
- T3: grace ${trials[0].after.graceMs} ms. Cây process (PID 1 → con trực tiếp) lượt đầu:
  ${trials[0].before.tree.join(' → ')} và ${trials[0].after.tree.join(' → ')}. Từng lượt kiểm ready và đơn mới trả 503 khi drain.
  Tín hiệu tới Node được xác nhận qua log listener, không suy từ exit code của shell.
- T4: DB healthy ${probes.healthy}, API start ${probes.started}. Live/ready:
  ${probes.before.join('/')} → ${probes.outage.join('/')} → ${probes.recovered.join('/')}.
- T5: số dòng ban đầu / sau down / sau down -v: ${volume.initial} / ${volume.kept} / ${volume.removed}.
- T6: mạng internal: ${yes(network.internal)}, API ready ${network.ready}, container khác: ${network.outsider}.
- T7: context lọc canary: ${yes(secrets.contextClean)}, danh sách runtime sạch: ${yes(secrets.filesClean)}.
- T8: cache BuildKit deps: ${yes(cache.deps)}, runtime: ${yes(cache.runtime)}, chạy lại compile: ${yes(cache.rebuilt)}.`);
