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
	"golang.org/x/crypto/ssh"

	"github.com/LanceHE6/rackops/internal/audit"
	"github.com/LanceHE6/rackops/internal/auth"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

var upgrader = websocket.Upgrader{
	CheckOrigin: func(r *http.Request) bool {
		return true // 允许跨源调试
	},
}

type ConsoleService struct {
	repo    *repository.Repository
	auditor *audit.Auditor
}

func NewConsoleService(repo *repository.Repository, auditor *audit.Auditor) *ConsoleService {
	return &ConsoleService{
		repo:    repo,
		auditor: auditor,
	}
}

// HandleWebSSH: xterm.js 终端 WebSocket 桥接 Go SSH Client PTY
func (cs *ConsoleService) HandleWebSSH(w http.ResponseWriter, r *http.Request) {
	claims := auth.GetUserClaims(r)
	if claims == nil || !claims.HasPermission(model.PermConsoleWebSSH) {
		http.Error(w, "console:webssh permission required for WebSSH", http.StatusForbidden)
		return
	}

	deviceIDStr := r.URL.Query().Get("device_id")
	deviceID, err := strconv.ParseInt(deviceIDStr, 10, 64)
	if err != nil {
		http.Error(w, "invalid device_id", http.StatusBadRequest)
		return
	}

	dev, err := cs.repo.GetDeviceByID(deviceID)
	if err != nil {
		http.Error(w, "device not found", http.StatusNotFound)
		return
	}

	target := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("target")))
	targetIP := strings.TrimSpace(dev.MgmtIP)
	if target == "sp2" || target == "sp_b" {
		targetIP = strings.TrimSpace(dev.SpBIP)
	}

	cred, _, sshSecret, spBSSHSecret, err := cs.repo.GetDecryptedDeviceCredentialFull(deviceID)
	if err != nil || cred == nil || targetIP == "" {
		http.Error(w, "no valid management IP or credentials configured", http.StatusBadRequest)
		return
	}

	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()

	proto := strings.ToLower(strings.TrimSpace(cred.TerminalProtocol))
	if proto == "" {
		proto = "ssh"
	}
	port, sshUser, authType, secret := cred.ResolveSSHCreds(target, sshSecret, spBSSHSecret)

	// 记录审计日志
	cs.auditor.Log(r, "webssh_connect", "device", dev.ID, dev.Name, map[string]string{
		"mgmt_ip":  targetIP,
		"target":   target,
		"protocol": proto,
		"ssh_user": sshUser,
	}, "success")

	if proto == "telnet" {
		cs.handleTelnet(ws, r, targetIP, port, sshUser, secret)
		return
	}

	var authMethods []ssh.AuthMethod
	if authType == "key" {
		signer, err := ssh.ParsePrivateKey([]byte(secret))
		if err == nil {
			authMethods = append(authMethods, ssh.PublicKeys(signer))
		}
	}
	if len(authMethods) == 0 && secret != "" {
		authMethods = append(authMethods, ssh.Password(secret))
	}

	sshConfig := &ssh.ClientConfig{
		User:            sshUser,
		Auth:            authMethods,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	}

	addr := net.JoinHostPort(targetIP, strconv.Itoa(port))
	sshClient, err := ssh.Dial("tcp", addr, sshConfig)
	if err != nil {
		_ = ws.WriteMessage(websocket.TextMessage, []byte(fmt.Sprintf("\r\n\x1b[31m[RackOps] SSH 连接失败: %v\x1b[0m\r\n", err)))
		return
	}
	defer sshClient.Close()

	session, err := sshClient.NewSession()
	if err != nil {
		_ = ws.WriteMessage(websocket.TextMessage, []byte(fmt.Sprintf("\r\n\x1b[31m[RackOps] 创建 PTY 会话失败: %v\x1b[0m\r\n", err)))
		return
	}
	defer session.Close()

	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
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

	if err := session.RequestPty("xterm-256color", rows, cols, modes); err != nil {
		_ = ws.WriteMessage(websocket.TextMessage, []byte(fmt.Sprintf("\r\n\x1b[31m[RackOps] 申请 PTY 失败: %v\x1b[0m\r\n", err)))
		return
	}

	stdinPipe, err := session.StdinPipe()
	if err != nil {
		return
	}
	stdoutPipe, err := session.StdoutPipe()
	if err != nil {
		return
	}
	stderrPipe, err := session.StderrPipe()
	if err != nil {
		return
	}

	if err := session.Shell(); err != nil {
		_ = ws.WriteMessage(websocket.TextMessage, []byte(fmt.Sprintf("\r\n\x1b[31m[RackOps] 启动 Shell 失败: %v\x1b[0m\r\n", err)))
		return
	}

	var once sync.Once
	closeAll := func() {
		session.Close()
		sshClient.Close()
		ws.Close()
	}

	// SSH -> WebSocket
	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := stdoutPipe.Read(buf)
			if n > 0 {
				_ = ws.WriteMessage(websocket.BinaryMessage, buf[:n])
			}
			if err != nil {
				once.Do(closeAll)
				return
			}
		}
	}()

	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := stderrPipe.Read(buf)
			if n > 0 {
				_ = ws.WriteMessage(websocket.BinaryMessage, buf[:n])
			}
			if err != nil {
				once.Do(closeAll)
				return
			}
		}
	}()

	// WebSocket -> SSH
	for {
		msgType, p, err := ws.ReadMessage()
		if err != nil {
			once.Do(closeAll)
			break
		}
		if msgType == websocket.TextMessage {
			// 支持调整窗口尺寸 JSON: {"type":"resize","cols":120,"rows":40}
			var resizeMsg struct {
				Type string `json:"type"`
				Cols int    `json:"cols"`
				Rows int    `json:"rows"`
			}
			if err := json.Unmarshal(p, &resizeMsg); err == nil && resizeMsg.Type == "resize" {
				_ = session.WindowChange(resizeMsg.Rows, resizeMsg.Cols)
				continue
			}
		}
		if _, err := stdinPipe.Write(p); err != nil {
			once.Do(closeAll)
			break
		}
	}
}

