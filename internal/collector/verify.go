package collector

import (
	"context"
	"crypto/tls"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// VerifyConnectionRequest SSH / BMC 配置连通性与认证校验请求
type VerifyConnectionRequest struct {
	Target         string `json:"target"` // ssh | sp2 | bmc
	DeviceID       int64  `json:"device_id,omitempty"`
	IP             string `json:"ip"`
	Port           int    `json:"port"`
	Protocol       string `json:"protocol"` // ssh | telnet | redfish | ipmi
	User           string `json:"user"`
	AuthType       string `json:"auth_type"` // password | key
	Secret         string `json:"secret"`
	UseSavedSecret bool   `json:"use_saved_secret,omitempty"`
}

// VerifyConnectionResult 配置校验结果
type VerifyConnectionResult struct {
	OK        bool   `json:"ok"`
	Message   string `json:"message"`
	LatencyMS int64  `json:"latency_ms"`
}

var verifyTimeout = 5 * time.Second

// VerifyConnection 验证填写的 SSH / Telnet / BMC(Redfish/IPMI) 配置是否可连通且凭据有效。
func (e *Engine) VerifyConnection(ctx context.Context, req VerifyConnectionRequest) VerifyConnectionResult {
	start := time.Now()
	ip := strings.TrimSpace(req.IP)
	if ip == "" {
		return VerifyConnectionResult{OK: false, Message: "请先填写目标 IP 地址"}
	}

	target := strings.ToLower(strings.TrimSpace(req.Target))
	if target == "" {
		target = "ssh"
	}

	secret := req.Secret
	if secret == "" && req.UseSavedSecret && req.DeviceID > 0 && e.repo != nil {
		_, bmcPass, sshSecret, spBSSHSecret, _ := e.repo.GetDecryptedDeviceCredentialFull(req.DeviceID)
		switch target {
		case "bmc":
			secret = bmcPass
		case "sp2":
			if spBSSHSecret != "" {
				secret = spBSSHSecret
			} else {
				secret = sshSecret
			}
		default:
			secret = sshSecret
		}
	}

	switch target {
	case "bmc":
		res := verifyBMCConnection(ctx, ip, req.Port, req.Protocol, strings.TrimSpace(req.User), secret)
		res.LatencyMS = time.Since(start).Milliseconds()
		return res
	case "ssh", "sp2":
		res := verifyTerminalConnection(ctx, ip, req.Port, req.Protocol, strings.TrimSpace(req.User), req.AuthType, secret)
		res.LatencyMS = time.Since(start).Milliseconds()
		return res
	default:
		return VerifyConnectionResult{
			OK:        false,
			Message:   "不支持的校验目标: " + target,
			LatencyMS: time.Since(start).Milliseconds(),
		}
	}
}

func verifyTerminalConnection(ctx context.Context, ip string, port int, protocol, user, authType, secret string) VerifyConnectionResult {
	proto := strings.ToLower(strings.TrimSpace(protocol))
	if proto == "telnet" {
		if port <= 0 {
			port = 23
		}
		d := net.Dialer{Timeout: verifyTimeout}
		conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(ip, strconv.Itoa(port)))
		if err != nil {
			return VerifyConnectionResult{OK: false, Message: "Telnet 端口连接失败: " + err.Error()}
		}
		_ = conn.Close()
		return VerifyConnectionResult{OK: true, Message: fmt.Sprintf("Telnet (%s:%d) 端口连通正常", ip, port)}
	}

	if port <= 0 {
		port = 22
	}
	if user == "" {
		return VerifyConnectionResult{OK: false, Message: "请先填写 SSH 用户名"}
	}
	if secret == "" {
		return VerifyConnectionResult{OK: false, Message: "请先填写 SSH 密码或私钥"}
	}

	verifyCtx, cancel := context.WithTimeout(ctx, verifyTimeout)
	defer cancel()

	client, err := dialSSHClientContext(verifyCtx, ip, port, user, authType, secret, verifyTimeout)
	if err != nil {
		return VerifyConnectionResult{OK: false, Message: classifySSHDialError(err)}
	}
	defer client.Close()

	return VerifyConnectionResult{OK: true, Message: fmt.Sprintf("SSH (%s:%d) 连接与认证成功", ip, port)}
}

func verifyBMCConnection(ctx context.Context, ip string, port int, protocol, user, pass string) VerifyConnectionResult {
	proto := strings.ToLower(strings.TrimSpace(protocol))
	if proto == "ipmi" {
		if port <= 0 {
			port = 623
		}
		conn, err := net.DialTimeout("udp", net.JoinHostPort(ip, strconv.Itoa(port)), verifyTimeout)
		if err != nil {
			return VerifyConnectionResult{OK: false, Message: "IPMI UDP 连接失败: " + err.Error()}
		}
		defer conn.Close()

		// ASF RMCP Presence Ping (标准 IPMI/RMCP 探测报文)
		rmcpPing := []byte{
			0x06, 0x00, 0xff, 0x06,
			0x00, 0x00, 0x11, 0xbe,
			0x80, 0x00, 0x00, 0x00,
			0x00, 0x00, 0x00, 0x00,
		}
		_ = conn.SetDeadline(time.Now().Add(verifyTimeout))
		if _, err := conn.Write(rmcpPing); err != nil {
			return VerifyConnectionResult{OK: false, Message: "IPMI 探测包发送失败: " + err.Error()}
		}
		buf := make([]byte, 64)
		if _, err := conn.Read(buf); err != nil {
			return VerifyConnectionResult{OK: false, Message: "IPMI 端口无响应或不可达"}
		}
		return VerifyConnectionResult{OK: true, Message: fmt.Sprintf("IPMI (%s:%d) RMCP 响应正常", ip, port)}
	}

	// 默认 Redfish (HTTPS)
	if port <= 0 {
		port = 443
	}
	tr := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		DialContext: (&net.Dialer{
			Timeout: verifyTimeout,
		}).DialContext,
	}
	client := &http.Client{
		Transport: tr,
		Timeout:   verifyTimeout,
	}
	defer tr.CloseIdleConnections()

	scheme := "https"
	if port == 80 {
		scheme = "http"
	}
	url := fmt.Sprintf("%s://%s:%d/redfish/v1/Systems", scheme, ip, port)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return VerifyConnectionResult{OK: false, Message: "构建 Redfish 请求失败: " + err.Error()}
	}
	if user != "" {
		req.SetBasicAuth(user, pass)
	}
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		msg := strings.ToLower(err.Error())
		if strings.Contains(msg, "deadline exceeded") || strings.Contains(msg, "timeout") {
			return VerifyConnectionResult{OK: false, Message: "BMC Redfish 连接超时"}
		}
		return VerifyConnectionResult{OK: false, Message: "BMC Redfish 连接失败: " + err.Error()}
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return VerifyConnectionResult{OK: false, Message: fmt.Sprintf("BMC Redfish 认证失败 (HTTP %d，请检查用户名或密码)", resp.StatusCode)}
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return VerifyConnectionResult{OK: true, Message: fmt.Sprintf("BMC Redfish (%s:%d) 连接与认证成功", ip, port)}
	}
	return VerifyConnectionResult{OK: false, Message: fmt.Sprintf("BMC Redfish 返回异常状态 (HTTP %d)", resp.StatusCode)}
}
