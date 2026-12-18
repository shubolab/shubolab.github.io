package lab_test

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/shubolab/netproxy"
)

// This adapter changes only the address reported to this PostgreSQL client.
// A general tunnel wrapper may also need to forward optional interfaces.
type peerConn struct {
	net.Conn
	peer net.Addr
}

func (c peerConn) RemoteAddr() net.Addr { return c.peer }

type tcpTarget string

func (t tcpTarget) Network() string { return "tcp" }
func (t tcpTarget) String() string  { return string(t) }

// Use a disposable PostgreSQL instance on loopback with statement_timeout
// disabled. The fixture rejects any CONNECT target except db.invalid:5432.
func TestPostgreSQL(t *testing.T) {
	port, password := os.Getenv("NETPROXY_PG_PORT"), os.Getenv("NETPROXY_PG_PASSWORD")
	if port == "" && password == "" {
		t.Skip("set NETPROXY_PG_PORT and NETPROXY_PG_PASSWORD for a disposable PostgreSQL instance")
	}
	if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 || password == "" {
		t.Fatal("expected a valid NETPROXY_PG_PORT and a nonempty NETPROXY_PG_PASSWORD")
	}
	const db = "db.invalid:5432"
	for _, name := range []string{"xnet+gost", "wrapped", "netproxy"} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			// Record every requested target before the proxy applies its allowlist.
			var mu sync.Mutex
			var targets []string
			route := only(db, net.JoinHostPort("127.0.0.1", port))
			s := httptest.NewServer(netproxy.HTTPHandler(netproxy.DialFunc(func(ctx context.Context, network, addr string) (net.Conn, error) {
				mu.Lock()
				targets = append(targets, addr)
				mu.Unlock()
				return route(ctx, network, addr)
			})))
			defer s.Close()
			first := socksServer(t, secondHop, s.Listener.Addr().String())

			cfg, err := pgx.ParseConfig("postgres://netproxy@db.invalid:5432/postgres?sslmode=disable")
			if err != nil {
				t.Fatal(err)
			}
			cfg.Password = password
			cfg.LookupFunc = func(_ context.Context, host string) ([]string, error) { return []string{host}, nil }
			wantCancelTarget := db
			switch name {
			case "netproxy":
				cfg.DialFunc = netproxy.Chain(netproxy.SOCKS5{Addr: first}, netproxy.HTTP{Addr: secondHop}).DialContext
			case "xnet+gost":
				cfg.DialFunc = viaCONNECT(socksDialer(t, first), secondHop)
				wantCancelTarget = first
			case "wrapped":
				dial := viaCONNECT(socksDialer(t, first), secondHop)
				cfg.DialFunc = func(ctx context.Context, network, addr string) (net.Conn, error) {
					conn, err := dial(ctx, network, addr)
					if err != nil {
						return nil, err
					}
					return peerConn{Conn: conn, peer: tcpTarget(addr)}, nil
				}
			}
			worker, err := pgx.ConnectConfig(ctx, cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer worker.Close(ctx)
			var n int
			if err := worker.QueryRow(ctx, "select 6*7").Scan(&n); err != nil || n != 42 {
				t.Fatalf("query: %d, %v", n, err)
			}
			observer, err := pgx.ConnectConfig(ctx, cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer observer.Close(ctx)

			backend := worker.PgConn()
			pid := backend.PID()
			sent := make(chan error, 1)
			go func() {
				if err := waitForSleep(ctx, observer, pid); err != nil {
					sent <- err
					return
				}
				sent <- backend.CancelRequest(ctx)
			}()
			start := time.Now()
			_, queryErr := worker.Exec(ctx, "select pg_sleep(3)")
			elapsed := time.Since(start)
			sendErr := <-sent
			mu.Lock()
			got := slices.Clone(targets)
			mu.Unlock()
			t.Logf("query=%d CONNECT(worker, observer, cancel)=%v CancelRequest=%v queryErr=%v elapsed=%s", n, got, sendErr, queryErr, elapsed)
			if !slices.Equal(got, []string{db, db, wantCancelTarget}) {
				t.Fatalf("unexpected CONNECT targets: %v", got)
			}
			if wantCancelTarget == db {
				var e *pgconn.PgError
				if sendErr != nil || !errors.As(queryErr, &e) || e.Code != "57014" {
					t.Fatal("expected the server to cancel the original query")
				}
			} else if sendErr == nil || sendErr.Error() != "502 Bad Gateway" || queryErr != nil {
				t.Fatal("expected the proxy to refuse the first-hop address and the original query to finish normally")
			}

			// Exercise the client deadline independently of explicit cancellation.
			short, stop := context.WithTimeout(ctx, 250*time.Millisecond)
			defer stop()
			start = time.Now()
			_, err = worker.Exec(short, "select pg_sleep(3)")
			t.Logf("client deadline: %v elapsed=%s", err, time.Since(start))
			if !errors.Is(err, context.DeadlineExceeded) {
				t.Fatal("expected a client timeout")
			}
		})
	}
}

func waitForSleep(ctx context.Context, observer *pgx.Conn, pid uint32) error {
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		var sleeping bool
		err := observer.QueryRow(ctx, `select exists (
			select 1 from pg_stat_activity where pid=$1 and wait_event='PgSleep'
		)`, pid).Scan(&sleeping)
		if err != nil {
			return fmt.Errorf("check PgSleep: %w", err)
		}
		if sleeping {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}
