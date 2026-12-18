# Go proxy lab · Go 代理选型实验

[中文文章](https://shubolab.github.io/posts/go-proxy-libraries/) · [English article](https://shubolab.github.io/posts/go-proxy-libraries/en/)

Use Go 1.26.3 or newer. The first run fetches the pinned modules. All test traffic stays on loopback, with OS-assigned ports and a temporary TLS server.

使用 Go 1.26.3 或更新版本。首次执行会下载依赖。测试在回环地址上自动启动代理和目标服务，端口由系统分配，无需修改系统代理。

```sh
git clone https://github.com/shubolab/shubolab.github.io.git
cd shubolab.github.io/posts/go-proxy-libraries/lab
go test -count=1 -v ./...
sh modules.sh
```

| Test · 用例 | Route · 路径 | Assertion · 断言 |
| --- | --- | --- |
| TestHTTPTransport | net/http → CONNECT → TLS | 200, `hello over TLS` |
| TestGoProxyHook | HTTP → elazarl/goproxy → HTTP | 200, `X-Lab` echoed by origin · 目标回显请求头 |
| TestTCP/xnet | x/net/proxy → SOCKS5 | `ping`, first hop · 第一跳 |
| TestTCP/gost | go-gost/x → CONNECT | `ping`, first hop · 第一跳 |
| TestTCP/xnet+gost | x/net/proxy + GOST → SOCKS5 → CONNECT | `ping`, first hop · 第一跳 |
| TestTCP/netproxy | netproxy → SOCKS5 → CONNECT | `ping`, `service.invalid:9000` |

For TCP, the last column includes the observed `RemoteAddr()`. The two chains use the same listeners. Each proxy accepts just one target, so skipping a hop fails. The shared SOCKS5 and CONNECT servers use netproxy. The echo service speaks raw TCP. These observations cover the exact adapters in [proxy_test.go](proxy_test.go). The optional database test below covers cancellation separately. No throughput benchmark is included.

TCP 行的最后一列包含实测的 `RemoteAddr()`。两种双跳写法共用同一组监听器。SOCKS5 只放行 `connect.invalid:8080`，HTTP CONNECT 只放行 `service.invalid:9000`，跳过任意一层都会失败。共用的代理服务端由 netproxy 提供。目标服务只回显四字节，结果仅适用于这里的接法。数据库取消行为另见 [PostgreSQL 实验](https://shubolab.github.io/posts/pgx-proxy-cancel/)。

## Optional pgx comparison · 可选的 pgx 对照实验

Use a **disposable** PostgreSQL instance on 127.0.0.1 with user `netproxy`, database `postgres`, password authentication and no statement timeout. TLS is disabled only in this loopback lab. With neither variable set, [TestPostgreSQL](postgres_test.go) skips.

在本机回环地址上准备一次性 PostgreSQL 实例，用户为 `netproxy`，数据库为 `postgres`，使用密码认证并关闭语句超时。仅此本地实验禁用 TLS。以下两项环境变量都缺省时跳过此测试。

```bash
export NETPROXY_PG_PORT=5432  # replace with your disposable instance's port
read -rs -p 'Disposable PostgreSQL password: ' NETPROXY_PG_PASSWORD
export NETPROXY_PG_PASSWORD
go test -count=1 -v -run '^TestPostgreSQL$' -timeout=40s ./...
unset NETPROXY_PG_PASSWORD NETPROXY_PG_PORT
```

All three pgx v5.9.2 variants return 42. After an observer confirms `PgSleep`, the test records CONNECT targets for the worker, observer and explicit cancel. In this fixture, x/net + GOST exposes the first hop to pgx, so the HTTP proxy rejects that target with 502 and the query completes normally. The `wrapped` control adds a target-preserving `RemoteAddr` to that same combination. Both this adapter and netproxy report `db.invalid:5432` and the original query returns SQLSTATE 57014. A separate 250 ms deadline expires in all three cases. The test checks the errors and addresses, independently of machine speed.

三种接法都先查到 42。观察会话确认原查询进入 `PgSleep` 后才显式取消。日志按顺序记录执行会话、观察会话、取消连接的 CONNECT 目标。本实验中，x/net + GOST 把第一跳地址交给 pgx，HTTP 代理拒绝该目标并返回 502，原查询正常结束。对照组 `wrapped` 给同一个组合补上保留目标的 `RemoteAddr`。这个适配器和 netproxy 都返回 `db.invalid:5432`，原查询返回 SQLSTATE 57014。单独测试客户端 250 毫秒超时时，三组都能按期退出等待。耗时仅供观察。

## Dependency counts · 依赖计数

[modules.sh](modules.sh) counts distinct modules in each listed import set using `go list -deps`, including the selected library itself. It excludes the standard library and test fixtures. Toolchain, target and selected versions matter. GOST here means its HTTP connector and the associated core interfaces.

依赖数按指定导入路径实际参与编译的模块去重，包含库自身，排除标准库和测试设施。统计使用本目录的版本组合，平台和版本变化可能影响结果。GOST 只计 HTTP 连接器及所用的 core 接口。模块数量无法直接说明二进制体积或性能。
