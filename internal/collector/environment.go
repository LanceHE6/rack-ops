package collector

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/LanceHE6/rackops/internal/model"
)

const (
	// EnvNA 探测失败、命令不存在、超时或无返回内容时的统一降级展示值
	EnvNA = "N/A"

	cmdProbeArch     = `uname -m`
	cmdProbeOS       = `cat /etc/os-release 2>/dev/null || cat /etc/redhat-release 2>/dev/null || uname -sr`
	cmdProbeDeployer   = `cat /etc/version`
	cmdProbeMCloud     = `PATH="$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/sbin" mcloud-bin status`
	cmdProbeMCloudConf = `PATH="$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/sbin" mcloud-bin show_configuration`
	cmdProbeMDBS       = `rpm -q --qf '%{VERSION}\n' mdbs`
)

var (
	envDialTimeout    = 4 * time.Second
	envCommandTimeout = 4 * time.Second
	envOverallTimeout = 10 * time.Second

	mcloudVersionLineRe = regexp.MustCompile(`(?i)\b(?:mcloud[\s_-]*)?version\s*[:=]\s*([^\r\n]+)`)
)

type envCommandRunner func(ctx context.Context, cmd string) (string, error)

func defaultDeviceEnvironment(deviceID int64) *model.DeviceEnvironment {
	now := time.Now()
	return &model.DeviceEnvironment{
		DeviceID:        deviceID,
		Architecture:    EnvNA,
		OSVersion:       EnvNA,
		DeployerVersion: EnvNA,
		MCloudVersion:   EnvNA,
		MDBSVersion:     EnvNA,
		ProbedAt:        &now,
	}
}

// ProbeDeviceEnvironment 通过 SSH 按需探测服务器的基础环境与软件版本信息。
// 任意字段在连接失败、命令不存在、超时或返回空内容时降级为 N/A，不向调用方抛出采集错误（仅设备不存在时返回 err）。
func (e *Engine) ProbeDeviceEnvironment(ctx context.Context, deviceID int64) (*model.DeviceEnvironment, error) {
	dev, err := e.repo.GetDeviceByID(deviceID)
	if err != nil {
		return nil, err
	}

	env := defaultDeviceEnvironment(deviceID)

	// 仅对真实服务器且配置了管理 IP 与 SSH 凭据的设备发起探测
	if dev.Type != model.DeviceTypeServer {
		return env, nil
	}
	if strings.Contains(dev.Notes, "[demo]") {
		return env, nil
	}

	cred, _, sshSecret, _, _ := e.repo.GetDecryptedDeviceCredentialFull(deviceID)
	if strings.TrimSpace(dev.MgmtIP) == "" {
		env.ProbeNote = "未配置管理 IP"
		return env, nil
	}
	if cred == nil || cred.TerminalProtocol == "telnet" {
		env.ProbeNote = "未配置 SSH 凭据"
		return env, nil
	}
	port, user, authType, pass := cred.ResolveSSHCreds("sp1", sshSecret, "")
	if user == "" || pass == "" {
		env.ProbeNote = "未配置 SSH 账号或密码"
		return env, nil
	}

	probeCtx, cancel := context.WithTimeout(ctx, envOverallTimeout)
	defer cancel()

	client, err := dialSSHClientContext(probeCtx, dev.MgmtIP, port, user, authType, pass, envDialTimeout)
	if err != nil {
		env.ProbeNote = classifySSHDialError(err)
		return env, nil
	}
	defer client.Close()

	res := probeEnvironmentWithRunner(probeCtx, deviceID, func(c context.Context, cmd string) (string, error) {
		return runSSHCommandWithTimeout(c, client, cmd, envCommandTimeout)
	})
	if res.MCloudVersion != "" && res.MCloudVersion != EnvNA {
		_ = e.repo.UpdateDeviceMCloudVersion(deviceID, res.MCloudVersion)
	} else {
		_ = e.repo.UpdateDeviceMCloudVersion(deviceID, "")
	}
	return res, nil
}

func dialSSHClientContext(ctx context.Context, ip string, port int, user, authType, secret string, timeout time.Duration) (*ssh.Client, error) {
	if deadline, ok := ctx.Deadline(); ok {
		if remain := time.Until(deadline); remain <= 0 {
			return nil, context.DeadlineExceeded
		} else if remain < timeout {
			timeout = remain
		}
	}
	type dialRes struct {
		client *ssh.Client
		err    error
	}
	ch := make(chan dialRes, 1)
	go func() {
		c, err := dialSSHClient(ip, port, user, authType, secret, timeout)
		ch <- dialRes{client: c, err: err}
	}()
	select {
	case res := <-ch:
		return res.client, res.err
	case <-ctx.Done():
		go func() {
			res := <-ch
			if res.client != nil {
				_ = res.client.Close()
			}
		}()
		return nil, ctx.Err()
	}
}

func runSSHCommandWithTimeout(ctx context.Context, client *ssh.Client, cmd string, timeout time.Duration) (string, error) {
	cmdCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	session, err := client.NewSession()
	if err != nil {
		return "", err
	}

	type cmdResult struct {
		out []byte
		err error
	}
	done := make(chan cmdResult, 1)
	go func() {
		out, runErr := session.Output(cmd)
		done <- cmdResult{out: out, err: runErr}
	}()

	select {
	case res := <-done:
		_ = session.Close()
		return string(res.out), res.err
	case <-cmdCtx.Done():
		_ = session.Close()
		return "", cmdCtx.Err()
	}
}

func probeEnvironmentWithRunner(ctx context.Context, deviceID int64, run envCommandRunner) *model.DeviceEnvironment {
	env := defaultDeviceEnvironment(deviceID)
	var mu sync.Mutex
	var wg sync.WaitGroup

	// 1. 服务器架构
	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := run(ctx, cmdProbeArch)
		if err != nil {
			return
		}
		if v := parseArchOutput(out); v != "" {
			mu.Lock()
			env.Architecture = v
			mu.Unlock()
		}
	}()

	// 2. 系统版本
	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := run(ctx, cmdProbeOS)
		if err != nil && strings.TrimSpace(out) == "" {
			return
		}
		if v := parseOSVersionOutput(out); v != "" {
			mu.Lock()
			env.OSVersion = v
			mu.Unlock()
		}
	}()

	// 3. Deployer 版本（cat /etc/version）
	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := run(ctx, cmdProbeDeployer)
		if err != nil {
			return
		}
		if v := parseDeployerVersionOutput(out); v != "" {
			mu.Lock()
			env.DeployerVersion = v
			mu.Unlock()
		}
	}()

	// 4. MCloud 版本（mcloud-bin status + mcloud-bin show_configuration 提取 oem 前缀）
	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := run(ctx, cmdProbeMCloud)
		// 超时或命令不存在时直接降级为 N/A；若服务未运行但命令输出了版本信息，仍尝试解析
		if err != nil && (ctx.Err() != nil || isTimeoutError(err) || strings.TrimSpace(out) == "") {
			return
		}
		if v := parseMCloudVersionOutput(out); v != "" {
			oem := ""
			if confOut, confErr := run(ctx, cmdProbeMCloudConf); confErr == nil || (!isTimeoutError(confErr) && strings.TrimSpace(confOut) != "") {
				oem = parseMCloudOEMOutput(confOut)
			}
			formatted := formatMCloudVersion(v, oem)
			mu.Lock()
			env.MCloudVersion = formatted
			mu.Unlock()
		}
	}()

	// 5. MDBS 版本（rpm -q --qf '%{VERSION}\n' mdbs）
	wg.Add(1)
	go func() {
		defer wg.Done()
		out, err := run(ctx, cmdProbeMDBS)
		if err != nil {
			return
		}
		if v := parseMDBSVersionOutput(out); v != "" {
			formatted := formatMDBSVersion(v)
			mu.Lock()
			env.MDBSVersion = formatted
			mu.Unlock()
		}
	}()

	wg.Wait()
	now := time.Now()
	env.ProbedAt = &now
	return env
}

func isTimeoutError(err error) bool {
	if err == nil {
		return false
	}
	return err == context.DeadlineExceeded || err == context.Canceled || strings.Contains(strings.ToLower(err.Error()), "deadline exceeded")
}

func parseArchOutput(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	if s == "" {
		return ""
	}
	// 取首个 token，避免多行噪音
	fields := strings.Fields(s)
	if len(fields) == 0 {
		return ""
	}
	arch := fields[0]
	switch {
	case strings.Contains(arch, "x86") || arch == "amd64" || arch == "i386" || arch == "i586" || arch == "i686":
		return "x86"
	case strings.Contains(arch, "arm") || strings.Contains(arch, "aarch64"):
		return "arm"
	default:
		return strings.TrimSpace(fields[0])
	}
}

func parseOSVersionOutput(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	var prettyName, name, version, versionID string
	hasKeyValue := false
	for _, line := range strings.Split(trimmed, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		hasKeyValue = true
		k = strings.TrimSpace(k)
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		switch k {
		case "PRETTY_NAME":
			prettyName = v
		case "NAME":
			name = v
		case "VERSION":
			version = v
		case "VERSION_ID":
			versionID = v
		}
	}
	if prettyName != "" {
		return prettyName
	}
	if name != "" {
		if version != "" {
			return strings.TrimSpace(name + " " + version)
		}
		if versionID != "" {
			return strings.TrimSpace(name + " " + versionID)
		}
		return name
	}
	if !hasKeyValue {
		for _, line := range strings.Split(trimmed, "\n") {
			if l := strings.TrimSpace(line); l != "" {
				return l
			}
		}
	}
	return ""
}

func parseDeployerVersionOutput(raw string) string {
	lines := nonEmptyTrimmedLines(raw)
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(lines, " ")
}

func classifySSHDialError(err error) string {
	if err == nil {
		return ""
	}
	msg := strings.ToLower(err.Error())
	switch {
	case strings.Contains(msg, "unable to authenticate"):
		return "SSH 认证失败（请检查凭据）"
	case strings.Contains(msg, "deadline exceeded") || strings.Contains(msg, "i/o timeout"):
		return "SSH 连接超时"
	case strings.Contains(msg, "no route to host") || strings.Contains(msg, "connection refused") || strings.Contains(msg, "network is unreachable"):
		return "SSH 主机不可达"
	default:
		return "SSH 连接失败"
	}
}

func parseMCloudVersionOutput(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	lower := strings.ToLower(trimmed)
	if strings.Contains(lower, "command not found") || strings.Contains(lower, "no such file or directory") {
		return ""
	}

	// 兼容 JSON 格式输出
	if strings.HasPrefix(trimmed, "{") {
		var obj map[string]any
		if err := json.Unmarshal([]byte(trimmed), &obj); err == nil {
			for _, key := range []string{"version", "mcloud_version", "Version", "MCloudVersion"} {
				if val, ok := obj[key]; ok {
					if s := strings.TrimSpace(fmt.Sprint(val)); s != "" && s != "<nil>" {
						return s
					}
				}
			}
		}
	}

	// 过滤掉告警/日志/状态等非版本行（例如非登录 Shell 下 mcloud-bin 输出的 WARNING: MCLOUD_HOME is not set... 与 status: Running ...）
	lines := nonEmptyTrimmedLines(trimmed)
	filtered := make([]string, 0, len(lines))
	for _, line := range lines {
		ll := strings.ToLower(line)
		if strings.HasPrefix(ll, "warning:") ||
			strings.HasPrefix(ll, "warn:") ||
			strings.HasPrefix(ll, "info:") ||
			strings.HasPrefix(ll, "error:") ||
			strings.HasPrefix(ll, "notice:") ||
			strings.HasPrefix(ll, "debug:") ||
			strings.HasPrefix(ll, "status:") ||
			strings.HasPrefix(ll, "pid:") ||
			strings.HasPrefix(ll, "uptime:") {
			continue
		}
		filtered = append(filtered, line)
	}
	if len(filtered) == 0 {
		return ""
	}

	// 优先从过滤后的输出中提取显式 Version: / version= 字段
	for _, line := range filtered {
		if m := mcloudVersionLineRe.FindStringSubmatch(line); len(m) == 2 {
			if v := strings.Trim(strings.TrimSpace(m[1]), `"'`); v != "" {
				return v
			}
		}
	}

	// 兜底：取过滤后的首个非空行（如 V3.5.1 / V3.4.7P07G01）
	return filtered[0]
}

func parseMCloudOEMOutput(raw string) string {
	for _, line := range nonEmptyTrimmedLines(raw) {
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(k), "oem") {
			return strings.Trim(strings.TrimSpace(v), `"'`)
		}
	}
	return ""
}

func formatMCloudVersion(version, oem string) string {
	v := strings.TrimSpace(version)
	if v == "" {
		return ""
	}
	switch strings.ToLower(strings.TrimSpace(oem)) {
	case "macrosan":
		return "MCloud_" + v
	case "nologo":
		return "Nologo_" + v
	case "msphere":
		return "Msphere_" + v
	default:
		return v
	}
}

func formatMDBSVersion(version string) string {
	v := strings.TrimSpace(version)
	if v == "" || strings.EqualFold(v, EnvNA) {
		return v
	}
	if strings.HasPrefix(strings.ToUpper(v), "MDBS_") {
		return v
	}
	if strings.HasPrefix(v, "V") {
		return "MDBS_" + v
	}
	if strings.HasPrefix(v, "v") {
		return "MDBS_V" + v[1:]
	}
	return "MDBS_V" + v
}

func parseMDBSVersionOutput(raw string) string {
	lines := nonEmptyTrimmedLines(raw)
	if len(lines) == 0 {
		return ""
	}
	first := lines[0]
	if strings.Contains(strings.ToLower(first), "is not installed") {
		return ""
	}
	return first
}

func nonEmptyTrimmedLines(raw string) []string {
	var out []string
	for _, line := range strings.Split(raw, "\n") {
		l := strings.TrimSpace(strings.TrimRight(line, "\r"))
		if l != "" {
			out = append(out, l)
		}
	}
	return out
}
