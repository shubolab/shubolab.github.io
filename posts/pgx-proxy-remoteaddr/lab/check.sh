#!/usr/bin/env bash
# Run both pinned pgx versions. Reuse an explicitly configured disposable
# PostgreSQL instance or create one bound to a random port on loopback.
set -euo pipefail
cd "$(dirname "$0")"

if [[ -z "${NETPROXY_PG_PORT:-}" && -z "${NETPROXY_PG_PASSWORD:-}" ]]; then
  POSTGRES_PASSWORD=$(openssl rand -hex 16)
  export POSTGRES_PASSWORD
  id=$(docker run -d --rm -p 127.0.0.1::5432 -e POSTGRES_USER=netproxy \
    -e POSTGRES_DB=postgres -e POSTGRES_PASSWORD postgres:17)
  trap 'docker stop "$id" >/dev/null' EXIT
  for i in {1..45}; do
    if docker exec "$id" pg_isready -h 127.0.0.1 -U netproxy -d postgres -q; then
      break
    fi
    sleep 1
  done
  docker exec "$id" pg_isready -h 127.0.0.1 -U netproxy -d postgres
  socket=$(docker port "$id" 5432/tcp)
  export NETPROXY_PG_PORT="${socket##*:}"
  export NETPROXY_PG_PASSWORD="$POSTGRES_PASSWORD"
  unset POSTGRES_PASSWORD
fi

: "${NETPROXY_PG_PORT:?Set both connection variables or leave both unset for Docker}"
: "${NETPROXY_PG_PASSWORD:?Set both connection variables or leave both unset for Docker}"
go version
for m in go.mod pgx513.mod; do
  go list -modfile="$m" -m github.com/jackc/pgx/v5 golang.org/x/net
  go mod tidy -modfile="$m" -diff
  go vet -modfile="$m" ./...
  go test -modfile="$m" -race -parallel 6 -count=1 -timeout=1m -v ./...
done
