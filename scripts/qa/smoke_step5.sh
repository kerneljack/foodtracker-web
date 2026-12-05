#!/bin/bash
# Real-process smoke test of the server and the admin CLI, sign-in and sessions (not the in-memory test harness).
# Usage: bash scripts/qa/smoke_step5.sh      (needs node 24; touches nothing but a temp directory)
set -u
cd "$(dirname "$0")/../.." || exit 1   # -> the repository root
case "$(node --version)" in v24*) ;; *) echo "Needs Node 24 on PATH (found: $(node --version 2>&1))." >&2; exit 1 ;; esac
D=$(mktemp -d)
PORT=3456
BASE=http://127.0.0.1:$PORT

echo "== 1. production with no configuration must refuse to start"
NODE_ENV=production node src/server/main.ts; echo "exit code: $?"

echo; echo "== 2. production with TLS but no PUBLIC_ORIGIN must refuse"
NODE_ENV=production DATA_DIR=$D TLS_CERT_FILE=/x TLS_KEY_FILE=/y TRUSTED_PROXY_IP=none node src/server/main.ts; echo "exit code: $?"

echo; echo "== 3. CLI: usage, add, duplicate, list"
node src/server/cli.ts; echo "exit code: $?"
DATA_DIR=$D node src/server/cli.ts user add smoke | tee $D/add.txt
PW=$(awk '/Temporary password/ {print $NF}' $D/add.txt)
echo "password length: ${#PW}"
DATA_DIR=$D node src/server/cli.ts user add SMOKE; echo "exit code (duplicate): $?"
DATA_DIR=$D node src/server/cli.ts user list

echo; echo "== 4. start the real server (development: HTTP on localhost)"
DATA_DIR=$D PORT=$PORT node src/server/main.ts > $D/server.log 2>&1 &
PID=$!
for i in 1 2 3 4 5 6 7 8 9 10; do curl -s $BASE/api/health >/dev/null && break; sleep 0.5; done
cat $D/server.log
echo "-- health:"; curl -s -i $BASE/api/health | grep -iE "^HTTP|content-security|x-frame|cache-control|^\{"

echo; echo "== 5. signed out"
curl -s -o /dev/null -w "GET /api/me -> %{http_code}\n" $BASE/api/me
curl -s -o /dev/null -w "GET /api/nonsense -> %{http_code}\n" $BASE/api/nonsense

echo; echo "== 6. login attempts"
curl -s -o /dev/null -w "wrong password -> %{http_code}\n" -X POST $BASE/api/login -H "Origin: $BASE" -H 'Content-Type: application/json' -d '{"username":"smoke","password":"wrong"}'
curl -s -o /dev/null -w "no Origin header -> %{http_code}\n" -X POST $BASE/api/login -H 'Content-Type: application/json' -d "{\"username\":\"smoke\",\"password\":\"$PW\"}"
curl -s -o /dev/null -w "foreign Origin -> %{http_code}\n" -X POST $BASE/api/login -H 'Origin: http://evil.example' -H 'Content-Type: application/json' -d "{\"username\":\"smoke\",\"password\":\"$PW\"}"
curl -s -i -c $D/jar -X POST $BASE/api/login -H "Origin: $BASE" -H 'Content-Type: application/json' -d "{\"username\":\"smoke\",\"password\":\"$PW\"}" | grep -iE "^HTTP|set-cookie|^\{" | sed -E 's/(ft_session=)[A-Za-z0-9_-]+/\1<token>/'

echo; echo "== 6b. oversized requests: declared length and CHUNKED (no Content-Length)"
head -c 5000000 /dev/zero | tr '\0' 'x' > $D/big.txt
curl -s -o /dev/null -w "5 MB with a Content-Length -> %{http_code}\n" -X POST $BASE/api/login -H "Origin: $BASE" -H 'Content-Type: application/json' --data-binary @$D/big.txt
curl -s -o /dev/null -w "5 MB chunked, no Content-Length -> %{http_code}\n" -X POST $BASE/api/login -H "Origin: $BASE" -H 'Content-Type: application/json' -H 'Transfer-Encoding: chunked' --data-binary @$D/big.txt
echo "server still healthy afterwards: $(curl -s $BASE/api/health)"

echo; echo "== 7. signed in"
curl -s -b $D/jar $BASE/api/me; echo
echo "cookie jar:"; grep -c ft_session $D/jar

echo; echo "== 8. logout kills the session server-side"
curl -s -o /dev/null -w "POST /api/logout -> %{http_code}\n" -b $D/jar -X POST $BASE/api/logout -H "Origin: $BASE"
curl -s -o /dev/null -w "GET /api/me with the old cookie -> %{http_code}\n" -b $D/jar $BASE/api/me

echo; echo "== 9. graceful shutdown"
kill -TERM $PID
for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 $PID 2>/dev/null || break; sleep 0.3; done
kill -0 $PID 2>/dev/null && echo "STILL RUNNING" || echo "server exited"
tail -3 $D/server.log

echo; echo "== 10. the password appears nowhere in the data directory"
if grep -rF "$PW" $D --include='*.db*' -l >/dev/null 2>&1; then echo "FOUND in database files!"; else echo "not found in database files"; fi
stat -c '%a %n' $D $D/foodtracker.db* | sed "s#$D#<data dir>#"
rm -rf $D
