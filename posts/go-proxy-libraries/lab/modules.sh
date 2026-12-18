#!/bin/sh
# Run from the lab directory. Count each distinct module once, with the
# versions selected by this go.mod and no tests or proxy fixtures.
set -eu
export GOWORK=off

count_modules() {
    paths=$(go list -mod=readonly -deps -f '{{with .Module}}{{.Path}}{{end}}' "$@")
    printf '%s\n' "$paths" | sed '/^$/d' | sort -u | awk -v label="$*" 'END {print NR, label}'
}

go version
go env GOOS GOARCH
count_modules net/http
count_modules golang.org/x/net/proxy
count_modules github.com/elazarl/goproxy
count_modules github.com/go-gost/x/connector/http github.com/go-gost/core/connector github.com/go-gost/core/logger
count_modules github.com/shubolab/netproxy
count_modules golang.org/x/net/proxy github.com/go-gost/x/connector/http github.com/go-gost/core/connector github.com/go-gost/core/logger
