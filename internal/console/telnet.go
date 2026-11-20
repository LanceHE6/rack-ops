package console

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/LanceHE6/rackops/internal/model"
)

const (
	iac  byte = 255
	dont byte = 254
	do   byte = 253
	wont byte = 252
	will byte = 251
	sb   byte = 250
	se   byte = 240

	optEcho  byte = 1
	optSGA   byte = 3
	optTType byte = 24
	optNAWS  byte = 31
)

func (cs *ConsoleService) handleTelnet(ws *websocket.Conn, r *http.Request, dev *model.Device, cred *model.DeviceCredential, secret string) {
	port := cred.SSHPort
	if port <= 0 {
		port = 23
	}

	cols := 100
	rows := 30
	if cStr := r.URL.Query().Get("cols"); cStr != "" {
		if c, err := strconv.Atoi(cStr); err == nil && c > 10 {
			cols = c
		}
	}
	if rStr := r.URL.Query().Get("rows"); rStr != "" {
		if row, err := strconv.Atoi(rStr); err == nil && row > 5 {
			rows = row
		}
	}

	addr := net.JoinHostPort(dev.MgmtIP, strconv.Itoa(port))
	conn, err := net.DialTimeout("tcp", addr, 5*time.Second)
	if err != nil {
		_ = ws.WriteMessage(websocket.TextMessage, []byte(fmt.Sprintf("\r\n\x1b[31m[RackOps] Telnet 连接失败: %v\x1b[0m\r\n", err)))
		return
	}
	defer conn.Close()

	var writeMu sync.Mutex
	sendRaw := func(data []byte) error {
		writeMu.Lock()
		defer writeMu.Unlock()
		_, err := conn.Write(data)
		return err
	}
	sendNAWS := func(c, rw int) {
		_ = sendRaw([]byte{
			iac, sb, optNAWS,
			byte(c >> 8), byte(c & 0xff),
			byte(rw >> 8), byte(rw & 0xff),
			iac, se,
		})
	}

	var once sync.Once
	closeAll := func() {
		conn.Close()
		ws.Close()
	}

	// Telnet -> WebSocket（解析并过滤 IAC 控制序列）
	go func() {
		buf := make([]byte, 4096)
		var out []byte
		state := 0 // 0=normal, 1=IAC, 2=cmd(WILL/WONT/DO/DONT), 3=SB, 4=SB_IAC
		var cmdByte byte
		var sbBuf []byte
		sentUser := false
		sentPass := false
		var promptTail strings.Builder
		startAt := time.Now()

		for {
			n, err := conn.Read(buf)
			if n > 0 {
				out = out[:0]
				for i := 0; i < n; i++ {
					b := buf[i]
					switch state {
					case 0:
						if b == iac {
							state = 1
						} else {
							out = append(out, b)
						}
					case 1:
						switch b {
						case iac:
							out = append(out, iac)
							state = 0
						case will, wont, do, dont:
							cmdByte = b
							state = 2
						case sb:
							sbBuf = sbBuf[:0]
							state = 3
						default:
							state = 0
						}
					case 2:
						opt := b
						switch cmdByte {
						case do:
							switch opt {
							case optNAWS:
								_ = sendRaw([]byte{iac, will, optNAWS})
								sendNAWS(cols, rows)
							case optTType, optSGA:
								_ = sendRaw([]byte{iac, will, opt})
							default:
								_ = sendRaw([]byte{iac, wont, opt})
							}
						case will:
							if opt == optEcho || opt == optSGA {
								_ = sendRaw([]byte{iac, do, opt})
							} else {
								_ = sendRaw([]byte{iac, dont, opt})
							}
						}
						state = 0
					case 3:
						if b == iac {
							state = 4
						} else if len(sbBuf) < 64 {
							sbBuf = append(sbBuf, b)
						}
					case 4:
						if b == se {
							if len(sbBuf) >= 2 && sbBuf[0] == optTType && sbBuf[1] == 1 {
								msg := append([]byte{iac, sb, optTType, 0}, []byte("xterm-256color")...)
								msg = append(msg, iac, se)
								_ = sendRaw(msg)
							}
							state = 0
						} else if b == iac {
							if len(sbBuf) < 64 {
								sbBuf = append(sbBuf, iac)
							}
							state = 3
						} else {
							state = 3
						}
					}
				}
				if len(out) > 0 {
					_ = ws.WriteMessage(websocket.BinaryMessage, out)
					// 建连前 8 秒内检测常见登录提示，自动填充已配置的用户名/密码
					if time.Since(startAt) < 8*time.Second && (!sentUser || !sentPass) {
						promptTail.WriteString(strings.ToLower(string(out)))
						tail := promptTail.String()
						if len(tail) > 256 {
							tail = tail[len(tail)-256:]
							promptTail.Reset()
							promptTail.WriteString(tail)
						}
						if !sentUser && cred.SSHUser != "" && (strings.Contains(tail, "login:") || strings.Contains(tail, "username:") || strings.Contains(tail, "user:")) {
							sentUser = true
							promptTail.Reset()
							_ = sendRaw([]byte(cred.SSHUser + "\r\n"))
						} else if !sentPass && secret != "" && strings.Contains(tail, "password:") {
							sentPass = true
							promptTail.Reset()
							_ = sendRaw([]byte(secret + "\r\n"))
						}
					}
				}
			}
			if err != nil {
				once.Do(closeAll)
				return
			}
		}
	}()

	// WebSocket -> Telnet
	for {
		msgType, p, err := ws.ReadMessage()
		if err != nil {
			once.Do(closeAll)
			break
		}
		if msgType == websocket.TextMessage {
			var resizeMsg struct {
				Type string `json:"type"`
				Cols int    `json:"cols"`
				Rows int    `json:"rows"`
			}
			if err := json.Unmarshal(p, &resizeMsg); err == nil && resizeMsg.Type == "resize" {
				cols = resizeMsg.Cols
				rows = resizeMsg.Rows
				sendNAWS(cols, rows)
				continue
			}
		}
		if err := sendRaw(p); err != nil {
			once.Do(closeAll)
			break
		}
	}
}
