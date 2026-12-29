package collector

import (
	"bytes"
	"encoding/hex"
	"fmt"
	"net"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

// SwitchProbeStatus 单台交换机只读采集状态
type SwitchProbeStatus struct {
	DeviceID   int64  `json:"device_id"`
	DeviceName string `json:"device_name"`
	MgmtIP     string `json:"mgmt_ip"`
	SubBrand   string `json:"sub_brand"`
	Protocol   string `json:"protocol"`
	OK         bool   `json:"ok"`
	Error      string `json:"error,omitempty"`
	LLDPCount  int    `json:"lldp_count"`
	MacCount   int    `json:"mac_count"`
}

// ExistingLinkBrief 冲突端口当前已有链路摘要
type ExistingLinkBrief struct {
	LinkID     int64  `json:"link_id"`
	Side       string `json:"side"` // "a" | "b"
	PortName   string `json:"port_name"`
	PeerText   string `json:"peer_text"`
	CableKind  string `json:"cable_kind"`
	Status     string `json:"status"`
}

// DiscoveredCandidate 自动发现的候选连线
type DiscoveredCandidate struct {
	Key            string              `json:"key"`
	APortID        int64               `json:"a_port_id"`
	ADeviceID      int64               `json:"a_device_id"`
	ADeviceName    string              `json:"a_device_name"`
	ADeviceType    string              `json:"a_device_type"`
	ARackCode      string              `json:"a_rack_code"`
	APortName      string              `json:"a_port_name"`
	APortKind      string              `json:"a_port_kind"`
	APortSpeedMbps int                 `json:"a_port_speed_mbps"`
	BPortID        int64               `json:"b_port_id"`
	BDeviceID      int64               `json:"b_device_id"`
	BDeviceName    string              `json:"b_device_name"`
	BDeviceType    string              `json:"b_device_type"`
	BRackCode      string              `json:"b_rack_code"`
	BPortName      string              `json:"b_port_name"`
	BPortKind      string              `json:"b_port_kind"`
	BPortSpeedMbps int                 `json:"b_port_speed_mbps"`
	BPortMac       string              `json:"b_port_mac,omitempty"`
	Source         string              `json:"source"`     // lldp_bidirectional, lldp+mac, lldp, mac
	Confidence     string              `json:"confidence"` // high, medium, low
	Status         string              `json:"status"`     // new, exact_match, conflict
	CableKind      string              `json:"cable_kind"`
	Reason         string              `json:"reason"`
	ExistingLinks  []ExistingLinkBrief `json:"existing_links,omitempty"`
}

// DiscoverStats 汇总统计
type DiscoverStats struct {
	TotalSwitches        int `json:"total_switches"`
	OKSwitches           int `json:"ok_switches"`
	NewCount             int `json:"new_count"`
	ConflictCount        int `json:"conflict_count"`
	ExactCount           int `json:"exact_count"`
	UnmatchedSwitchPorts int `json:"unmatched_switch_ports"`
	UnmatchedMACs        int `json:"unmatched_macs"`
}

// DiscoverLinksResponse 自动发现接口返回体
type DiscoverLinksResponse struct {
	Switches   []SwitchProbeStatus              `json:"switches"`
	Candidates []DiscoveredCandidate            `json:"candidates"`
	Stats      DiscoverStats                    `json:"stats"`
	Readiness  *repository.PortReadinessSummary `json:"readiness,omitempty"`
}

// LLDPNeighborEntry 单条解析后的 LLDP 邻居记录
type LLDPNeighborEntry struct {
	LocalPort  string
	ChassisID  string
	PortIDType string
	PortID     string
	PortDesc   string
	SystemName string
	MgmtIP     string
}

// MacTableEntry 单条交换机 MAC 地址表记录
type MacTableEntry struct {
	Mac  string
	Vlan string
	Port string
}

// SwitchRawTelemetry 单台交换机只读采集到的原始拓扑信息
type SwitchRawTelemetry struct {
	DeviceID       int64
	LocalChassisID string
	LocalEth1Mac   string
	SystemName     string
	LLDPNeighbors  []LLDPNeighborEntry
	MacEntries     []MacTableEntry
	Protocol       string
	Err            string
}

var (
	ansiCSIRegex    = regexp.MustCompile(`\x1b\[[0-9;?]*[A-Za-z]`)
	promptLineRegex = regexp.MustCompile(`^(<[^\r\n>]{1,48}>|[A-Za-z0-9_.\-/():]{1,64}[#>])$`)
	h3cPortHeaderRe = regexp.MustCompile(`(?i)^LLDP neighbor-information of port \d+\[([^\]]+)\]:`)
	centecPortHdrRe = regexp.MustCompile(`(?i)^(?:Remote LLDP Information of port|Local Port)\s+([A-Za-z0-9_./-]+)`)
	trailingIdxRe   = regexp.MustCompile(`(\d+)$`)
	ipv4Re          = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	macTokenRe      = regexp.MustCompile(`(?i)^(?:[0-9a-f]{2}[:\-]){5}[0-9a-f]{2}$|^(?:[0-9a-f]{4}[.\-]){2}[0-9a-f]{4}$|^[0-9a-f]{12}$`)
)

// NormalizeMAC 将各种格式 MAC 统一为小写冒号分隔（00:1e:08:22:9e:3c）；非合法 48-bit MAC 返回空串
func NormalizeMAC(raw string) string {
	var hexBuf strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		switch {
		case r >= '0' && r <= '9':
			hexBuf.WriteRune(r)
		case r >= 'a' && r <= 'f':
			hexBuf.WriteRune(r)
		case r >= 'A' && r <= 'F':
			hexBuf.WriteRune(r + ('a' - 'A'))
		case r == ':' || r == '-' || r == '.':
			continue
		default:
			return ""
		}
	}
	s := hexBuf.String()
	if len(s) != 12 {
		return ""
	}
	return s[0:2] + ":" + s[2:4] + ":" + s[4:6] + ":" + s[6:8] + ":" + s[8:10] + ":" + s[10:12]
}

func macToUint64(norm string) (uint64, bool) {
	clean := strings.ReplaceAll(norm, ":", "")
	b, err := hex.DecodeString(clean)
	if err != nil || len(b) != 6 {
		return 0, false
	}
	var v uint64
	for _, x := range b {
		v = (v << 8) | uint64(x)
	}
	return v, true
}

func macDistance(a, b string) (int64, bool) {
	va, ok1 := macToUint64(a)
	vb, ok2 := macToUint64(b)
	if !ok1 || !ok2 {
		return 0, false
	}
	return int64(va) - int64(vb), true
}

// DiscoverCablingLinks 只读登录以太网交换机（Telnet/SSH）抓取 LLDP 与 MAC 表并生成待确认候选连线
func (e *Engine) DiscoverCablingLinks(deviceIDs []int64) (*DiscoverLinksResponse, error) {
	devices, err := e.repo.ListAllDevices()
	if err != nil {
		return nil, err
	}
	ports, err := e.repo.ListAllPorts()
	if err != nil {
		return nil, err
	}
	links, err := e.repo.ListLinks(repository.LinkFilter{})
	if err != nil {
		return nil, err
	}

	targetFilter := map[int64]bool{}
	for _, id := range deviceIDs {
		if id > 0 {
			targetFilter[id] = true
		}
	}

	var switches []*model.Device
	for _, d := range devices {
		if d.Type != model.DeviceTypeSwitch {
			continue
		}
		if len(targetFilter) > 0 && !targetFilter[d.ID] {
			continue
		}
		// 跳过博科 FC 交换机、无管理 IP 或无管理协议的傻瓜交换机
		if strings.TrimSpace(d.MgmtIP) == "" || d.SubBrand == "brocade" || d.SubBrand == "other" {
			continue
		}
		switches = append(switches, d)
	}

	rawBySwitch := make(map[int64]SwitchRawTelemetry, len(switches))
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 6)

	for _, sw := range switches {
		wg.Add(1)
		go func(dev *model.Device) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			cred, _, secret, _ := e.repo.GetDecryptedDeviceCredential(dev.ID)
			raw := e.probeSingleSwitch(dev, cred, secret)
			mu.Lock()
			rawBySwitch[dev.ID] = raw
			mu.Unlock()
		}(sw)
	}
	wg.Wait()

	resp := MatchDiscoveredLinks(devices, ports, links, switches, rawBySwitch)
	if sum, err := e.repo.GetPortReadinessSummary(); err == nil {
		resp.Readiness = sum
	}
	return &resp, nil
}

func (e *Engine) probeSingleSwitch(dev *model.Device, cred *model.DeviceCredential, secret string) SwitchRawTelemetry {
	raw := SwitchRawTelemetry{DeviceID: dev.ID}
	brand := strings.ToLower(strings.TrimSpace(dev.SubBrand))
	if brand == "" {
		v := strings.ToLower(dev.Vendor + " " + dev.Name)
		if strings.Contains(v, "h3c") || strings.Contains(v, "华三") {
			brand = "h3c"
		} else {
			brand = "centec"
		}
	}

	var cmds []string
	if brand == "h3c" {
		cmds = []string{
			"screen-length disable",
			"display lldp local-information",
			"display lldp neighbor-information verbose",
			"display lldp neighbor-information list",
			"display mac-address",
		}
	} else {
		cmds = []string{
			"terminal length 0",
			"show interface eth-0-1",
			"show lldp neighbor",
			"show lldp neighbor brief",
			"show mac address-table",
		}
	}

	useSSH := cred != nil && cred.TerminalProtocol == "ssh" && secret != ""
	var outputs map[string]string
	var err error
	if useSSH {
		raw.Protocol = "ssh"
		port := cred.SSHPort
		if port <= 0 {
			port = 22
		}
		outputs, err = runSSHSwitchCommands(dev.MgmtIP, port, cred.SSHUser, secret, cmds)
	} else {
		raw.Protocol = "telnet"
		port := 23
		user := ""
		if cred != nil {
			user = cred.SSHUser
			if cred.TerminalProtocol == "telnet" && cred.SSHPort > 0 {
				port = cred.SSHPort
			}
		}
		outputs, err = runTelnetSwitchCommands(dev.MgmtIP, port, user, secret, cmds)
	}
	if err != nil {
		raw.Err = err.Error()
		return raw
	}

	if brand == "h3c" {
		raw.LocalChassisID, raw.SystemName = parseH3CLLDPLocal(outputs["display lldp local-information"])
		neighbors := parseH3CLLDPVerbose(outputs["display lldp neighbor-information verbose"])
		if len(neighbors) == 0 {
			neighbors = parseH3CLLDPList(outputs["display lldp neighbor-information list"])
		}
		raw.LLDPNeighbors = neighbors
		raw.MacEntries = parseH3CMacTable(outputs["display mac-address"])
	} else {
		raw.LocalEth1Mac = parseCentecInterfaceMAC(outputs["show interface eth-0-1"])
		raw.LLDPNeighbors = parseCentecLLDPNeighbors(outputs["show lldp neighbor"])
		if len(raw.LLDPNeighbors) == 0 {
			raw.LLDPNeighbors = parseCentecLLDPBriefWithDetail(outputs["show lldp neighbor brief"], outputs["show lldp neighbor"])
		}
		raw.MacEntries = parseCentecMacTable(outputs["show mac address-table"])
	}
	return raw
}

func runTelnetSwitchCommands(ip string, port int, user, secret string, cmds []string) (map[string]string, error) {
	addr := net.JoinHostPort(strings.TrimSpace(ip), strconv.Itoa(port))
	conn, err := net.DialTimeout("tcp", addr, 4*time.Second)
	if err != nil {
		return nil, fmt.Errorf("Telnet 连接失败: %w", err)
	}
	defer conn.Close()

	const (
		iac  byte = 255
		dont byte = 254
		do   byte = 253
		wont byte = 252
		will byte = 251
		sb   byte = 250
		se   byte = 240
	)

	sendRaw := func(b []byte) error {
		_ = conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
		_, e := conn.Write(b)
		return e
	}

	stripControl := func(s string) string {
		s = strings.ReplaceAll(s, "\x00", "")
		s = strings.ReplaceAll(s, "\r", "")
		return ansiCSIRegex.ReplaceAllString(s, "")
	}

	readUntil := func(maxWait time.Duration, expectAuth bool) (string, error) {
		var text bytes.Buffer
		rawBuf := make([]byte, 4096)
		state := 0
		var cmdByte byte
		var sbBuf []byte
		deadline := time.Now().Add(maxWait)
		idleLimit := 550 * time.Millisecond
		if !expectAuth {
			idleLimit = 1800 * time.Millisecond
		}
		lastRead := time.Now()
		lastMoreLen := -1
		moreCount := 0

		for time.Now().Before(deadline) {
			wait := time.Until(deadline)
			if wait > 350*time.Millisecond {
				wait = 350 * time.Millisecond
			}
			_ = conn.SetReadDeadline(time.Now().Add(wait))
			n, err := conn.Read(rawBuf)
			if n > 0 {
				lastRead = time.Now()
				for i := 0; i < n; i++ {
					b := rawBuf[i]
					switch state {
					case 0:
						if b == iac {
							state = 1
						} else {
							text.WriteByte(b)
						}
					case 1:
						switch b {
						case iac:
							text.WriteByte(iac)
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
							case 31: // NAWS
								_ = sendRaw([]byte{iac, will, 31, iac, sb, 31, 0, 200, 0, 60, iac, se})
							case 24, 3:
								_ = sendRaw([]byte{iac, will, opt})
							default:
								_ = sendRaw([]byte{iac, wont, opt})
							}
						case will:
							if opt == 1 || opt == 3 {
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
							if len(sbBuf) >= 2 && sbBuf[0] == 24 && sbBuf[1] == 1 {
								msg := append([]byte{iac, sb, 24, 0}, []byte("xterm")...)
								msg = append(msg, iac, se)
								_ = sendRaw(msg)
							}
							state = 0
						} else {
							state = 3
						}
					}
				}

				cur := stripControl(text.String())
				low := strings.ToLower(cur)
				if expectAuth {
					if strings.Contains(low, "password:") || strings.Contains(low, "login:") || strings.Contains(low, "username:") || strings.Contains(low, "user:") {
						return cur, nil
					}
				}
				tail := cur
				if len(tail) > 80 {
					tail = tail[len(tail)-80:]
				}
				tailLow := strings.ToLower(tail)
				if (strings.Contains(tailLow, "--more--") || strings.Contains(tailLow, "---- more ----")) && len(cur) > lastMoreLen && moreCount < 80 {
					lastMoreLen = len(cur)
					moreCount++
					_ = sendRaw([]byte(" "))
					deadline = time.Now().Add(maxWait)
					continue
				}
				lines := strings.Split(strings.TrimRight(cur, " \t\n"), "\n")
				if len(lines) > 0 {
					last := strings.TrimSpace(lines[len(lines)-1])
					if promptLineRegex.MatchString(last) && (expectAuth || len(lines) >= 2 || strings.Contains(cur, "\n")) {
						return cur, nil
					}
				}
			}
			if err != nil {
				if ne, ok := err.(net.Error); ok && ne.Timeout() {
					if strings.TrimSpace(stripControl(text.String())) != "" && time.Since(lastRead) >= idleLimit {
						return stripControl(text.String()), nil
					}
					continue
				}
				break
			}
		}
		return stripControl(text.String()), nil
	}

	banner, err := readUntil(6*time.Second, true)
	if err != nil {
		return nil, err
	}
	lowBanner := strings.ToLower(banner)
	if strings.Contains(lowBanner, "login:") || strings.Contains(lowBanner, "username:") || strings.Contains(lowBanner, "user:") {
		if strings.TrimSpace(user) == "" {
			return nil, fmt.Errorf("交换机需要登录用户名，请在凭据中配置")
		}
		if err := sendRaw([]byte(user + "\r\n")); err != nil {
			return nil, err
		}
		afterU, _ := readUntil(4*time.Second, true)
		lowBanner = strings.ToLower(afterU)
	}
	if strings.Contains(lowBanner, "password:") {
		if secret == "" {
			return nil, fmt.Errorf("交换机需要登录密码，请在凭据中配置")
		}
		if err := sendRaw([]byte(secret + "\r\n")); err != nil {
			return nil, err
		}
		afterP, _ := readUntil(4*time.Second, true)
		if strings.Contains(strings.ToLower(afterP), "password:") || strings.Contains(strings.ToLower(afterP), "authentication failed") {
			return nil, fmt.Errorf("交换机登录认证失败")
		}
	}

	out := make(map[string]string, len(cmds))
	for _, cmd := range cmds {
		if err := sendRaw([]byte(cmd + "\r\n")); err != nil {
			return out, err
		}
		resp, err := readUntil(8*time.Second, false)
		out[cmd] = resp
		if err != nil {
			return out, err
		}
	}
	return out, nil
}

func runSSHSwitchCommands(ip string, port int, user, secret string, cmds []string) (map[string]string, error) {
	var authMethods []ssh.AuthMethod
	if strings.Contains(secret, "PRIVATE KEY") {
		if signer, err := ssh.ParsePrivateKey([]byte(secret)); err == nil {
			authMethods = append(authMethods, ssh.PublicKeys(signer))
		}
	}
	if secret != "" {
		authMethods = append(authMethods,
			ssh.Password(secret),
			ssh.KeyboardInteractive(func(user, instruction string, questions []string, echos []bool) ([]string, error) {
				ans := make([]string, len(questions))
				for i := range questions {
					ans[i] = secret
				}
				return ans, nil
			}),
		)
	}
	cfg := &ssh.ClientConfig{
		User:            user,
		Auth:            authMethods,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	}
	client, err := ssh.Dial("tcp", net.JoinHostPort(ip, strconv.Itoa(port)), cfg)
	if err != nil {
		return nil, fmt.Errorf("SSH 连接失败: %w", err)
	}
	defer client.Close()

	sess, err := client.NewSession()
	if err != nil {
		return nil, err
	}
	defer sess.Close()
	stdin, err := sess.StdinPipe()
	if err != nil {
		return nil, err
	}
	var stdout bytes.Buffer
	sess.Stdout = &stdout
	sess.Stderr = &stdout
	if err := sess.RequestPty("xterm", 60, 200, ssh.TerminalModes{ssh.ECHO: 0}); err != nil {
		return nil, err
	}
	if err := sess.Shell(); err != nil {
		return nil, err
	}

	out := make(map[string]string, len(cmds))
	time.Sleep(500 * time.Millisecond)
	stdout.Reset()
	for _, c := range cmds {
		mark := fmt.Sprintf("__RACKOPS_END_%d__", time.Now().UnixNano())
		_, _ = stdin.Write([]byte(c + "\n"))
		time.Sleep(1200 * time.Millisecond)
		txt := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(stdout.String(), "\r", ""), "")
		out[c] = txt
		stdout.Reset()
		_ = mark
	}
	return out, nil
}

// ---- Parsers ----

func parseH3CLLDPLocal(out string) (chassisMAC, sysName string) {
	for _, line := range strings.Split(out, "\n") {
		trim := strings.TrimSpace(line)
		if idx := strings.Index(trim, ":"); idx > 0 {
			k := strings.ToLower(strings.TrimSpace(trim[:idx]))
			v := strings.TrimSpace(trim[idx+1:])
			switch {
			case k == "chassis id" && chassisMAC == "":
				if m := NormalizeMAC(v); m != "" {
					chassisMAC = m
				}
			case k == "system name" && sysName == "":
				sysName = v
			}
		}
	}
	return
}

func parseH3CLLDPVerbose(out string) []LLDPNeighborEntry {
	var res []LLDPNeighborEntry
	var curPort string
	var cur *LLDPNeighborEntry

	flush := func() {
		if cur != nil && cur.LocalPort != "" && (cur.ChassisID != "" || cur.PortID != "") {
			res = append(res, *cur)
		}
		cur = nil
	}

	for _, raw := range strings.Split(out, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if m := h3cPortHeaderRe.FindStringSubmatch(line); len(m) == 2 {
			flush()
			curPort = strings.TrimSpace(m[1])
			continue
		}
		if curPort == "" {
			continue
		}
		if strings.HasPrefix(line, "LLDP neighbor index") {
			flush()
			cur = &LLDPNeighborEntry{LocalPort: curPort}
			continue
		}
		if cur == nil {
			continue
		}
		if idx := strings.Index(line, ":"); idx > 0 {
			k := strings.ToLower(strings.TrimSpace(line[:idx]))
			v := strings.TrimSpace(line[idx+1:])
			switch k {
			case "chassis id":
				cur.ChassisID = v
			case "port id type":
				cur.PortIDType = v
			case "port id":
				cur.PortID = v
			case "port description":
				cur.PortDesc = v
			case "system name":
				if v != "-" {
					cur.SystemName = v
				}
			case "management address":
				if m := ipv4Re.FindString(v); m != "" && cur.MgmtIP == "" {
					cur.MgmtIP = m
				}
			}
		}
	}
	flush()
	return res
}

func parseH3CLLDPList(out string) []LLDPNeighborEntry {
	var res []LLDPNeighborEntry
	for _, raw := range strings.Split(out, "\n") {
		fields := strings.Fields(strings.TrimSpace(raw))
		if len(fields) < 3 {
			continue
		}
		lp := fields[0]
		if !strings.Contains(lp, "/") || strings.EqualFold(lp, "Local") {
			continue
		}
		cid := fields[1]
		if NormalizeMAC(cid) == "" && len(fields) < 4 {
			continue
		}
		pid := fields[2]
		sys := ""
		if len(fields) >= 4 && fields[3] != "-" {
			sys = strings.Join(fields[3:], " ")
		}
		res = append(res, LLDPNeighborEntry{
			LocalPort:  lp,
			ChassisID:  cid,
			PortID:     pid,
			SystemName: sys,
		})
	}
	return res
}

func parseH3CMacTable(out string) []MacTableEntry {
	var res []MacTableEntry
	for _, raw := range strings.Split(out, "\n") {
		fields := strings.Fields(strings.TrimSpace(raw))
		if len(fields) < 4 {
			continue
		}
		mac := NormalizeMAC(fields[0])
		if mac == "" {
			continue
		}
		vlan := fields[1]
		port := fields[3]
		if port == "-" || strings.EqualFold(port, "CPU") {
			continue
		}
		res = append(res, MacTableEntry{Mac: mac, Vlan: vlan, Port: port})
	}
	return res
}

func parseCentecInterfaceMAC(out string) string {
	re := regexp.MustCompile(`(?i)address is\s+([0-9a-f.:-]+)`)
	if m := re.FindStringSubmatch(out); len(m) == 2 {
		return NormalizeMAC(m[1])
	}
	return ""
}

func parseCentecLLDPNeighbors(out string) []LLDPNeighborEntry {
	var res []LLDPNeighborEntry
	var curPort string
	var cur *LLDPNeighborEntry

	flush := func() {
		if cur != nil && cur.LocalPort != "" && (cur.ChassisID != "" || cur.PortID != "") {
			res = append(res, *cur)
		}
		cur = nil
	}

	for _, raw := range strings.Split(out, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if m := centecPortHdrRe.FindStringSubmatch(line); len(m) == 2 {
			flush()
			curPort = strings.TrimSpace(m[1])
			continue
		}
		if curPort == "" {
			continue
		}
		if strings.HasPrefix(line, "Neighbor Index") || strings.HasPrefix(line, "Chassis ID type") {
			if cur == nil || cur.ChassisID != "" || cur.PortID != "" {
				flush()
				cur = &LLDPNeighborEntry{LocalPort: curPort}
			}
			continue
		}
		if cur == nil {
			cur = &LLDPNeighborEntry{LocalPort: curPort}
		}
		if idx := strings.Index(line, ":"); idx > 0 {
			k := strings.ToLower(strings.TrimSpace(line[:idx]))
			v := strings.TrimSpace(line[idx+1:])
			switch k {
			case "chassis id":
				cur.ChassisID = v
			case "port id type":
				cur.PortIDType = v
			case "port id":
				cur.PortID = v
			case "port description":
				cur.PortDesc = v
			case "system name":
				if v != "-" {
					cur.SystemName = v
				}
			case "management address", "management ip":
				if m := ipv4Re.FindString(v); m != "" && cur.MgmtIP == "" {
					cur.MgmtIP = m
				}
			}
		}
	}
	flush()
	return res
}

// parseCentecLLDPBriefWithDetail 兼容 CentecOS v7.1（show lldp neighbor 无 Local Port 头，需结合 brief 的 Local Port 关联 detail 的 Chassis/MgmtIP）
func parseCentecLLDPBriefWithDetail(briefOut, detailOut string) []LLDPNeighborEntry {
	var briefs []LLDPNeighborEntry
	var cur *LLDPNeighborEntry
	flushBrief := func() {
		if cur != nil && cur.LocalPort != "" && !strings.Contains(strings.ToLower(cur.LocalPort), "management") {
			if cur.PortID != "" || cur.SystemName != "" {
				briefs = append(briefs, *cur)
			}
		}
		cur = nil
	}
	for _, raw := range strings.Split(briefOut, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "---") {
			continue
		}
		if idx := strings.Index(line, ":"); idx > 0 {
			k := strings.ToLower(strings.TrimSpace(line[:idx]))
			v := strings.TrimSpace(line[idx+1:])
			switch k {
			case "local port":
				flushBrief()
				cur = &LLDPNeighborEntry{LocalPort: v}
			case "remote port":
				if cur != nil {
					cur.PortID = v
				}
			case "system name":
				if cur != nil && v != "-" {
					cur.SystemName = v
				}
			}
		}
	}
	flushBrief()
	if len(briefs) == 0 {
		return nil
	}

	// 解析无 Local Port 头的 detail 块，按 Port ID / System Name 补全 ChassisID 和 MgmtIP
	var details []LLDPNeighborEntry
	var dcur *LLDPNeighborEntry
	flushDet := func() {
		if dcur != nil && (dcur.ChassisID != "" || dcur.PortID != "") {
			details = append(details, *dcur)
		}
		dcur = nil
	}
	for _, raw := range strings.Split(detailOut, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "Remote LLDP Information") || strings.HasPrefix(line, "Chassis ID type") {
			if dcur == nil || dcur.ChassisID != "" || dcur.PortID != "" {
				flushDet()
				dcur = &LLDPNeighborEntry{}
			}
			continue
		}
		if dcur == nil {
			continue
		}
		if idx := strings.Index(line, ":"); idx > 0 {
			k := strings.ToLower(strings.TrimSpace(line[:idx]))
			v := strings.TrimSpace(line[idx+1:])
			switch k {
			case "chassis id":
				dcur.ChassisID = v
			case "port id type":
				dcur.PortIDType = v
			case "port id":
				dcur.PortID = v
			case "port description":
				dcur.PortDesc = v
			case "system name":
				if v != "-" {
					dcur.SystemName = v
				}
			case "management address", "management ip":
				if m := ipv4Re.FindString(v); m != "" && dcur.MgmtIP == "" {
					dcur.MgmtIP = m
				}
			}
		}
	}
	flushDet()

	used := make([]bool, len(details))
	for i := range briefs {
		for j := range details {
			if used[j] {
				continue
			}
			if strings.EqualFold(briefs[i].PortID, details[j].PortID) &&
				(briefs[i].SystemName == "" || details[j].SystemName == "" || strings.EqualFold(briefs[i].SystemName, details[j].SystemName)) {
				briefs[i].ChassisID = details[j].ChassisID
				briefs[i].PortIDType = details[j].PortIDType
				briefs[i].PortDesc = details[j].PortDesc
				briefs[i].MgmtIP = details[j].MgmtIP
				if briefs[i].SystemName == "" {
					briefs[i].SystemName = details[j].SystemName
				}
				used[j] = true
				break
			}
		}
	}
	return briefs
}

func parseCentecMacTable(out string) []MacTableEntry {
	var res []MacTableEntry
	flagSuffixRe := regexp.MustCompile(`\([^)]*\)$`)
	for _, raw := range strings.Split(out, "\n") {
		fields := strings.Fields(strings.TrimSpace(raw))
		if len(fields) < 4 {
			continue
		}
		if _, err := strconv.Atoi(fields[0]); err != nil {
			continue
		}
		mac := NormalizeMAC(fields[1])
		if mac == "" {
			continue
		}
		port := flagSuffixRe.ReplaceAllString(fields[3], "")
		if port == "" || port == "-" || strings.EqualFold(port, "CPU") {
			continue
		}
		res = append(res, MacTableEntry{Mac: mac, Vlan: fields[0], Port: port})
	}
	return res
}

// ---- Matching Logic ----

var poPortChannelRe = regexp.MustCompile(`(?i)^po\d+`)

func isSkippedMgmtOrVirtualPort(name, slot string) bool {
	if strings.EqualFold(slot, "MGMT") || strings.EqualFold(slot, "BMC") {
		return true
	}
	low := strings.ToLower(strings.TrimSpace(name))
	if poPortChannelRe.MatchString(low) {
		return true
	}
	for _, prefix := range []string{
		"mge", "meth", "mgmt", "vlan", "null", "loop",
		"bagg", "ragg", "bond", "eth-trunk",
		"bridge-aggregation", "route-aggregation", "port-channel", "agg",
		"smart-link", "cpu",
	} {
		if strings.HasPrefix(low, prefix) {
			return true
		}
	}
	return false
}

// ResolveSwitchDBPort 将交换机 CLI 接口名（如 WGE1/0/5 / Ten-GigabitEthernet1/0/1 / eth-0-19）映射到库内端口
func ResolveSwitchDBPort(dbPorts []repository.PortGeomRow, cliName string) *repository.PortGeomRow {
	clean := strings.TrimSpace(cliName)
	if clean == "" || strings.Contains(clean, ".") || isSkippedMgmtOrVirtualPort(clean, "") {
		return nil
	}
	for i := range dbPorts {
		if strings.EqualFold(dbPorts[i].Name, clean) {
			return &dbPorts[i]
		}
	}
	// 提取尾部数字（例如 WGE1/0/5 -> 5，Ten-GigabitEthernet1/0/1 -> 1）
	if m := trailingIdxRe.FindStringSubmatch(clean); len(m) == 2 {
		num := m[1]
		candidates := []string{
			"eth-0-" + num,
			"ge" + num,
			"xge" + num,
			"port" + num,
		}
		for _, want := range candidates {
			for i := range dbPorts {
				if strings.EqualFold(dbPorts[i].Name, want) {
					return &dbPorts[i]
				}
			}
		}
	}
	return nil
}

// MatchDiscoveredLinks 综合 LLDP 邻居表与 MAC 地址表计算待确认连线列表
func MatchDiscoveredLinks(
	devices []*model.Device,
	ports []repository.PortGeomRow,
	existingLinks []repository.LinkRow,
	switches []*model.Device,
	rawBySwitch map[int64]SwitchRawTelemetry,
) DiscoverLinksResponse {
	devByID := make(map[int64]*model.Device, len(devices))
	switchByIP := make(map[string]*model.Device)
	for _, d := range devices {
		devByID[d.ID] = d
		if d.Type == model.DeviceTypeSwitch && strings.TrimSpace(d.MgmtIP) != "" {
			switchByIP[strings.TrimSpace(d.MgmtIP)] = d
		}
	}

	portsByDev := make(map[int64][]repository.PortGeomRow)
	portByID := make(map[int64]repository.PortGeomRow, len(ports))
	hostPortByMAC := make(map[string][]repository.PortGeomRow)
	switchPortByMAC := make(map[string][]repository.PortGeomRow)

	for _, p := range ports {
		portsByDev[p.DeviceID] = append(portsByDev[p.DeviceID], p)
		portByID[p.ID] = p
		if norm := NormalizeMAC(p.Mac); norm != "" {
			isSwitchMgmt := p.DeviceType == string(model.DeviceTypeSwitch) &&
				(strings.EqualFold(p.Slot, "MGMT") || strings.EqualFold(p.Name, "MGMT"))
			if p.DeviceType == string(model.DeviceTypeSwitch) && !isSwitchMgmt {
				switchPortByMAC[norm] = append(switchPortByMAC[norm], p)
			} else {
				// 交换机带外 MGMT 口在管理网接入形态上等同于终端主机/BMC，纳入 hostPortByMAC 以支持通过管理交换机 MAC 表自动发现接线
				hostPortByMAC[norm] = append(hostPortByMAC[norm], p)
			}
		}
	}

	// 活跃链路索引（fault 视为已断）
	activeLinksByPort := make(map[int64][]repository.LinkRow)
	for _, l := range existingLinks {
		if l.Status == model.LinkStatusFault {
			continue
		}
		activeLinksByPort[l.APortID] = append(activeLinksByPort[l.APortID], l)
		if l.BPortID != nil {
			activeLinksByPort[*l.BPortID] = append(activeLinksByPort[*l.BPortID], l)
		}
	}

	// 建立交换机 Chassis ID / eth-0-1 MAC 映射表
	switchByChassisMAC := make(map[string]*model.Device)
	centecBaseMACs := make(map[int64]string)
	probeStatuses := make([]SwitchProbeStatus, 0, len(switches))

	for _, sw := range switches {
		raw := rawBySwitch[sw.ID]
		st := SwitchProbeStatus{
			DeviceID:   sw.ID,
			DeviceName: sw.Name,
			MgmtIP:     sw.MgmtIP,
			SubBrand:   sw.SubBrand,
			Protocol:   raw.Protocol,
			OK:         raw.Err == "",
			Error:      raw.Err,
			LLDPCount:  len(raw.LLDPNeighbors),
			MacCount:   len(raw.MacEntries),
		}
		probeStatuses = append(probeStatuses, st)
		if raw.LocalChassisID != "" {
			switchByChassisMAC[raw.LocalChassisID] = sw
		}
		if raw.LocalEth1Mac != "" {
			centecBaseMACs[sw.ID] = raw.LocalEth1Mac
		}
	}

	resolvePeerSwitch := func(nb LLDPNeighborEntry) *model.Device {
		if nb.MgmtIP != "" {
			if d := switchByIP[nb.MgmtIP]; d != nil {
				return d
			}
		}
		cid := NormalizeMAC(nb.ChassisID)
		if cid == "" {
			return nil
		}
		if d := switchByChassisMAC[cid]; d != nil {
			return d
		}
		// 盛科 Chassis ID 通常为 eth-0-1 MAC - 1（或同块内差值 <= 64）
		var best *model.Device
		var bestDist int64 = 1<<62 - 1
		for swID, eth1 := range centecBaseMACs {
			d, ok := macDistance(eth1, cid)
			if !ok {
				continue
			}
			absD := d
			if absD < 0 {
				absD = -absD
			}
			if absD <= 64 && absD < bestDist {
				bestDist = absD
				best = devByID[swID]
			}
		}
		return best
	}

	// 每个交换机端口学到的 MAC 集合与总数
	learnedMacsBySwPort := make(map[int64]map[string]bool)
	for _, sw := range switches {
		raw := rawBySwitch[sw.ID]
		if raw.Err != "" {
			continue
		}
		dbPorts := portsByDev[sw.ID]
		for _, me := range raw.MacEntries {
			sp := ResolveSwitchDBPort(dbPorts, me.Port)
			if sp == nil || isSkippedMgmtOrVirtualPort(sp.Name, sp.Slot) {
				continue
			}
			m := learnedMacsBySwPort[sp.ID]
			if m == nil {
				m = make(map[string]bool)
				learnedMacsBySwPort[sp.ID] = m
			}
			m[me.Mac] = true
		}
	}

	type candDraft struct {
		aPortID    int64
		bPortID    int64
		source     string
		confidence string
		reason     string
	}
	pairMap := make(map[string]*candDraft)
	pairKey := func(p1, p2 int64) string {
		if p1 > p2 {
			p1, p2 = p2, p1
		}
		return fmt.Sprintf("%d-%d", p1, p2)
	}

	lldpSwitchUplink := make(map[int64]bool)
	lldpMatchedSwPort := make(map[int64]bool)
	lldpMatchedHostPort := make(map[int64]bool)

	// Pass 1 & 2: 遍历 LLDP 邻居（交换机↔交换机 + 直报 LLDP 的主机/存储）
	for _, sw := range switches {
		raw := rawBySwitch[sw.ID]
		if raw.Err != "" {
			continue
		}
		dbPorts := portsByDev[sw.ID]
		for _, nb := range raw.LLDPNeighbors {
			pA := ResolveSwitchDBPort(dbPorts, nb.LocalPort)
			if pA == nil || isSkippedMgmtOrVirtualPort(pA.Name, pA.Slot) {
				continue
			}

			// 1) 尝试识别对端交换机
			if peerSw := resolvePeerSwitch(nb); peerSw != nil && peerSw.ID != sw.ID {
				lldpSwitchUplink[pA.ID] = true
				peerPorts := portsByDev[peerSw.ID]
				pB := ResolveSwitchDBPort(peerPorts, nb.PortID)
				if pB == nil && nb.PortDesc != "" {
					pB = ResolveSwitchDBPort(peerPorts, strings.TrimSuffix(nb.PortDesc, " Interface"))
				}
				if pB == nil {
					if pm := NormalizeMAC(nb.PortID); pm != "" {
						for i := range peerPorts {
							if NormalizeMAC(peerPorts[i].Mac) == pm {
								pB = &peerPorts[i]
								break
							}
						}
					}
				}
				if pB != nil && pB.ID != pA.ID {
					k := pairKey(pA.ID, pB.ID)
					if existing := pairMap[k]; existing != nil {
						existing.source = "lldp_bidirectional"
						existing.confidence = "high"
						existing.reason = fmt.Sprintf("双向 LLDP 互认（%s ↔ %s）", pA.Name, pB.Name)
					} else {
						pairMap[k] = &candDraft{
							aPortID:    pA.ID,
							bPortID:    pB.ID,
							source:     "lldp",
							confidence: "high",
							reason:     fmt.Sprintf("LLDP 邻居发现对端交换机 %s:%s", peerSw.Name, pB.Name),
						}
					}
				}
				continue
			}

			// 2) 尝试用 LLDP 邻居 MAC（Port ID 或 Chassis ID + 端口名）匹配服务器/存储网口
			var hostMatch *repository.PortGeomRow
			if pm := NormalizeMAC(nb.PortID); pm != "" {
				if hits := hostPortByMAC[pm]; len(hits) == 1 {
					hostMatch = &hits[0]
				}
			}
			if hostMatch == nil {
				if cm := NormalizeMAC(nb.ChassisID); cm != "" {
					if hits := hostPortByMAC[cm]; len(hits) > 0 {
						devPorts := portsByDev[hits[0].DeviceID]
						pidLow := strings.ToLower(strings.TrimSpace(nb.PortID))
						for i := range devPorts {
							pLow := strings.ToLower(devPorts[i].Name)
							if pLow != "" && (pidLow == pLow || strings.Contains(pidLow, pLow)) {
								hostMatch = &devPorts[i]
								break
							}
						}
						if hostMatch == nil && len(hits) == 1 {
							if macSet := learnedMacsBySwPort[pA.ID]; macSet != nil && macSet[cm] {
								hostMatch = &hits[0]
							} else if pidLow == "" || macTokenRe.MatchString(pidLow) {
								hostMatch = &hits[0]
							}
						}
					}
				}
			}
			if hostMatch != nil {
				lldpMatchedSwPort[pA.ID] = true
				lldpMatchedHostPort[hostMatch.ID] = true
				src := "lldp"
				reason := fmt.Sprintf("LLDP 邻居匹配主机网卡 MAC (%s)", hostMatch.Mac)
				if macSet := learnedMacsBySwPort[pA.ID]; macSet != nil {
					if norm := NormalizeMAC(hostMatch.Mac); norm != "" && macSet[norm] {
						src = "lldp+mac"
						reason = fmt.Sprintf("LLDP 邻居 + MAC 表双重验证 (%s)", hostMatch.Mac)
					}
				}
				k := pairKey(pA.ID, hostMatch.ID)
				if pairMap[k] == nil {
					pairMap[k] = &candDraft{
						aPortID:    pA.ID,
						bPortID:    hostMatch.ID,
						source:     src,
						confidence: "high",
						reason:     reason,
					}
				}
			}
		}
	}

	// Pass 3: MAC 地址表兜底匹配（针对未开 LLDP 的主机/存储或 LLDP 邻居数为 0 的交换机）
	type macCandidate struct {
		swPort   repository.PortGeomRow
		hostPort repository.PortGeomRow
		rawMacs  int
	}
	byHostPort := make(map[int64][]macCandidate)

	for _, sw := range switches {
		raw := rawBySwitch[sw.ID]
		if raw.Err != "" {
			continue
		}
		for _, sp := range portsByDev[sw.ID] {
			if lldpSwitchUplink[sp.ID] || lldpMatchedSwPort[sp.ID] || isSkippedMgmtOrVirtualPort(sp.Name, sp.Slot) {
				continue
			}
			macSet := learnedMacsBySwPort[sp.ID]
			if len(macSet) == 0 {
				continue
			}
			matchedPorts := make(map[int64]repository.PortGeomRow)
			matchedDevs := make(map[int64]bool)
			for m := range macSet {
				for _, hp := range hostPortByMAC[m] {
					if hp.DeviceID == sw.ID {
						continue
					}
					matchedPorts[hp.ID] = hp
					matchedDevs[hp.DeviceID] = true
				}
			}
			// 仅当该口命中的库内设备与网口唯一（排除交换机级联口学到多台主机 MAC）时才产生候选
			if len(matchedDevs) == 1 && len(matchedPorts) == 1 {
				for _, hp := range matchedPorts {
					if lldpMatchedHostPort[hp.ID] {
						continue
					}
					byHostPort[hp.ID] = append(byHostPort[hp.ID], macCandidate{
						swPort:   sp,
						hostPort: hp,
						rawMacs:  len(macSet),
					})
				}
			}
		}
	}

	for _, list := range byHostPort {
		if len(list) == 0 {
			continue
		}
		sort.Slice(list, func(i, j int) bool {
			if list[i].rawMacs != list[j].rawMacs {
				return list[i].rawMacs < list[j].rawMacs
			}
			return list[i].swPort.ID < list[j].swPort.ID
		})
		best := list[0]
		conf := "medium"
		reason := fmt.Sprintf("MAC 地址表唯一匹配（%s，该口共学到 %d 个 MAC）", best.hostPort.Mac, best.rawMacs)
		if best.rawMacs == 1 && len(list) == 1 {
			conf = "high"
		} else if len(list) > 1 && list[1].rawMacs == best.rawMacs {
			conf = "low"
			reason = fmt.Sprintf("多台交换机口同时仅学到该 MAC（%s），当前选 %s:%s，请核实是否经过未管理交换机", best.hostPort.Mac, best.swPort.DeviceName, best.swPort.Name)
		} else if best.rawMacs > 8 {
			conf = "low"
			reason = fmt.Sprintf("MAC 地址表匹配（%s），但该口学到 %d 个 MAC，可能为级联/多虚机口，请人工确认", best.hostPort.Mac, best.rawMacs)
		}
		k := pairKey(best.swPort.ID, best.hostPort.ID)
		if pairMap[k] == nil {
			pairMap[k] = &candDraft{
				aPortID:    best.swPort.ID,
				bPortID:    best.hostPort.ID,
				source:     "mac",
				confidence: conf,
				reason:     reason,
			}
		}
	}

	// Pass 4: 规范化端点顺序（交换机在 A 侧）、对比已有链路并输出
	candidates := make([]DiscoveredCandidate, 0, len(pairMap))
	var stats DiscoverStats
	stats.TotalSwitches = len(probeStatuses)
	for _, st := range probeStatuses {
		if st.OK {
			stats.OKSwitches++
		}
	}

	describePeer := func(l repository.LinkRow, selfPortID int64) string {
		if l.APortID == selfPortID {
			if l.BPortID != nil {
				return fmt.Sprintf("%s:%s", l.BDeviceName, l.BPortName)
			}
			return l.BExternal
		}
		return fmt.Sprintf("%s:%s", l.ADeviceName, l.APortName)
	}

	// 统计交换机单挂/少挂接入端口上未匹配到库内任何设备 MAC 的数量，用于前端可解释提示
	for _, sw := range switches {
		raw := rawBySwitch[sw.ID]
		if raw.Err != "" {
			continue
		}
		for _, sp := range portsByDev[sw.ID] {
			if lldpSwitchUplink[sp.ID] || lldpMatchedSwPort[sp.ID] || isSkippedMgmtOrVirtualPort(sp.Name, sp.Slot) {
				continue
			}
			macSet := learnedMacsBySwPort[sp.ID]
			if len(macSet) == 0 || len(macSet) > 8 {
				continue
			}
			hasMatched := false
			for m := range macSet {
				if len(hostPortByMAC[m]) > 0 || len(switchPortByMAC[m]) > 0 {
					hasMatched = true
					break
				}
			}
			if !hasMatched {
				stats.UnmatchedSwitchPorts++
				stats.UnmatchedMACs += len(macSet)
			}
		}
	}

	for key, d := range pairMap {
		pA, okA := portByID[d.aPortID]
		pB, okB := portByID[d.bPortID]
		if !okA || !okB {
			continue
		}
		// 让服务器/存储统一在 B 侧，交换机在 A 侧；两台交换机按 device_id 小的在 A 侧
		if pA.DeviceType != string(model.DeviceTypeSwitch) && pB.DeviceType == string(model.DeviceTypeSwitch) {
			pA, pB = pB, pA
		} else if pA.DeviceType == string(model.DeviceTypeSwitch) && pB.DeviceType == string(model.DeviceTypeSwitch) && pA.DeviceID > pB.DeviceID {
			pA, pB = pB, pA
		}

		var existing []ExistingLinkBrief
		exactMatch := false
		for _, l := range activeLinksByPort[pA.ID] {
			if l.BPortID != nil && ((l.APortID == pA.ID && *l.BPortID == pB.ID) || (l.APortID == pB.ID && *l.BPortID == pA.ID)) {
				exactMatch = true
			} else {
				existing = append(existing, ExistingLinkBrief{
					LinkID:    l.ID,
					Side:      "a",
					PortName:  pA.Name,
					PeerText:  describePeer(l, pA.ID),
					CableKind: l.CableKind,
					Status:    l.Status,
				})
			}
		}
		for _, l := range activeLinksByPort[pB.ID] {
			if l.BPortID != nil && ((l.APortID == pA.ID && *l.BPortID == pB.ID) || (l.APortID == pB.ID && *l.BPortID == pA.ID)) {
				exactMatch = true
			} else {
				existing = append(existing, ExistingLinkBrief{
					LinkID:    l.ID,
					Side:      "b",
					PortName:  pB.Name,
					PeerText:  describePeer(l, pB.ID),
					CableKind: l.CableKind,
					Status:    l.Status,
				})
			}
		}

		status := "new"
		if len(existing) > 0 {
			status = "conflict"
			stats.ConflictCount++
		} else if exactMatch {
			status = "exact_match"
			stats.ExactCount++
		} else {
			stats.NewCount++
		}

		cable := inferCableKind(pA, pB)
		candidates = append(candidates, DiscoveredCandidate{
			Key:            key,
			APortID:        pA.ID,
			ADeviceID:      pA.DeviceID,
			ADeviceName:    pA.DeviceName,
			ADeviceType:    pA.DeviceType,
			ARackCode:      pA.RackCode,
			APortName:      pA.Name,
			APortKind:      pA.Kind,
			APortSpeedMbps: pA.SpeedMbps,
			BPortID:        pB.ID,
			BDeviceID:      pB.DeviceID,
			BDeviceName:    pB.DeviceName,
			BDeviceType:    pB.DeviceType,
			BRackCode:      pB.RackCode,
			BPortName:      pB.Name,
			BPortKind:      pB.Kind,
			BPortSpeedMbps: pB.SpeedMbps,
			BPortMac:       pB.Mac,
			Source:         d.source,
			Confidence:     d.confidence,
			Status:         status,
			CableKind:      cable,
			Reason:         d.reason,
			ExistingLinks:  existing,
		})
	}

	statusRank := map[string]int{"new": 0, "conflict": 1, "exact_match": 2}
	confRank := map[string]int{"high": 0, "medium": 1, "low": 2}
	sort.Slice(candidates, func(i, j int) bool {
		if statusRank[candidates[i].Status] != statusRank[candidates[j].Status] {
			return statusRank[candidates[i].Status] < statusRank[candidates[j].Status]
		}
		if confRank[candidates[i].Confidence] != confRank[candidates[j].Confidence] {
			return confRank[candidates[i].Confidence] < confRank[candidates[j].Confidence]
		}
		if candidates[i].ADeviceName != candidates[j].ADeviceName {
			return candidates[i].ADeviceName < candidates[j].ADeviceName
		}
		return candidates[i].APortName < candidates[j].APortName
	})

	sort.Slice(probeStatuses, func(i, j int) bool {
		return probeStatuses[i].DeviceID < probeStatuses[j].DeviceID
	})

	return DiscoverLinksResponse{
		Switches:   probeStatuses,
		Candidates: candidates,
		Stats:      stats,
	}
}

func inferCableKind(a, b repository.PortGeomRow) string {
	if a.Kind == model.PortKindRJ45 || b.Kind == model.PortKindRJ45 || a.Media == model.PortMediaCopper || b.Media == model.PortMediaCopper {
		return "cat6a"
	}
	spd := a.SpeedMbps
	if b.SpeedMbps > spd {
		spd = b.SpeedMbps
	}
	if spd >= 40000 {
		return "om4"
	}
	return "om3"
}
