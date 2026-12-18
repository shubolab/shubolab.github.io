package lab_test

import (
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type route struct {
	client, first, second string
}

func TestPostgreSQL(t *testing.T) {
	port, password := os.Getenv("NETPROXY_PG_PORT"), os.Getenv("NETPROXY_PG_PASSWORD")
	if port == "" && password == "" {
		t.Skip("set NETPROXY_PG_PORT and NETPROXY_PG_PASSWORD for a disposable PostgreSQL instance")
	}
	if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 || password == "" {
		t.Fatal("expected a valid NETPROXY_PG_PORT and a nonempty NETPROXY_PG_PASSWORD")
	}
	routes := []route{
		{"xnet", "socks5", ""},
		{"elastic", "http", ""},
		{"mach", "http", "socks5"},
		{"netx", "socks5", "http"},
	}
	for _, r := range routes {
		for _, mode := range []string{"direct", "wrapped", "netproxy"} {
			t.Run(r.client+"/"+mode, func(t *testing.T) {
				t.Parallel()
				first, last := startRoute(t, r, port)
				// Fix the prediction before looking at the connection. A change
				// in an upstream package should prompt a new comparison.
				wantPeer := database
				var dial pgconn.DialFunc
				switch mode {
				case "direct":
					dial = originalDialer(t, r.client, first)
					wantPeer = first
				case "wrapped":
					dial = preserveTarget(originalDialer(t, r.client, first))
				case "netproxy":
					dial = netproxyDialer(r, first)
				}
				checkCancellation(t, password, dial, last, first, wantPeer)
			})
		}
	}
}

func checkCancellation(t *testing.T, password string, dial pgconn.DialFunc, last *mapping, first, wantPeer string) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	// This isolated lab uses a single local PostgreSQL server. TLS is off
	// here, and statement_timeout must not generate a competing SQLSTATE 57014.
	cfg, err := pgx.ParseConfig("postgres://netproxy@" + database + "/postgres?sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	cfg.RuntimeParams["statement_timeout"] = "0"
	cfg.Password = password
	cfg.DialFunc = dial
	cfg.LookupFunc = func(_ context.Context, host string) ([]string, error) {
		return []string{host}, nil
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
	peer := backend.Conn().RemoteAddr()
	t.Logf("peer=%s first=%s", peer, first)
	if peer.Network() != "tcp" || peer.String() != wantPeer {
		t.Fatalf("RemoteAddr: got %s %s, want tcp %s", peer.Network(), peer, wantPeer)
	}

	// Use a separate observer so that the cancellation cannot race ahead
	// of the query. The worker executes the query on its original connection.
	pid := backend.PID()
	sent := make(chan error, 1)
	go func() {
		if err := waitForSleep(ctx, observer, pid); err != nil {
			sent <- fmt.Errorf("observe pg_sleep: %w", err)
			return
		}
		sent <- backend.CancelRequest(ctx)
	}()
	start := time.Now()
	_, queryErr := worker.Exec(ctx, "select pg_sleep(3)")
	elapsed := time.Since(start)
	sendErr := <-sent
	targets := last.snapshot()
	t.Logf("query=%d targets(worker, observer, cancel)=%v CancelRequest=%v queryErr=%v elapsed=%s",
		n, targets, sendErr, queryErr, elapsed)

	want := []string{database, database, wantPeer}
	if !slices.Equal(targets, want) {
		t.Fatalf("last proxy got %v, want %v", targets, want)
	}
	if wantPeer == first {
		// Only the database is allowed. The third target proves that the
		// attempt reached the proxy and was refused for the wrong address.
		if sendErr == nil || queryErr != nil || ctx.Err() != nil {
			t.Fatal("expected the proxy to reject the first hop and the original query to finish normally")
		}
		return
	}

	// A nil send error alone cannot prove that PostgreSQL canceled the query.
	var e *pgconn.PgError
	if sendErr != nil || !errors.As(queryErr, &e) || e.Code != "57014" {
		t.Fatal("expected a successful cancel request and SQLSTATE 57014 on the worker")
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
			return err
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
