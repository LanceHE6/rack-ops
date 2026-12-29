package collector

import (
	"fmt"
	"log"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/LanceHE6/rackops/internal/model"
)

var (
	centecPortNameRe = regexp.MustCompile(`(?i)^eth-(\d+)-(\d+)(?:/(\d+))?$`)
	// 华三物理业务口（刻意排除 MGE / M-GE 带外管理口、Vlan、BAGG、LoopBack 等）
	h3cPhysPortRe = regexp.MustCompile(`(?i)^(HGE|FGE|WGE|25GE|XGE|GE|HundredGigE|FortyGigE|Twenty-FiveGigE|Ten-GigabitEthernet|GigabitEthernet)(\d+(?:/\d+)+)$`)
	// 迪普（DPtech ConPlat）物理业务口（如 twenty-fivegige0_0、hundredgige0_32、tengige0_1、gige0_1；排除 bond/vlan/loopback/mgmt）
	dptechPhysPortRe = regexp.MustCompile(`(?i)^(hundredgige|fortygige|twenty-fivegige|tengige|gige|eth|ethernet)(\d+(?:[/_]\d+)+)$`)
	portSuffixNums   = regexp.MustCompile(`(\d+(?:[/\-_]\d+)*)$`)
	// 博科 switchshow 行格式：Index [Slot] Port Address [Media] Speed State Proto
	// 兼容 Media 为空（未插模块时为空白或 --）以及多种 Speed（N16 / 16G / AN / 8G / N32）
	brocadeRowRe = regexp.MustCompile(`^\s*(\d+)\s+(?:(\d+)\s+)?(\d+)\s+[0-9a-fA-F]{6}\s+(?:(id|cu|--)\s+)?((?:N|AN|\d+)[0-9A-Za-z]*)\s+(\S+)\s+FC\b`)
	speedNumUnitRe = regexp.MustCompile(`(?i)(\d+)\s*(g|m)`)
	switchMgmtMacRe = regexp.MustCompile(`(?i)(?:hardware\s+address(?:\s+is)?|address\s+is|hw\s*addr|hwaddr|mac(?:\s+address)?|ether)\s*[:=]?\s*([0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}|[0-9a-f]{4}[.-][0-9a-f]{4}[.-][0-9a-f]{4})`)
)

// parseSwitchMgmtMAC 从交换机带外管理口详情回显中提取并标准化 MAC 地址
func parseSwitchMgmtMAC(out string) string {
	clean := ansiCSIRegex.ReplaceAllString(out, "")
	for _, line := range strings.Split(clean, "\n") {
		if m := switchMgmtMacRe.FindStringSubmatch(line); len(m) == 2 {
			if mac := NormalizeMAC(m[1]); mac != "" && mac != "00:00:00:00:00:00" {
				return mac
			}
		}
	}
	return ""
}

// lookupLocalARPMAC 兜底从采集机本地 /proc/net/arp 缓存读取同网段交换机管理 IP 的 MAC 地址
func lookupLocalARPMAC(ip string) string {
	target := strings.TrimSpace(ip)
	if target == "" {
		return ""
	}
	raw, err := os.ReadFile("/proc/net/arp")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 4 && fields[0] == target {
			if mac := NormalizeMAC(fields[3]); mac != "" && mac != "00:00:00:00:00:00" {
				return mac
			}
		}
	}
	return ""
}

func detectSwitchBrand(dev *model.Device) string {
	brand := strings.ToLower(strings.TrimSpace(dev.SubBrand))
	if brand != "" && brand != "other" {
		return brand
	}
	v := strings.ToLower(dev.Vendor + " " + dev.Name + " " + dev.Model)
	switch {
	case strings.Contains(v, "h3c") || strings.Contains(v, "华三"):
		return "h3c"
	case strings.Contains(v, "dptech") || strings.Contains(v, "迪普") || strings.Contains(v, "lsw"):
		return "dptech"
	case strings.Contains(v, "brocade") || strings.Contains(v, "博科") || strings.Contains(v, "fc-sw"):
		return "brocade"
	default:
		return "centec"
	}
}

func parseSpeedTokenMbps(token string) int {
	t := strings.TrimSpace(token)
	if t == "" || strings.EqualFold(t, "auto") || t == "--" || t == "-" {
		return 0
	}
	// 去除 H3C/Centec 常见的 a- / (a) 前缀后缀
	t = strings.TrimPrefix(strings.ToLower(t), "a-")
	t = strings.TrimSuffix(t, "(a)")
	// 博科 FC 交换机速率格式如 N16 / N32 / N8 / N64（单位为 Gbps）
	if strings.HasPrefix(t, "n") {
		if n, err := strconv.Atoi(strings.TrimPrefix(t, "n")); err == nil && n > 0 {
			return n * 1000
		}
	}
	if m := speedNumUnitRe.FindStringSubmatch(t); len(m) == 3 {
		n, _ := strconv.Atoi(m[1])
		if strings.EqualFold(m[2], "g") {
			return n * 1000
		}
		return n
	}
	if n, err := strconv.Atoi(t); err == nil && n > 0 {
		return n
	}
	return 0
}

func inferSwitchPortKindMedia(speedMbps int, typeHint string) (string, string) {
	hint := strings.ToLower(strings.TrimSpace(typeHint))
	isCopper := strings.Contains(hint, "base-t") ||
		strings.Contains(hint, "copper") ||
		strings.Contains(hint, "rj45") ||
		strings.Contains(hint, "tx")

	if isCopper && speedMbps <= 10000 {
		return model.PortKindRJ45, model.PortMediaCopper
	}
	switch {
	case speedMbps >= 100000:
		return model.PortKindQSFP28, model.PortMediaFiber
	case speedMbps >= 40000:
		return model.PortKindQSFP, model.PortMediaFiber
	case speedMbps >= 25000:
		return model.PortKindSFP28, model.PortMediaFiber
	case speedMbps >= 10000:
		return model.PortKindSFPPlus, model.PortMediaFiber
	default:
		if strings.Contains(hint, "sfp") || strings.Contains(hint, "base-sx") ||
			strings.Contains(hint, "base-lx") || strings.Contains(hint, "base-x") ||
			strings.Contains(hint, "fiber") {
			return model.PortKindSFP, model.PortMediaFiber
		}
		return model.PortKindRJ45, model.PortMediaCopper
	}
}

func sortPortsByTrailingIndex(ports []model.DevicePort) {
	// 仅解析端口名尾部槽位/序号段（如 25GE1/0/1 -> 1,0,1；HGE1/0/49 -> 1,0,49），避免前缀 "25" 干扰排序
	extractNums := func(name string) (int, int, int) {
		suffix := name
		if m := portSuffixNums.FindStringSubmatch(name); len(m) == 2 {
			suffix = m[1]
		}
		re := regexp.MustCompile(`\d+`)
		ms := re.FindAllString(suffix, -1)
		var a, b, c int
		if len(ms) >= 1 {
			a, _ = strconv.Atoi(ms[0])
		}
		if len(ms) >= 2 {
			b, _ = strconv.Atoi(ms[1])
		}
		if len(ms) >= 3 {
			c, _ = strconv.Atoi(ms[2])
		}
		return a, b, c
	}
	sort.Slice(ports, func(i, j int) bool {
		a1, b1, c1 := extractNums(ports[i].Name)
		a2, b2, c2 := extractNums(ports[j].Name)
		if a1 != a2 {
			return a1 < a2
		}
		if b1 != b2 {
			return b1 < b2
		}
		if c1 != c2 {
			return c1 < c2
		}
		return ports[i].Name < ports[j].Name
	})
	for i := range ports {
		ports[i].Seq = i + 1
	}
}

// parseCentecInterfaceStatus 解析盛科交换机 `show interface status` 输出
func parseCentecInterfaceStatus(out, source string) []model.DevicePort {
	seen := make(map[string]bool)
	var ports []model.DevicePort
	for _, rawLine := range strings.Split(out, "\n") {
		line := strings.TrimSpace(ansiCSIRegex.ReplaceAllString(rawLine, ""))
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		name := fields[0]
		if !centecPortNameRe.MatchString(name) {
			continue
		}
		key := strings.ToLower(name)
		if seen[key] {
			continue
		}
		seen[key] = true

		statusTok := strings.ToLower(fields[1])
		linkStatus := "unknown"
		switch {
		case statusTok == "up" || statusTok == "connected":
			linkStatus = "up"
		case strings.Contains(statusTok, "down") || statusTok == "notconnect" || statusTok == "disabled" || statusTok == "err-disabled":
			linkStatus = "down"
		}

		// 从后续列提取速率与介质类型提示
		speedMbps := 0
		typeHint := ""
		if len(fields) >= 6 {
			// 标准 6+ 列：Port Status Vlan Duplex Speed Type...
			speedMbps = parseSpeedTokenMbps(fields[4])
			typeHint = strings.Join(fields[5:], " ")
		} else {
			for _, tok := range fields[2:] {
				if speedMbps == 0 {
					if sp := parseSpeedTokenMbps(tok); sp >= 100 {
						speedMbps = sp
					}
				}
			}
			typeHint = strings.Join(fields[2:], " ")
		}

		speedExplicit := speedMbps > 0
		if speedMbps == 0 {
			upperHint := strings.ToUpper(typeHint)
			switch {
			case strings.Contains(upperHint, "100G"):
				speedMbps = 100000
				speedExplicit = true
			case strings.Contains(upperHint, "40G"):
				speedMbps = 40000
				speedExplicit = true
			case strings.Contains(upperHint, "25G"):
				speedMbps = 25000
				speedExplicit = true
			case strings.Contains(upperHint, "10G"):
				speedMbps = 10000
				speedExplicit = true
			case strings.Contains(upperHint, "1000") || strings.Contains(upperHint, "1G"):
				speedMbps = 1000
				speedExplicit = true
			}
		}

		kind, media := inferSwitchPortKindMedia(speedMbps, typeHint)
		if !speedExplicit {
			// 未协商（down/auto 且无明确介质类型）先置 0，待同端口排排序后向相邻端口继承规格
			speedMbps = 0
		}
		adapter := "eth-0-"
		if idx := strings.LastIndex(name, "-"); idx > 0 {
			adapter = name[:idx+1]
		}

		ports = append(ports, model.DevicePort{
			Name:       name,
			Kind:       kind,
			SpeedMbps:  speedMbps,
			Media:      media,
			Source:     source,
			Adapter:    adapter,
			LinkStatus: linkStatus,
		})
	}
	sortPortsByTrailingIndex(ports)

	// 对 down/auto 未能识别速率的端口，按左右相邻同排端口规格回填（避免万兆光口槽位因未插线被误判成千兆电口）
	for i := range ports {
		if ports[i].SpeedMbps > 0 {
			continue
		}
		var donor *model.DevicePort
		if i > 0 && ports[i-1].Adapter == ports[i].Adapter && ports[i-1].SpeedMbps > 0 {
			donor = &ports[i-1]
		} else if i+1 < len(ports) && ports[i+1].Adapter == ports[i].Adapter && ports[i+1].SpeedMbps > 0 {
			donor = &ports[i+1]
		}
		if donor != nil {
			ports[i].SpeedMbps = donor.SpeedMbps
			ports[i].Kind = donor.Kind
			ports[i].Media = donor.Media
		} else {
			ports[i].SpeedMbps = 1000
			ports[i].Kind = model.PortKindRJ45
			ports[i].Media = model.PortMediaCopper
		}
	}
	return ports
}

func normalizeH3CShortPortName(prefix, nums string) (name string, defaultSpeed int, defaultMedia string) {
	switch strings.ToUpper(prefix) {
	case "HGE", "HUNDREDGIGE":
		return "HGE" + nums, 100000, model.PortMediaFiber
	case "FGE", "FORTYGIGE":
		return "FGE" + nums, 40000, model.PortMediaFiber
	case "25GE", "WGE", "TWENTY-FIVEGIGE":
		return "25GE" + nums, 25000, model.PortMediaFiber
	case "XGE", "TEN-GIGABITETHERNET":
		return "XGE" + nums, 10000, model.PortMediaFiber
	case "MGE":
		return "MGE" + nums, 2500, model.PortMediaCopper
	default:
		return "GE" + nums, 1000, model.PortMediaCopper
	}
}

// parseH3CInterfaceBrief 解析华三 Comware `display interface brief` 输出
func parseH3CInterfaceBrief(out, source string) []model.DevicePort {
	seen := make(map[string]bool)
	var ports []model.DevicePort
	for _, rawLine := range strings.Split(out, "\n") {
		line := strings.TrimSpace(ansiCSIRegex.ReplaceAllString(rawLine, ""))
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		m := h3cPhysPortRe.FindStringSubmatch(fields[0])
		if len(m) != 3 {
			continue
		}
		name, defaultSpeed, defaultMedia := normalizeH3CShortPortName(m[1], m[2])
		if seen[name] {
			continue
		}
		seen[name] = true

		linkTok := strings.ToUpper(fields[1])
		linkStatus := "unknown"
		switch {
		case linkTok == "UP":
			linkStatus = "up"
		case linkTok == "DOWN" || linkTok == "ADM" || strings.Contains(linkTok, "DOWN"):
			linkStatus = "down"
		}

		speedMbps := 0
		if len(fields) >= 3 {
			speedMbps = parseSpeedTokenMbps(fields[2])
		}
		if speedMbps == 0 {
			speedMbps = defaultSpeed
		}

		hint := ""
		if defaultMedia == model.PortMediaFiber {
			hint = "fiber"
		} else {
			hint = "copper"
		}
		kind, media := inferSwitchPortKindMedia(speedMbps, hint)
		adapter := strings.TrimRight(name, "0123456789")

		ports = append(ports, model.DevicePort{
			Name:       name,
			Kind:       kind,
			SpeedMbps:  speedMbps,
			Media:      media,
			Source:     source,
			Adapter:    adapter,
			LinkStatus: linkStatus,
		})
	}
	sortPortsByTrailingIndex(ports)
	return ports
}

// parseDPtechInterfaceStatus 解析迪普交换机（ConPlat）`show interface status` 输出
// 示例行：
//   twenty-fivegige0_0       25000M        0%       0%   full     disable  up     1-4094   twenty-fivegige0_0
//   hundredgige0_32          100000M       0%       0%   unknown  unknown  down   1        hundredgige0_32
func parseDPtechInterfaceStatus(out, source string) []model.DevicePort {
	seen := make(map[string]bool)
	var ports []model.DevicePort
	for _, rawLine := range strings.Split(out, "\n") {
		line := strings.TrimSpace(ansiCSIRegex.ReplaceAllString(rawLine, ""))
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		m := dptechPhysPortRe.FindStringSubmatch(fields[0])
		if len(m) != 3 {
			continue
		}
		name := fields[0]
		key := strings.ToLower(name)
		if seen[key] {
			continue
		}
		seen[key] = true

		prefix := strings.ToLower(m[1])
		defaultSpeed := 1000
		defaultHint := "copper"
		switch prefix {
		case "hundredgige":
			defaultSpeed = 100000
			defaultHint = "fiber"
		case "fortygige":
			defaultSpeed = 40000
			defaultHint = "fiber"
		case "twenty-fivegige":
			defaultSpeed = 25000
			defaultHint = "fiber"
		case "tengige":
			defaultSpeed = 10000
			defaultHint = "fiber"
		case "gige":
			defaultSpeed = 1000
			defaultHint = "copper"
		}

		speedMbps := parseSpeedTokenMbps(fields[1])
		if speedMbps == 0 {
			speedMbps = defaultSpeed
		}

		linkStatus := "unknown"
		// 标准列：port-name speed inuti oututi duplex auto state VLAN description
		if len(fields) >= 7 {
			st := strings.ToLower(fields[6])
			switch {
			case st == "up":
				linkStatus = "up"
			case strings.Contains(st, "down"):
				linkStatus = "down"
			}
		} else {
			for _, tok := range fields[1:] {
				st := strings.ToLower(tok)
				if st == "up" {
					linkStatus = "up"
					break
				}
				if st == "down" || strings.Contains(st, "down") {
					linkStatus = "down"
					break
				}
			}
		}

		kind, media := inferSwitchPortKindMedia(speedMbps, defaultHint)
		adapter := strings.TrimRight(name, "0123456789")

		ports = append(ports, model.DevicePort{
			Name:       name,
			Kind:       kind,
			SpeedMbps:  speedMbps,
			Media:      media,
			Source:     source,
			Adapter:    adapter,
			LinkStatus: linkStatus,
		})
	}
	sortPortsByTrailingIndex(ports)
	return ports
}

// parseBrocadeSwitchShow 解析博科 FC 交换机 `switchshow` 输出
func parseBrocadeSwitchShow(out, source string) []model.DevicePort {
	seen := make(map[string]bool)
	var ports []model.DevicePort
	for _, rawLine := range strings.Split(out, "\n") {
		line := strings.TrimSpace(ansiCSIRegex.ReplaceAllString(rawLine, ""))
		m := brocadeRowRe.FindStringSubmatch(line)
		if len(m) < 7 {
			continue
		}
		indexStr := m[1]
		speedTok := m[5]
		stateTok := strings.ToLower(m[6])

		name := "port" + indexStr
		if seen[name] {
			continue
		}
		seen[name] = true

		speedMbps := parseSpeedTokenMbps(speedTok)
		if speedMbps == 0 {
			speedMbps = 16000
		}

		linkStatus := "down"
		if stateTok == "online" {
			linkStatus = "up"
		}

		ports = append(ports, model.DevicePort{
			Name:       name,
			Kind:       model.PortKindLC,
			SpeedMbps:  speedMbps,
			Media:      model.PortMediaFiber,
			Source:     source,
			Adapter:    "port",
			LinkStatus: linkStatus,
		})
	}
	sortPortsByTrailingIndex(ports)
	return ports
}

// switchProbeResult 交换机端口、聚合组与三层 SVI IP 的只读探测结果
type switchProbeResult struct {
	Ports       []model.DevicePort
	Bonds       []model.DeviceBondGroup
	SVIIPs      []model.SVIIP
	Source      string
	HasBondScan bool
	HasSVIScan  bool
}

// computeSwitchScanFlags 仅当对应只读命令返回了有效非错误回显时才允许覆盖库内既有聚合组 / SVI IP，
// 防止命令不支持、报错或空回显误清历史记录。
func computeSwitchScanFlags(brand, aggOut, ipOut string) (hasBondScan, hasSVIScan bool) {
	if brand == "brocade" {
		return false, false
	}
	return !isCLIErrorOutput(aggOut), !isCLIErrorOutput(ipOut)
}

// alignSwitchPortsToExisting 若交换机库里已存在按 eth-0-N 建好的端口（例如历史手工录入且已有连线），
// 将新探测到的端口（如华三 25GE1/0/1、XGE1/0/1）按尾号映射到已有端口名，原地更新状态与速率而不产生两套重复端口。
func alignSwitchPortsToExisting(probed []model.DevicePort, existing []model.DevicePort) []model.DevicePort {
	ports, _ := alignSwitchPortsAndBonds(probed, nil, existing)
	return ports
}

// alignSwitchPortsAndBonds 按已有端口名对齐探测端口，并对聚合组成员端口名应用同一映射。
func alignSwitchPortsAndBonds(probed []model.DevicePort, bonds []model.DeviceBondGroup, existing []model.DevicePort) ([]model.DevicePort, []model.DeviceBondGroup) {
	if len(probed) == 0 || len(existing) == 0 {
		return probed, bonds
	}
	existingExact := make(map[string]bool, len(existing))
	ethByNum := make(map[int]string)
	for _, p := range existing {
		existingExact[p.Name] = true
		if m := centecPortNameRe.FindStringSubmatch(p.Name); len(m) >= 3 && m[1] == "0" && m[3] == "" {
			if n, err := strconv.Atoi(m[2]); err == nil && n > 0 {
				ethByNum[n] = p.Name
			}
		}
	}
	if len(ethByNum) == 0 {
		return probed, bonds
	}

	nameMap := make(map[string]string, len(probed))
	out := make([]model.DevicePort, 0, len(probed))
	seen := make(map[string]bool, len(probed))
	for _, p := range probed {
		origName := p.Name
		if !strings.EqualFold(p.Name, "MGMT") && !existingExact[p.Name] {
			if m := trailingDigitsRe.FindStringSubmatch(p.Name); len(m) == 2 {
				if n, err := strconv.Atoi(m[1]); err == nil {
					if mapped, ok := ethByNum[n]; ok {
						p.Name = mapped
						p.Adapter = "eth-0-"
					}
				}
			}
		}
		nameMap[strings.ToLower(origName)] = p.Name
		if seen[p.Name] {
			continue
		}
		seen[p.Name] = true
		out = append(out, p)
	}
	sortPortsByTrailingIndex(out)

	if len(bonds) == 0 {
		return out, bonds
	}
	alignedBonds := make([]model.DeviceBondGroup, len(bonds))
	for i, b := range bonds {
		aligned := b
		if len(b.Members) > 0 {
			remapped := make([]string, 0, len(b.Members))
			memSeen := make(map[string]bool, len(b.Members))
			for _, m := range b.Members {
				target := m
				if mapped, ok := nameMap[strings.ToLower(strings.TrimSpace(m))]; ok && mapped != "" {
					target = mapped
				} else if !existingExact[m] {
					if dm := trailingDigitsRe.FindStringSubmatch(m); len(dm) == 2 {
						if n, err := strconv.Atoi(dm[1]); err == nil {
							if mapped, ok := ethByNum[n]; ok {
								target = mapped
							}
						}
					}
				}
				if !memSeen[target] {
					memSeen[target] = true
					remapped = append(remapped, target)
				}
			}
			aligned.Members = remapped
		}
		if b.ActiveSlave != "" {
			if mapped, ok := nameMap[strings.ToLower(strings.TrimSpace(b.ActiveSlave))]; ok && mapped != "" {
				aligned.ActiveSlave = mapped
			}
		}
		alignedBonds[i] = aligned
	}
	return out, alignedBonds
}

// probeSwitchPorts 通过 SSH/Telnet 登录交换机只读抓取物理端口清单、聚合组与 IP（支持盛科 / 华三 / 迪普 / 博科）
func probeSwitchPorts(dev *model.Device, cred *model.DeviceCredential, secret string) (*switchProbeResult, error) {
	if strings.TrimSpace(dev.MgmtIP) == "" {
		return nil, fmt.Errorf("交换机未配置管理 IP")
	}
	if cred == nil {
		return nil, fmt.Errorf("交换机未配置 SSH/Telnet 凭据")
	}

	brand := detectSwitchBrand(dev)
	var cmds []string
	var mgmtCmd string
	switch brand {
	case "h3c":
		mgmtCmd = "display interface M-GigabitEthernet0/0/0"
		cmds = []string{
			"screen-length disable",
			"display interface brief",
			mgmtCmd,
			"display link-aggregation verbose",
			"display m-lag summary",
			"display ip interface brief",
		}
	case "dptech":
		mgmtCmd = "show interface meth0_0"
		cmds = []string{
			"terminal line 0",
			"show interface status",
			mgmtCmd,
			"show link-aggregation",
			"show m-lag",
			"show ip interface brief",
		}
	case "brocade":
		mgmtCmd = "ifconfig eth0"
		cmds = []string{
			"switchshow",
			mgmtCmd,
		}
	default:
		mgmtCmd = "show interface mgmt-if"
		cmds = []string{
			"terminal length 0",
			"show interface status",
			mgmtCmd,
			"show channel-group summary",
			"show mlag summary",
			"show ip interface brief",
		}
	}

	useSSH := cred.TerminalProtocol == "ssh" && secret != ""
	var outputs map[string]string
	var err error
	source := "ssh"
	if useSSH {
		port := cred.SSHPort
		if port <= 0 {
			port = 22
		}
		outputs, err = runSSHSwitchCommands(dev.MgmtIP, port, cred.SSHUser, secret, cmds)
	} else {
		source = "telnet"
		port := 23
		if cred.TerminalProtocol == "telnet" && cred.SSHPort > 0 {
			port = cred.SSHPort
		}
		outputs, err = runTelnetSwitchCommands(dev.MgmtIP, port, cred.SSHUser, secret, cmds)
	}
	if err != nil {
		return nil, fmt.Errorf("%s 探测失败: %w", strings.ToUpper(source), err)
	}

	var ports []model.DevicePort
	var bonds []model.DeviceBondGroup
	var ifaceIPs map[string][]model.PortIPAddress
	var sviIPs []model.SVIIP
	var aggOut, ipOut string
	switch brand {
	case "h3c":
		aggOut = outputs["display link-aggregation verbose"]
		ipOut = outputs["display ip interface brief"]
		ports = parseH3CInterfaceBrief(outputs["display interface brief"], source)
		bonds = parseH3CBondsAndMLAG(aggOut, outputs["display m-lag summary"], source)
		ifaceIPs, sviIPs = parseH3CIPBrief(ipOut)
	case "dptech":
		aggOut = outputs["show link-aggregation"]
		ipOut = outputs["show ip interface brief"]
		ports = parseDPtechInterfaceStatus(outputs["show interface status"], source)
		bonds = parseDPtechBondsAndMLAG(aggOut, outputs["show m-lag"], source)
		ifaceIPs, sviIPs = parseDPtechIPBrief(ipOut)
	case "brocade":
		ports = parseBrocadeSwitchShow(outputs["switchshow"], source)
	default:
		aggOut = outputs["show channel-group summary"]
		ipOut = outputs["show ip interface brief"]
		ports = parseCentecInterfaceStatus(outputs["show interface status"], source)
		bonds = parseCentecBondsAndMLAG(aggOut, outputs["show mlag summary"], source)
		ifaceIPs, sviIPs = parseCentecIPBrief(ipOut)
	}

	if len(ports) == 0 {
		for k, v := range outputs {
			snippet := strings.TrimSpace(v)
			if len(snippet) > 600 {
				snippet = snippet[:600] + "..."
			}
			log.Printf("[SwitchPorts] %s (%s/%s) cmd=%q 未解析到端口，回显片段: %q", dev.Name, dev.MgmtIP, brand, k, snippet)
		}
		return nil, fmt.Errorf("已登录交换机（%s），但未解析到物理网口", brand)
	}

	// 采集交换机 MGMT 带外管理口 MAC 与 IP（优先 CLI 管理口回显，兜底查本机 /proc/net/arp），回填已有 MGMT 端口
	mgmtMAC := parseSwitchMgmtMAC(outputs[mgmtCmd])
	if mgmtMAC == "" {
		mgmtMAC = lookupLocalARPMAC(dev.MgmtIP)
	}
	var mgmtIPs []model.PortIPAddress
	if ifaceIPs != nil {
		mgmtIPs = ifaceIPs["MGMT"]
	}
	if mgmtMAC != "" || len(mgmtIPs) > 0 {
		ports = append(ports, model.DevicePort{
			Name:        "MGMT",
			Kind:        model.PortKindRJ45,
			SpeedMbps:   1000,
			Media:       model.PortMediaCopper,
			Source:      source,
			Adapter:     "MGMT",
			Mac:         mgmtMAC,
			LinkStatus:  "up",
			IPAddresses: dedupSortPortIPs(mgmtIPs),
		})
	}

	ports, bonds = applySwitchBondsAndIPs(ports, bonds, ifaceIPs)
	hasBondScan, hasSVIScan := computeSwitchScanFlags(brand, aggOut, ipOut)

	return &switchProbeResult{
		Ports:       ports,
		Bonds:       bonds,
		SVIIPs:      sviIPs,
		Source:      source,
		HasBondScan: hasBondScan,
		HasSVIScan:  hasSVIScan,
	}, nil
}
