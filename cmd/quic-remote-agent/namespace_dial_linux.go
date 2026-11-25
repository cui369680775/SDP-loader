//go:build linux

package main

import (
	"context"
	"fmt"
	"net"
	"os"
	"runtime"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Go's HTTP transport dials from internal goroutines, so a plain setns on the
// caller's thread is not enough: the socket may be created on a thread that is
// still in the host namespace. Each client namespace therefore gets one
// dedicated OS thread that stays inside its netns and performs every dial for
// that namespace. Established sockets belong to the netns regardless of which
// thread later reads or writes them, so the pooled connections stay valid.

type nsDialRequest struct {
	network string
	address string
	reply   chan nsDialResult
}

type nsDialResult struct {
	conn net.Conn
	err  error
}

type nsDialer struct {
	namespace string
	device    string
	reqs      chan nsDialRequest
}

var (
	nsDialersMu sync.Mutex
	nsDialers   = map[string]*nsDialer{}
)

func namespaceDialer(namespace, device string) (*nsDialer, error) {
	key := namespace + "|" + device
	nsDialersMu.Lock()
	defer nsDialersMu.Unlock()
	if d, ok := nsDialers[key]; ok {
		return d, nil
	}
	d := &nsDialer{namespace: namespace, device: device, reqs: make(chan nsDialRequest, 64)}
	ready := make(chan error, 1)
	go d.run(ready)
	if err := <-ready; err != nil {
		return nil, err
	}
	nsDialers[key] = d
	return d, nil
}

func (d *nsDialer) run(ready chan<- error) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	path := fmt.Sprintf("/var/run/netns/%s", d.namespace)
	f, err := os.Open(path)
	if err != nil {
		ready <- fmt.Errorf("open netns %s: %w", d.namespace, err)
		return
	}
	defer f.Close()
	if err := unix.Setns(int(f.Fd()), unix.CLONE_NEWNET); err != nil {
		ready <- fmt.Errorf("setns %s: %w", d.namespace, err)
		return
	}

	dialer := &net.Dialer{Timeout: 10 * time.Second}
	if d.device != "" {
		device := d.device
		dialer.Control = func(network, address string, c syscall.RawConn) error {
			var bindErr error
			if err := c.Control(func(fd uintptr) {
				bindErr = unix.SetsockoptString(int(fd), unix.SOL_SOCKET, unix.SO_BINDTODEVICE, device)
			}); err != nil {
				return err
			}
			return bindErr
		}
	}

	ready <- nil
	for req := range d.reqs {
		conn, dialErr := dialer.DialContext(context.Background(), req.network, req.address)
		req.reply <- nsDialResult{conn: conn, err: dialErr}
	}
}

func (d *nsDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	reply := make(chan nsDialResult, 1)
	select {
	case d.reqs <- nsDialRequest{network: network, address: address, reply: reply}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	select {
	case r := <-reply:
		return r.conn, r.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
