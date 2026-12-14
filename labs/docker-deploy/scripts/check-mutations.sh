#!/usr/bin/env bash
# Change only throwaway copies. A setup failure is not evidence of a killed mutation.
set -euo pipefail
cd "$(dirname "$0")/.."
lab="$PWD"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
export LAB9_REUSE_CACHE=true
unset LAB9_REPEAT

for n in 2 3 4 7 8; do
  cd "$lab"
  target="$tmp/t$n"
  mkdir "$target"
  cp -r .dockerignore Dockerfile Dockerfile.naive package*.json tsconfig.json app migrations test compose.yaml "$target/"
  ln -s "$lab/node_modules" "$target/node_modules"
  cd "$target"
  case "$n" in
    2) sed -i '/^USER node$/d' Dockerfile ;;
    3) sed -i 's/init: true/init: false/' compose.yaml
       sed -i 's/^CMD .*/CMD npm start/' Dockerfile ;;
    4) sed -i "/await this.pool.query('SELECT 1');/d" app/src/main.ts ;;
    7) mv .dockerignore disabled ;;
    8) sed -i '/^RUN npm ci$/i COPY . .' Dockerfile ;;
  esac
  if npm test -- -t "^T$n:" > check.log 2>&1; then
    echo "T$n passed despite mutation" >&2
    exit 1
  fi
  if ! grep -q "● T$n:" check.log || ! grep -q 'Tests:.*1 failed' check.log; then
    tail -60 check.log
    exit 1
  fi
  if [[ "$n" != 7 && ! -f "measurements/T$n.json" ]]; then tail -50 check.log; exit 1; fi
  if [[ "$n" == 7 ]]; then
    grep -F 'test ! -e /inputs/.env' check.log | tail -1
  else
    node - "$n" <<'NODE'
const n = process.argv[2];
const result = require('./measurements/T' + n + '.json');
const proof = {
  2: r => r.uid === 0,
  3: r => r[0].after.tree[0] !== 'docker-init' &&
    (r[0].after.http !== 200 || r[0].after.exit !== 0 || !r[0].after.signalReceived),
  4: r => r.outage.join() === '200,200',
  8: r => r.deps === false && r.rebuilt === true,
};
console.log(JSON.stringify(result));
if (!proof[n](result)) throw new Error('Wrong failure for T' + n);
NODE
  fi
  echo "T$n failed for the expected reason"
done
