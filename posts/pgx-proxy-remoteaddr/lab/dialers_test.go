package lab_test

import (
	"context"
	"net"
	"net/url"
	"testing"

	"github.com/djylb/netx/proxydial"
	elastic "github.com/elastic/proxy-connect-dialer-go"
	"github.com/jackc/pgx/v5/pgconn"
	mach "github.com/lemon4ksan/mach/net/proxy"
	"github.com/shubolab/netproxy"
	"golang.org/x/net/proxy"
)

// All four clients produce a pgconn.DialFunc. Only the first proxy has a
// loopback address on the client. Its private mapping resolves the next hop.
func originalDialer(t *testing.T, name, first string) pgconn.DialFunc {
	t.Helper()
	switch name {
	case "xnet":
		d, err := proxy.SOCKS5("tcp", first, nil, proxy.Direct)
		if err != nil {
			t.Fatal(err)
		}
		cd, ok := d.(proxy.ContextDialer)
		if !ok {
			t.Fatal("expected a SOCKS5 dialer with DialContext")
		}
		return cd.DialContext
	case "elastic":
		u := &url.URL{Scheme: "http", Host: first}
		d, err := elastic.NewProxyConnectDialer(u, &net.Dialer{})
		if err != nil {
			t.Fatal(err)
		}
		return d.DialContext
	case "mach":
		h := mach.NewHTTPConnectDialer("tcp", first, nil, mach.Direct)
		s := mach.NewSOCKS5Dialer("tcp", nextProxy, nil, h)
		return s.DialContext
	case "netx":
		s, err := proxydial.FromString("socks5://"+first, nil)
		if err != nil {
			t.Fatal(err)
		}
		h, err := proxydial.FromString("http://"+nextProxy, s)
		if err != nil {
			t.Fatal(err)
		}
		return h.DialContext
	default:
		t.Fatalf("unknown client %q", name)
		return nil
	}
}

// The control preserves the TCP destination pgx asked for. It changes no
// handshake, routing or SQL. Embedding net.Conn hides optional methods such
// as CloseWrite, so this is a focused adapter for the experiment.
func preserveTarget(dial pgconn.DialFunc) pgconn.DialFunc {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		conn, err := dial(ctx, network, addr)
		if err != nil {
			return nil, err
		}
		return peerConn{Conn: conn, peer: tcpTarget(addr)}, nil
	}
}

type peerConn struct {
	net.Conn
	peer net.Addr
}

func (c peerConn) RemoteAddr() net.Addr { return c.peer }

type tcpTarget string

func (t tcpTarget) Network() string { return "tcp" }
func (t tcpTarget) String() string  { return string(t) }

// Match each original client's protocol order, including both two-hop routes.
func netproxyDialer(r route, first string) pgconn.DialFunc {
	hops := []netproxy.Hop{hop(r.first, first)}
	if r.second != "" {
		hops = append(hops, hop(r.second, nextProxy))
	}
	return netproxy.Chain(hops...).DialContext
}

func hop(protocol, addr string) netproxy.Hop {
	if protocol == "socks5" {
		return netproxy.SOCKS5{Addr: addr}
	}
	return netproxy.HTTP{Addr: addr}
}
