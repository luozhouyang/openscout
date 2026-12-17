package channel

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"

	"github.com/coder/websocket"
)

type outbound struct {
	data        []byte
	closeCode   websocket.StatusCode
	closeReason string
}

type Connection struct {
	id     uint64
	server *Server
	ws     *websocket.Conn
	ctx    context.Context
	cancel context.CancelFunc
	send   chan outbound
	done   chan struct{}

	closeOnce sync.Once
	session   *Session

	mu            sync.Mutex
	authenticated bool
	helloTimer    *time.Timer
}

func newConnection(server *Server, ws *websocket.Conn, extensionID string) *Connection {
	ctx, cancel := context.WithCancel(server.baseCtx)
	conn := &Connection{
		id:     server.nextConnectionID(),
		server: server,
		ws:     ws,
		ctx:    ctx,
		cancel: cancel,
		send:   make(chan outbound, 64),
		done:   make(chan struct{}),
	}
	ws.SetReadLimit(MaxWSMessageBytes)
	conn.session = NewSession(server.router, server.pairing, conn, extensionID, conn.onAuthenticated)
	return conn
}

func (c *Connection) ID() uint64 {
	return c.id
}

func (c *Connection) IsAuthenticated() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.authenticated
}

func (c *Connection) onAuthenticated() {
	c.mu.Lock()
	if c.authenticated {
		c.mu.Unlock()
		return
	}
	c.authenticated = true
	if c.helloTimer != nil {
		c.helloTimer.Stop()
		c.helloTimer = nil
	}
	c.mu.Unlock()
	c.server.connectionAuthenticated(c)
}

func (c *Connection) start() {
	c.mu.Lock()
	timeout := c.server.opts.hellotimeout()
	c.helloTimer = time.AfterFunc(timeout, func() {
		c.mu.Lock()
		authenticated := c.authenticated
		c.mu.Unlock()
		if !authenticated {
			_ = c.SendErrorAndClose(ErrorProtocolMismatch, "channel.hello timeout", 4002)
		}
	})
	c.mu.Unlock()
	go c.writePump()
	go c.pingLoop()
	go c.readPump()
}

func (c *Connection) Send(v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.enqueue(outbound{data: data})
}

func (c *Connection) SendErrorAndClose(code ChannelErrorCode, message string, closeCode int) error {
	data, err := json.Marshal(NewChannelError(code, message))
	if err != nil {
		return err
	}
	return c.enqueue(outbound{
		data:        data,
		closeCode:   websocket.StatusCode(closeCode),
		closeReason: string(code),
	})
}

func (c *Connection) CloseWithStatus(code websocket.StatusCode, reason string) error {
	return c.enqueue(outbound{closeCode: code, closeReason: reason})
}

func (c *Connection) enqueue(o outbound) error {
	select {
	case <-c.done:
		return ErrConnectionClosed
	case <-c.ctx.Done():
		return ErrConnectionClosed
	default:
	}
	select {
	case c.send <- o:
		return nil
	case <-c.done:
		return ErrConnectionClosed
	case <-c.ctx.Done():
		return ErrConnectionClosed
	}
}

func (c *Connection) writePump() {
	defer c.cancel()
	for {
		select {
		case <-c.ctx.Done():
			return
		case o := <-c.send:
			if len(o.data) > 0 {
				writeCtx, cancel := context.WithTimeout(c.ctx, c.server.opts.writetimeout())
				err := c.ws.Write(writeCtx, websocket.MessageText, o.data)
				cancel()
				if err != nil {
					c.forceClose()
					return
				}
			}
			if o.closeCode != 0 {
				_ = c.ws.Close(o.closeCode, o.closeReason)
				c.cancel()
				return
			}
		}
	}
}

func (c *Connection) pingLoop() {
	interval := c.server.opts.pinginterval()
	if interval <= 0 {
		return
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-c.ctx.Done():
			return
		case <-ticker.C:
			pingCtx, cancel := context.WithTimeout(c.ctx, c.server.opts.pingtimeout())
			err := c.ws.Ping(pingCtx)
			cancel()
			if err != nil {
				c.forceClose()
				return
			}
		}
	}
}

func (c *Connection) readPump() {
	defer c.close()
	for {
		typ, raw, err := c.ws.Read(c.ctx)
		if err != nil {
			return
		}
		if typ != websocket.MessageText {
			_ = c.SendErrorAndClose(ErrorInvalidMessage, "Text frames only", 1003)
			<-c.ctx.Done()
			return
		}
		err = c.session.HandleRaw(c.ctx, raw)
		if err != nil && errors.Is(err, ErrSessionClosed) {
			<-c.ctx.Done()
			return
		}
	}
}

func (c *Connection) forceClose() {
	c.close()
}

func (c *Connection) close() {
	c.closeOnce.Do(func() {
		c.cancel()
		_ = c.ws.CloseNow()
		c.mu.Lock()
		if c.helloTimer != nil {
			c.helloTimer.Stop()
			c.helloTimer = nil
		}
		c.mu.Unlock()
		close(c.done)
		c.server.removeConnection(c)
	})
}
