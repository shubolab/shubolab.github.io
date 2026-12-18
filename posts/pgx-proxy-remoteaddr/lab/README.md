# Where does pgx send CancelRequest? · pgx 把取消请求发给了谁？

[中文文章](https://shubolab.github.io/posts/pgx-proxy-remoteaddr/) · [English article](https://shubolab.github.io/posts/pgx-proxy-remoteaddr/en/) · [PostgreSQL 17 CI](https://github.com/shubolab/shubolab.github.io/actions/workflows/pgx-remoteaddr.yml)

One PostgreSQL server, four routes, three ways to supply each route to pgx, and two driver versions. The 24 cases check where the cancel connection goes and what happens to the original SQL statement.

同一台 PostgreSQL，四条代理路径，每条路径三种接法，两个驱动版本。24 组用例同时记录取消连接的目标和原查询的结果。

## Results

Every case first returns 42 from `SELECT 6 * 7`. The table shows the **original query's outcome** after an explicit `CancelRequest`. The results were reproduced locally on PostgreSQL 14.18 with both pgx versions. The linked CI runs the same checks on PostgreSQL 17.

每组都能先查到 42。下表记录显式调用 `CancelRequest` 后**原查询的结果**。本地 PostgreSQL 14.18 已在两版 pgx 上复现，顶部的 CI 在 PostgreSQL 17 上执行相同检查。

| Route · 路径 | Client · 对照客户端 | `direct` 原样 | `wrapped` 保留目标 | `netproxy` 同路径 |
| --- | --- | --- | --- | --- |
| SOCKS5 | [x/net/proxy](https://pkg.go.dev/golang.org/x/net/proxy) v0.65.0 | Completed · 正常结束 | 57014 | 57014 |
| HTTP CONNECT | [Elastic CONNECT dialer](https://pkg.go.dev/github.com/elastic/proxy-connect-dialer-go) v0.1.1 | Completed · 正常结束 | 57014 | 57014 |
| HTTP CONNECT → SOCKS5 | [mach/net/proxy](https://pkg.go.dev/github.com/lemon4ksan/mach/net/proxy) v0.2.0 | Completed · 正常结束 | 57014 | 57014 |
| SOCKS5 → HTTP CONNECT | [netx/proxydial](https://pkg.go.dev/github.com/djylb/netx/proxydial) bb36d5f | Completed · 正常结束 | 57014 | 57014 |

`direct` still uses the listed proxies. `wrapped` uses exactly the same dialer and changes only the reported peer. `netproxy` uses [netproxy v0.1.0](https://pkg.go.dev/github.com/shubolab/netproxy@v0.1.0) as the client with the same hop order. All cases use that version's HTTP and SOCKS5 servers. I maintain netproxy.

`direct` 表示直接使用表中拨号器，流量仍经代理。`wrapped` 只改变同一拨号器所返回连接报告的对端地址。`netproxy` 使用 v0.1.0 作为客户端，代理顺序相同。所有测试组共用同一套 netproxy v0.1.0 服务端实现。我是 netproxy 的维护者。

## Reproduce

Use Bash, Go 1.27.5 with a C compiler for the race detector, Docker and OpenSSL. The first run downloads dependencies and the PostgreSQL image. The script publishes a random port on 127.0.0.1, generates a temporary password and stops its disposable container on exit.

准备 Bash、Go 1.27.5、支持竞态检测的 C 编译器、Docker 和 OpenSSL。首次执行会下载依赖和 PostgreSQL 镜像。脚本只在 127.0.0.1 上分配随机端口，自动生成临时密码，退出时停止并移除临时容器。

```bash
git clone https://github.com/shubolab/shubolab.github.io.git
cd shubolab.github.io/posts/pgx-proxy-remoteaddr/lab
bash check.sh
```

Already have a disposable instance? Export both variables below to skip Docker. Use database `postgres`, user `netproxy` and password authentication on 127.0.0.1. **This lab disables TLS. Use only an isolated test database.**

已有临时实例时，可设置下列两个变量跳过 Docker。使用 127.0.0.1 上的 `postgres` 数据库和 `netproxy` 用户，启用密码认证。**本实验关闭了 TLS，只能用于隔离的测试数据库。** 将端口替换为自己的测试端口。

```bash
(
  export NETPROXY_PG_PORT=5432
  read -rs -p 'Disposable PostgreSQL password: ' NETPROXY_PG_PASSWORD
  export NETPROXY_PG_PASSWORD
  bash check.sh
)
```

[check.sh](check.sh) runs `go mod tidy -diff`, `go vet` and `go test -race` for [pgx v5.9.2](go.mod) and [v5.13.0](pgx513.mod). Running bare `go test` without the database variables skips the integration test.

两组模块文件分别固定 pgx v5.9.2 和 v5.13.0。脚本对两组分别检查依赖、运行静态分析和竞态检测。没有设置数据库变量时，直接执行 `go test` 会跳过集成测试。

## Interpretation

1. [The final proxy](proxy_test.go) records every target before enforcing its one-address allowlist. The only allowed database address is `db.invalid:5432`. On two-hop routes, only the first proxy knows the local mapping for `proxy.invalid:8080`.
2. [The observer](pgx_test.go) waits for the worker PID to enter `PgSleep` in `pg_stat_activity`. Then it triggers an explicit cancel. Both [pgx v5.9.2](https://github.com/jackc/pgx/blob/v5.9.2/pgconn/pgconn.go#L1039-L1054) and [v5.13.0](https://github.com/jackc/pgx/blob/v5.13.0/pgconn/pgconn.go#L1162-L1177) take the TCP destination from `RemoteAddr()`.
3. Read `targets(worker, observer, cancel)`, `CancelRequest` and `queryErr` together. In the four unwrapped controls the third destination is the first hop. The proxy rejects it, the cancel call fails and the original sleep finishes normally. In the other eight cases per driver the third target is the database. The cancel call succeeds and the worker receives SQLSTATE `57014`.

1. 末跳先记录目标，再检查是否为唯一放行的 `db.invalid:5432`。双跳路径中只有第一跳知道第二跳 `proxy.invalid:8080` 如何映射到本机端口。
2. 观察连接从 `pg_stat_activity` 确认工作连接的 PID 进入 `PgSleep` 后，再显式取消查询。两个 pgx 版本都从 `RemoteAddr()` 获取 TCP 取消目标。
3. 日志按工作连接、观察连接、取消连接的顺序打印目标。每版 pgx 的四个原样对照组中，取消目标为第一跳，末跳拒绝请求，取消调用报错，原查询正常结束。其余八组的目标为数据库，取消调用成功，原查询返回 SQLSTATE `57014`。

A passing test means the predicted behavior occurred, including the failed cancels. The tests disable `statement_timeout` and check destinations and errors independently of elapsed time. They do not measure throughput, TLS behavior or client-side timeouts. The [wrapper](dialers_test.go) covers this TCP experiment only. It hides optional interfaces such as `CloseWrite`. A hostname alone cannot guarantee backend affinity behind a load balancer.

`PASS` 表示符合该组预期，其中包含取消失败的对照组。实验关闭 `statement_timeout`，以目标地址和错误为判据。计时仅作观察。实验没有测吞吐量、TLS 行为或客户端超时。这里的连接包装只覆盖本次 TCP 场景，会隐藏 `CloseWrite` 等可选接口。负载均衡环境仍需确保两次拨号抵达同一数据库后端。
