package lab_test

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"

	"github.com/shubolab/netproxy"
)

const (
	database  = "db.invalid:5432"
	nextProxy = "proxy.invalid:8080"
)

// Each proxy can reach exactly one logical TCP address. Keep a record even
// when we refuse the requested address, so a failed cancel is observable.
type mapping struct {
	allowed, local string
	mu             sync.Mutex
	targets        []string
}

func (m *mapping) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	m.mu.Lock()
	m.targets = append(m.targets, addr)
	m.mu.Unlock()
	if network != "tcp" || addr != m.allowed {
		return nil, fmt.Errorf("proxy refused %s %s", network, addr)
	}
	return (&net.Dialer{}).DialContext(ctx, "tcp", m.local)
}

func (m *mapping) snapshot() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return slices.Clone(m.targets)
}

// All clients use the same server implementations. Each subtest gets fresh
// listeners. Only the last proxy knows where PostgreSQL is actually running.
func startRoute(t *testing.T, r route, port string) (first string, last *mapping) {
	t.Helper()
	last = &mapping{allowed: database, local: net.JoinHostPort("127.0.0.1", port)}
	if r.second == "" {
		return startProxy(t, r.first, last), last
	}
	end := startProxy(t, r.second, last)
	return startProxy(t, r.first, &mapping{allowed: nextProxy, local: end}), last
}

func startProxy(t *testing.T, protocol string, m *mapping) string {
	t.Helper()
	dial := netproxy.DialFunc(m.dial)
	switch protocol {
	case "http":
		s := httptest.NewServer(netproxy.HTTPHandler(dial))
		t.Cleanup(s.Close)
		return s.Listener.Addr().String()
	case "socks5":
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- netproxy.ServeSOCKS5(t.Context(), ln, dial) }()
		// The test context is canceled before the cleanup functions run.
		t.Cleanup(func() {
			if err := <-done; !errors.Is(err, context.Canceled) {
				t.Errorf("SOCKS5 shutdown: %v", err)
			}
		})
		return ln.Addr().String()
	default:
		t.Fatalf("unknown proxy protocol %q", protocol)
		return ""
	}
}
