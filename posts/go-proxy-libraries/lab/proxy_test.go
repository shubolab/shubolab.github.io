package lab_test

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/elazarl/goproxy"
	"github.com/go-gost/core/connector"
	"github.com/go-gost/core/logger"
	gost "github.com/go-gost/x/connector/http"
	"github.com/shubolab/netproxy"
	"golang.org/x/net/proxy"
)

const (
	service   = "service.invalid:9000"
	secondHop = "connect.invalid:8080"
	timeout   = 5 * time.Second
)

// Each fixture can dial exactly one destination. Only the fixture knows
// the mapping from the logical hostname to a loopback socket.
func only(want, local string) netproxy.DialFunc {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		if network != "tcp" || addr != want {
			return nil, fmt.Errorf("unexpected dial %s %s, want tcp %s", network, addr, want)
		}
		return (&net.Dialer{Timeout: timeout}).DialContext(ctx, network, local)
	}
}

func connectServer(t *testing.T, want, local string) string {
	handler := netproxy.HTTPHandler(only(want, local))
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodConnect {
			http.Error(w, "expected CONNECT", http.StatusMethodNotAllowed)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(s.Close)
	return s.Listener.Addr().String()
}

func socksServer(t *testing.T, want, local string) string {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- netproxy.ServeSOCKS5(t.Context(), ln, only(want, local)) }()
	// testing cancels the test's context before cleanup runs.
	t.Cleanup(func() {
		if err := <-done; err != context.Canceled {
			t.Errorf("SOCKS5 shutdown: %v", err)
		}
	})
	return ln.Addr().String()
}

func get(t *testing.T, tr *http.Transport, address, want string) {
	t.Helper()
	defer tr.CloseIdleConnections()
	client := &http.Client{Transport: tr, Timeout: timeout}
	resp, err := client.Get(address)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != http.StatusOK || string(data) != want {
		t.Fatalf("got %s %q (%v), want 200 %q", resp.Status, data, err, want)
	}
	t.Logf("%s: %s", resp.Status, data)
}

func TestHTTPTransport(t *testing.T) {
	origin := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "hello over TLS")
	}))
	defer origin.Close()
	addr := origin.Listener.Addr().String()
	hop := connectServer(t, addr, addr)
	// Trust just the test server's TLS certificate, even through CONNECT.
	tr := origin.Client().Transport.(*http.Transport).Clone()
	tr.Proxy = http.ProxyURL(&url.URL{Scheme: "http", Host: hop})
	tr.DialContext = only(hop, hop) // fail on any attempt to dial the origin directly
	get(t, tr, origin.URL, "hello over TLS")
}

func TestGoProxyHook(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, r.Header.Get("X-Lab"))
	}))
	defer origin.Close()
	p := goproxy.NewProxyHttpServer()
	p.Tr = &http.Transport{DialContext: only("origin.invalid:80", origin.Listener.Addr().String())}
	defer p.Tr.CloseIdleConnections()
	p.OnRequest().HandleConnect(goproxy.AlwaysReject)
	p.OnRequest().DoFunc(func(r *http.Request, _ *goproxy.ProxyCtx) (*http.Request, *http.Response) {
		r.Header.Set("X-Lab", "set by goproxy")
		return r, nil
	})
	s := httptest.NewServer(p)
	defer s.Close()
	hop := s.Listener.Addr().String()
	tr := &http.Transport{
		Proxy:       http.ProxyURL(&url.URL{Scheme: "http", Host: hop}),
		DialContext: only(hop, hop),
	}
	get(t, tr, "http://origin.invalid/", "set by goproxy")
}

func socksDialer(t *testing.T, addr string) proxy.ContextDialer {
	d, err := proxy.SOCKS5("tcp", addr, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	cd, ok := d.(proxy.ContextDialer)
	if !ok {
		t.Fatal("SOCKS5 dialer lacks DialContext")
	}
	return cd
}

// GOST's connector operates on an already-open stream. The caller chooses
// how to reach the HTTP proxy, here either a net.Dialer or a SOCKS5 dialer.
func viaCONNECT(first proxy.ContextDialer, hop string) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		c := gost.NewConnector(connector.LoggerOption(logger.LoggerGroup()))
		if err := c.Init(nil); err != nil {
			return nil, err
		}
		raw, err := first.DialContext(ctx, "tcp", hop)
		if err != nil {
			return nil, err
		}
		if err := raw.SetDeadline(time.Now().Add(timeout)); err != nil {
			raw.Close()
			return nil, err
		}
		conn, err := c.Connect(ctx, raw, network, addr)
		if err != nil {
			raw.Close()
			return nil, err
		}
		if err := conn.SetDeadline(time.Time{}); err != nil {
			conn.Close()
			return nil, err
		}
		return conn, nil
	}
}

func TestTCP(t *testing.T) {
	// A four-byte echo keeps these cases independent of HTTP and SQL.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			if err := c.SetDeadline(time.Now().Add(timeout)); err == nil {
				io.CopyN(c, c, 4)
			}
			c.Close()
		}
	}()
	addr := ln.Addr().String()
	socks := socksServer(t, service, addr)
	httpHop := connectServer(t, service, addr)
	first := socksServer(t, secondHop, httpHop)
	for _, tc := range []struct {
		name     string
		dial     func(context.Context, string, string) (net.Conn, error)
		wantPeer string
	}{
		{"xnet", socksDialer(t, socks).DialContext, socks},
		{"gost", viaCONNECT(&net.Dialer{}, httpHop), httpHop},
		{"xnet+gost", viaCONNECT(socksDialer(t, first), secondHop), first},
		{"netproxy", netproxy.Chain(netproxy.SOCKS5{Addr: first}, netproxy.HTTP{Addr: secondHop}).DialContext, service},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), timeout)
			defer cancel()
			c, err := tc.dial(ctx, "tcp", service)
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			if err := c.SetDeadline(time.Now().Add(timeout)); err != nil {
				t.Fatal(err)
			}
			if _, err := io.WriteString(c, "ping"); err != nil {
				t.Fatal(err)
			}
			var reply [4]byte
			if _, err := io.ReadFull(c, reply[:]); err != nil {
				t.Fatal(err)
			}
			peer := c.RemoteAddr().String()
			t.Logf("echo=%q RemoteAddr=%s", reply, peer)
			if string(reply[:]) != "ping" || peer != tc.wantPeer {
				t.Fatalf("want ping and %s", tc.wantPeer)
			}
		})
	}
}
