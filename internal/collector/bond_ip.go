package collector

import (
	"net"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/LanceHE6/rackops/internal/model"
)

const linuxNetworkSnapshotCmd = `echo "___NICS___"; ` +
	`for d in /sys/class/net/*; do n=${d##*/}; [ "$n" = "lo" ] && continue; [ -e "$d/device" ] || continue; ` +
	`mac=$(cat "$d/address" 2>/dev/null); st=$(cat "$d/operstate" 2>/dev/null); ` +
	`sp=$(cat "$d/speed" 2>/dev/null); ` +
	`dv=""; [ -L "$d/device/driver" ] && dv=$(basename "$(readlink -f "$d/device/driver" 2>/dev/null)" 2>/dev/null); ` +
	`ms=""; [ -L "$d/master" ] && ms=$(basename "$(readlink -f "$d/master" 2>/dev/null)" 2>/dev/null); ` +
	`echo "$n|$mac|$st|$sp|$dv|$ms"; done; ` +
	`echo "___BONDS___"; ` +
	`for f in /proc/net/bonding/*; do [ -r "$f" ] || continue; bn=${f##*/}; ` +
	`ms=""; [ -L "/sys/class/net/$bn/master" ] && ms=$(basename "$(readlink -f "/sys/class/net/$bn/master" 2>/dev/null)" 2>/dev/null); ` +
	`sp=$(cat "/sys/class/net/$bn/speed" 2>/dev/null); st=$(cat "/sys/class/net/$bn/operstate" 2>/dev/null); ` +
	`echo "===BOND:$bn|$ms|$sp|$st==="; cat "$f" 2>/dev/null; done; ` +
	`echo "___ADDRS___"; ip -o -4 addr show 2>/dev/null; ` +
	`echo "___VLANS___"; cat /proc/net/vlan/config 2>/dev/null; echo "___VLAN_LINKS___"; ip -d -o link show type vlan 2>/dev/null; ` +
	`echo "___BRIDGES___"; ` +
	`for p in /sys/class/net/*/brif/*; do [ -e "$p" ] || continue; br=${p#/sys/class/net/}; br=${br%%/*}; mem=${p##*/}; echo "$br|$mem"; done; ` +
	`echo "___OVS___"; ` +
	`if command -v ovs-vsctl >/dev/null 2>&1; then for br in $(ovs-vsctl list-br 2>/dev/null); do for p in $(ovs-vsctl list-ports "$br" 2>/dev/null); do echo "$br|$p"; done; done; fi`

var (
	centecAggNameRe     = regexp.MustCompile(`(?i)^(agg\d+|po\d+)$`)
	centecMemberTokRe   = regexp.MustCompile(`(?i)^(eth-\d+-\d+(?:/\d+)?)(?:\(([^)]*)\))?$`)
	h3cAggNameRe        = regexp.MustCompile(`(?i)^(Bridge-Aggregation|Route-Aggregation|BAGG|RAGG)(\d+)$`)
	h3cPortFlagSuffixRe = regexp.MustCompile(`\([^)]*\)$`)
	dptechBondNameRe    = regexp.MustCompile(`(?i)^(bond\d+|agg\d+)$`)
	dptechMemberTokRe   = regexp.MustCompile(`(?i)^((?:hundredgige|fortygige|twenty-fivegige|tengige|gige|eth|ethernet)\d+(?:[/_]\d+)+)(?:\(([^)]*)\))?$`)
	vlanDigitsRe        = regexp.MustCompile(`(\d+)$`)
	speedMbpsDigitsRe   = regexp.MustCompile(`(\d+)`)
)

// subnetMaskToPrefix 将点分十进制子网掩码（如 255.255.255.0）或前缀长度字符串转换为 CIDR 前缀长度
func subnetMaskToPrefix(mask string) int {
	m := strings.TrimSpace(mask)
	if m == "" {
		return 0
	}
	if n, err := strconv.Atoi(m); err == nil && n >= 0 && n <= 32 {
		return n
	}
	ip := net.ParseIP(m)
	if ip == nil {
		return 0
	}
	ip4 := ip.To4()
	if ip4 == nil {
		return 0
	}
	ones, bits := net.IPMask(ip4).Size()
	if bits == 32 && ones > 0 {
		return ones
	}
	return 0
}

// parseIPv4WithPrefix 解析 IPv4 或 IPv4/prefix 字符串（过滤回环 127.0.0.0/8 与 0.0.0.0）
func parseIPv4WithPrefix(token string) (string, int, bool) {
	t := strings.TrimSpace(token)
	if t == "" {
		return "", 0, false
	}
	var ipStr string
	var prefix int
	if idx := strings.IndexByte(t, '/'); idx > 0 {
		ipStr = strings.TrimSpace(t[:idx])
		if p, err := strconv.Atoi(strings.TrimSpace(t[idx+1:])); err == nil && p >= 0 && p <= 32 {
			prefix = p
		}
	} else {
		ipStr = t
	}
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return "", 0, false
	}
	ip4 := ip.To4()
	if ip4 == nil || ip4[0] == 127 || ip4.Equal(net.IPv4zero) {
		return "", 0, false
	}
	return ip4.String(), prefix, true
}

func dedupSortPortIPs(ips []model.PortIPAddress) []model.PortIPAddress {
	if len(ips) == 0 {
		return nil
	}
	type key struct {
		ip     string
		prefix int
		source string
		via    string
	}
	seen := make(map[key]bool, len(ips))
	out := make([]model.PortIPAddress, 0, len(ips))
	for _, item := range ips {
		ip := strings.TrimSpace(item.IP)
		if ip == "" {
			continue
		}
		k := key{ip: ip, prefix: item.Prefix, source: item.Source, via: item.Via}
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, model.PortIPAddress{
			IP:     ip,
			Prefix: item.Prefix,
			Source: item.Source,
			Via:    item.Via,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IP != out[j].IP {
			return out[i].IP < out[j].IP
		}
		if out[i].Prefix != out[j].Prefix {
			return out[i].Prefix < out[j].Prefix
		}
		if out[i].Source != out[j].Source {
			return out[i].Source < out[j].Source
		}
		return out[i].Via < out[j].Via
	})
	return out
}

func dedupSortSVIIPs(svis []model.SVIIP) []model.SVIIP {
	if len(svis) == 0 {
		return nil
	}
	type key struct {
		iface  string
		ip     string
		prefix int
	}
	seen := make(map[key]bool, len(svis))
	out := make([]model.SVIIP, 0, len(svis))
	for _, item := range svis {
		k := key{iface: item.Interface, ip: item.IP, prefix: item.Prefix}
		if seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Interface != out[j].Interface {
			return out[i].Interface < out[j].Interface
		}
		if out[i].IP != out[j].IP {
			return out[i].IP < out[j].IP
		}
		return out[i].Prefix < out[j].Prefix
	})
	return out
}

func isVirtualLinuxIface(name string) bool {
	low := strings.ToLower(strings.TrimSpace(name))
	if low == "" || low == "lo" {
		return true
	}
	for _, prefix := range []string{"docker", "veth", "virbr", "cni", "flannel", "calico", "tunl", "kube-ipvs"} {
		if strings.HasPrefix(low, prefix) {
			return true
		}
	}
	return false
}

func normalizeLinuxBondMode(raw string) string {
	low := strings.ToLower(strings.TrimSpace(raw))
	switch {
	case strings.Contains(low, "802.3ad") || strings.Contains(low, "lacp"):
		return "802.3ad"
	case strings.Contains(low, "active-backup") || strings.Contains(low, "fault-tolerance"):
		return "active-backup"
	case strings.Contains(low, "balance-rr") || strings.Contains(low, "round-robin"):
		return "balance-rr"
	case strings.Contains(low, "balance-xor") || strings.Contains(low, "xor"):
		return "balance-xor"
	case strings.Contains(low, "broadcast"):
		return "broadcast"
	case strings.Contains(low, "balance-tlb") || strings.Contains(low, "adaptive transmit"):
		return "balance-tlb"
	case strings.Contains(low, "balance-alb") || strings.Contains(low, "adaptive load"):
		return "balance-alb"
	default:
		return strings.TrimSpace(raw)
	}
}

func splitSnapshotSections(raw string) map[string]string {
	markers := []string{"___NICS___", "___BONDS___", "___ADDRS___", "___VLANS___", "___BRIDGES___", "___OVS___"}
	markerSet := make(map[string]bool, len(markers))
	for _, m := range markers {
		markerSet[m] = true
	}
	sections := make(map[string]string, len(markers))
	var current string
	var buf strings.Builder
	flush := func() {
		if current != "" {
			sections[current] = buf.String()
		}
		buf.Reset()
	}
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if markerSet[trimmed] {
			flush()
			current = trimmed
			continue
		}
		if current != "" {
			buf.WriteString(line)
			buf.WriteByte('\n')
		}
	}
	flush()
	return sections
}

// parseLinuxNetworkSnapshot 解析单次 SSH 采集到的 Linux NIC / Bond / IPv4 / VLAN / Bridge / OVS 快照
func parseLinuxNetworkSnapshot(raw string) ([]model.DevicePort, []model.DeviceBondGroup) {
	sections := splitSnapshotSections(raw)
	nicsSection := sections["___NICS___"]
	if nicsSection == "" && !strings.Contains(raw, "___NICS___") {
		nicsSection = raw
	}

	nicMaster := make(map[string]string)
	ports := []model.DevicePort{}
	for _, line := range strings.Split(nicsSection, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		f := strings.Split(line, "|")
		if len(f) < 5 {
			continue
		}
		name := strings.TrimSpace(f[0])
		mac := strings.TrimSpace(f[1])
		oper := strings.TrimSpace(f[2])
		speedMbps, _ := strconv.Atoi(strings.TrimSpace(f[3]))
		if speedMbps < 0 {
			speedMbps = 0
		}
		driver := strings.ToLower(strings.TrimSpace(f[4]))
		master := ""
		if len(f) >= 6 {
			master = strings.TrimSpace(f[5])
		}

		// 没有 /sys/class/net/<if>/device/driver 的都不是物理网卡
		if driver == "" {
			continue
		}
		// 跳过 VLAN/子接口（名字带点）
		if strings.Contains(name, ".") {
			continue
		}

		kind := model.PortKindRJ45
		media := model.PortMediaCopper
		switch {
		case speedMbps >= 40000:
			kind = model.PortKindQSFP
			media = model.PortMediaFiber
		case speedMbps >= 25000:
			kind = model.PortKindSFP28
			media = model.PortMediaFiber
		case speedMbps >= 10000:
			kind = model.PortKindSFPPlus
			media = model.PortMediaFiber
		}
		if strings.Contains(driver, "ixgbe") || strings.Contains(driver, "ixgb") ||
			strings.Contains(driver, "mlx") || strings.Contains(driver, "bnxt") ||
			strings.Contains(driver, "cxgb") || strings.Contains(driver, "ice") {
			if speedMbps >= 10000 {
				media = model.PortMediaFiber
			}
		}

		linkStatus := "unknown"
		switch oper {
		case "up":
			linkStatus = "up"
		case "down":
			linkStatus = "down"
		}

		if master != "" {
			nicMaster[name] = master
		}
		ports = append(ports, model.DevicePort{
			Name:       name,
			Kind:       kind,
			SpeedMbps:  speedMbps,
			Media:      media,
			Source:     "ssh",
			Mac:        mac,
			Adapter:    driver,
			LinkStatus: linkStatus,
		})
	}
	sort.Slice(ports, func(i, j int) bool { return ports[i].Name < ports[j].Name })
	portIdxByName := make(map[string]int, len(ports))
	for i := range ports {
		ports[i].Seq = i + 1
		portIdxByName[ports[i].Name] = i
	}

	// 解析 ___BONDS___
	bondMaster := make(map[string]string)
	var bonds []model.DeviceBondGroup
	type bondBlock struct {
		name      string
		master    string
		speedStr  string
		operstate string
		lines     []string
	}
	var blocks []*bondBlock
	var curBlock *bondBlock
	for _, line := range strings.Split(sections["___BONDS___"], "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "===BOND:") && strings.HasSuffix(trimmed, "===") {
			hdr := strings.TrimSuffix(strings.TrimPrefix(trimmed, "===BOND:"), "===")
			parts := strings.Split(hdr, "|")
			b := &bondBlock{}
			if len(parts) >= 1 {
				b.name = strings.TrimSpace(parts[0])
			}
			if len(parts) >= 2 {
				b.master = strings.TrimSpace(parts[1])
			}
			if len(parts) >= 3 {
				b.speedStr = strings.TrimSpace(parts[2])
			}
			if len(parts) >= 4 {
				b.operstate = strings.TrimSpace(parts[3])
			}
			if b.name != "" {
				blocks = append(blocks, b)
				curBlock = b
			} else {
				curBlock = nil
			}
			continue
		}
		if curBlock != nil {
			curBlock.lines = append(curBlock.lines, line)
		}
	}

	for _, blk := range blocks {
		if blk.master != "" {
			bondMaster[blk.name] = blk.master
		}
		b := model.DeviceBondGroup{
			Name:   blk.name,
			Kind:   "bond",
			Source: "ssh",
		}
		var bondMII string
		var curSlave string
		slaveSeen := map[string]bool{}
		slaveUp := map[string]bool{}
		slaveSpeed := map[string]int{}

		for _, rawLine := range blk.lines {
			line := strings.TrimSpace(rawLine)
			if line == "" {
				continue
			}
			idx := strings.IndexByte(line, ':')
			if idx <= 0 {
				continue
			}
			k := strings.ToLower(strings.TrimSpace(line[:idx]))
			v := strings.TrimSpace(line[idx+1:])
			switch k {
			case "bonding mode":
				b.Mode = normalizeLinuxBondMode(v)
			case "currently active slave":
				if v != "" && !strings.EqualFold(v, "none") {
					b.ActiveSlave = v
				}
			case "slave interface":
				curSlave = v
				if curSlave != "" && !slaveSeen[curSlave] {
					slaveSeen[curSlave] = true
					b.Members = append(b.Members, curSlave)
				}
			case "mii status":
				st := strings.ToLower(v)
				if curSlave == "" {
					bondMII = st
				} else {
					slaveUp[curSlave] = (st == "up")
				}
			case "speed":
				if curSlave != "" {
					if m := speedMbpsDigitsRe.FindStringSubmatch(v); len(m) == 2 {
						if sp, err := strconv.Atoi(m[1]); err == nil && sp > 0 {
							slaveSpeed[curSlave] = sp
						}
					}
				}
			}
		}

		// 若 NIC 的 master 指向此 bond 但未出现在 /proc/net/bonding，补充为成员
		for nic, ms := range nicMaster {
			if ms == b.Name && !slaveSeen[nic] {
				slaveSeen[nic] = true
				b.Members = append(b.Members, nic)
				if pi, ok := portIdxByName[nic]; ok && ports[pi].LinkStatus == "up" {
					slaveUp[nic] = true
				}
			}
		}

		// 计算 LinkStatus
		if len(b.Members) > 0 {
			upCount := 0
			for _, m := range b.Members {
				if slaveUp[m] {
					upCount++
				}
			}
			switch {
			case upCount == len(b.Members):
				b.LinkStatus = "up"
			case upCount > 0:
				b.LinkStatus = "degraded"
			default:
				b.LinkStatus = "down"
			}
		} else {
			st := strings.ToLower(blk.operstate)
			if st == "" {
				st = bondMII
			}
			switch st {
			case "up":
				b.LinkStatus = "up"
			case "down":
				b.LinkStatus = "down"
			default:
				b.LinkStatus = "unknown"
			}
		}

		// 计算 SpeedMbps
		hdrSpeed, _ := strconv.Atoi(blk.speedStr)
		if hdrSpeed > 0 {
			b.SpeedMbps = hdrSpeed
		} else {
			memberSpeed := func(m string) int {
				if sp := slaveSpeed[m]; sp > 0 {
					return sp
				}
				if pi, ok := portIdxByName[m]; ok && ports[pi].SpeedMbps > 0 {
					return ports[pi].SpeedMbps
				}
				return 0
			}
			if b.Mode == "active-backup" {
				if b.ActiveSlave != "" {
					b.SpeedMbps = memberSpeed(b.ActiveSlave)
				}
				if b.SpeedMbps == 0 {
					for _, m := range b.Members {
						if slaveUp[m] {
							if sp := memberSpeed(m); sp > b.SpeedMbps {
								b.SpeedMbps = sp
							}
						}
					}
				}
			} else {
				var sumUp, sumAll int
				for _, m := range b.Members {
					sp := memberSpeed(m)
					sumAll += sp
					if slaveUp[m] {
						sumUp += sp
					}
				}
				if sumUp > 0 {
					b.SpeedMbps = sumUp
				} else {
					b.SpeedMbps = sumAll
				}
			}
		}

		bonds = append(bonds, b)
	}
	sort.Slice(bonds, func(i, j int) bool { return bonds[i].Name < bonds[j].Name })
	bondIdxByName := make(map[string]int, len(bonds))
	for i := range bonds {
		bondIdxByName[bonds[i].Name] = i
	}

	// 解析 ___VLANS___
	vlanParent := make(map[string]string)
	vlanConfigPart, vlanLinksPart, _ := strings.Cut(sections["___VLANS___"], "___VLAN_LINKS___")
	for _, line := range strings.Split(vlanConfigPart, "\n") {
		parts := strings.Split(line, "|")
		if len(parts) != 3 {
			continue
		}
		vIf := strings.TrimSpace(parts[0])
		parent := strings.TrimSpace(parts[2])
		if vIf == "" || parent == "" || strings.EqualFold(vIf, "vlan dev name") {
			continue
		}
		vlanParent[vIf] = parent
	}
	for _, line := range strings.Split(vlanLinksPart, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		tok := strings.TrimSuffix(fields[1], ":")
		if vIf, parent, ok := strings.Cut(tok, "@"); ok && vIf != "" && parent != "" {
			vlanParent[vIf] = parent
		}
	}

	// 解析 ___BRIDGES___ 与 ___OVS___
	bridgeMembers := make(map[string][]string)
	bridgeMemSeen := make(map[string]map[string]bool)
	addBridgeMember := func(br, mem string) {
		br = strings.TrimSpace(br)
		mem = strings.TrimSpace(mem)
		if br == "" || mem == "" || br == mem {
			return
		}
		if bridgeMemSeen[br] == nil {
			bridgeMemSeen[br] = make(map[string]bool)
		}
		if bridgeMemSeen[br][mem] {
			return
		}
		bridgeMemSeen[br][mem] = true
		bridgeMembers[br] = append(bridgeMembers[br], mem)
	}
	for _, sec := range []string{sections["___BRIDGES___"], sections["___OVS___"]} {
		for _, line := range strings.Split(sec, "\n") {
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			br, mem, ok := strings.Cut(line, "|")
			if ok {
				addBridgeMember(br, mem)
			}
		}
	}
	// NIC / Bond 的 master 若不是已知 bond，则视为 Linux Bridge
	for nic, ms := range nicMaster {
		if _, isBond := bondIdxByName[ms]; !isBond {
			addBridgeMember(ms, nic)
		}
	}
	for bn, ms := range bondMaster {
		if _, isBond := bondIdxByName[ms]; !isBond {
			addBridgeMember(ms, bn)
		}
	}

	resolveVLANParent := func(ifName string) (string, bool) {
		if p, ok := vlanParent[ifName]; ok && p != "" {
			return p, true
		}
		dot := strings.LastIndexByte(ifName, '.')
		if dot <= 0 || dot >= len(ifName)-1 {
			return "", false
		}
		parent := ifName[:dot]
		vidStr := ifName[dot+1:]
		if vid, err := strconv.Atoi(vidStr); err != nil || vid < 1 || vid > 4094 {
			return "", false
		}
		if _, ok := portIdxByName[parent]; ok {
			return parent, true
		}
		if _, ok := bondIdxByName[parent]; ok {
			return parent, true
		}
		if _, ok := bridgeMembers[parent]; ok {
			return parent, true
		}
		if _, ok := vlanParent[parent]; ok {
			return parent, true
		}
		return "", false
	}

	attachToBondAndMembers := func(bi int, addr model.PortIPAddress) {
		bonds[bi].IPAddresses = append(bonds[bi].IPAddresses, addr)
		for _, mem := range bonds[bi].Members {
			if pi, ok := portIdxByName[mem]; ok {
				ports[pi].IPAddresses = append(ports[pi].IPAddresses, addr)
			}
		}
	}

	// cycle-safe BFS：从给定起点接口追踪到底层 Bond 与物理 NIC
	traceToNICsAndBonds := func(startNodes []string, addr model.PortIPAddress) {
		type qItem struct {
			node  string
			depth int
		}
		const maxDepth = 16
		visited := make(map[string]bool)
		queue := make([]qItem, 0, len(startNodes))
		for _, s := range startNodes {
			if s == "" || isVirtualLinuxIface(s) {
				continue
			}
			if !visited[s] {
				visited[s] = true
				queue = append(queue, qItem{node: s, depth: 0})
			}
		}
		for len(queue) > 0 {
			cur := queue[0]
			queue = queue[1:]
			if cur.depth > maxDepth {
				continue
			}
			if pi, ok := portIdxByName[cur.node]; ok {
				ports[pi].IPAddresses = append(ports[pi].IPAddresses, addr)
				continue
			}
			if bi, ok := bondIdxByName[cur.node]; ok {
				attachToBondAndMembers(bi, addr)
				continue
			}
			if parent, ok := resolveVLANParent(cur.node); ok && !isVirtualLinuxIface(parent) {
				if !visited[parent] {
					visited[parent] = true
					queue = append(queue, qItem{node: parent, depth: cur.depth + 1})
				}
				continue
			}
			if members, ok := bridgeMembers[cur.node]; ok {
				for _, m := range members {
					if m == "" || isVirtualLinuxIface(m) || visited[m] {
						continue
					}
					visited[m] = true
					queue = append(queue, qItem{node: m, depth: cur.depth + 1})
				}
			}
		}
	}

	// 解析 ___ADDRS___ (`ip -o -4 addr show`)
	for _, line := range strings.Split(sections["___ADDRS___"], "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 {
			continue
		}
		rawIf := strings.TrimSuffix(fields[1], ":")
		ifName := rawIf
		if lhs, rhs, ok := strings.Cut(rawIf, "@"); ok {
			ifName = lhs
			if rhs != "" && strings.Contains(lhs, ".") {
				if _, exists := vlanParent[lhs]; !exists {
					vlanParent[lhs] = rhs
				}
			}
		}
		if isVirtualLinuxIface(ifName) {
			continue
		}
		var ipToken string
		for i := 2; i < len(fields)-1; i++ {
			if fields[i] == "inet" {
				ipToken = fields[i+1]
				break
			}
		}
		ip, prefix, ok := parseIPv4WithPrefix(ipToken)
		if !ok {
			continue
		}

		// Case 1: 物理 NIC 直配
		if pi, isNIC := portIdxByName[ifName]; isNIC {
			ports[pi].IPAddresses = append(ports[pi].IPAddresses, model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "direct",
			})
			continue
		}
		// Case 2: Bond 接口
		if bi, isBond := bondIdxByName[ifName]; isBond {
			attachToBondAndMembers(bi, model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "bond",
				Via:    ifName,
			})
			continue
		}
		// Case 3: VLAN 子接口
		if parent, isVLAN := resolveVLANParent(ifName); isVLAN {
			traceToNICsAndBonds([]string{parent}, model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "vlan",
				Via:    ifName,
			})
			continue
		}
		// Case 4: Linux Bridge / OVS Bridge
		if members, isBridge := bridgeMembers[ifName]; isBridge {
			addr := model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "bridge",
				Via:    ifName,
			}
			// 标记起始桥本身已访问，防止环路回跳自身
			visited := map[string]bool{ifName: true}
			type qItem struct {
				node  string
				depth int
			}
			queue := make([]qItem, 0, len(members))
			for _, m := range members {
				if m == "" || isVirtualLinuxIface(m) || visited[m] {
					continue
				}
				visited[m] = true
				queue = append(queue, qItem{node: m, depth: 1})
			}
			const maxDepth = 16
			for len(queue) > 0 {
				cur := queue[0]
				queue = queue[1:]
				if cur.depth > maxDepth {
					continue
				}
				if pi, ok := portIdxByName[cur.node]; ok {
					ports[pi].IPAddresses = append(ports[pi].IPAddresses, addr)
					continue
				}
				if bi, ok := bondIdxByName[cur.node]; ok {
					attachToBondAndMembers(bi, addr)
					continue
				}
				if parent, ok := resolveVLANParent(cur.node); ok && !isVirtualLinuxIface(parent) {
					if !visited[parent] {
						visited[parent] = true
						queue = append(queue, qItem{node: parent, depth: cur.depth + 1})
					}
					continue
				}
				if subMembers, ok := bridgeMembers[cur.node]; ok {
					for _, sm := range subMembers {
						if sm == "" || isVirtualLinuxIface(sm) || visited[sm] {
							continue
						}
						visited[sm] = true
						queue = append(queue, qItem{node: sm, depth: cur.depth + 1})
					}
				}
			}
		}
	}

	for i := range ports {
		ports[i].IPAddresses = dedupSortPortIPs(ports[i].IPAddresses)
	}
	for i := range bonds {
		bonds[i].IPAddresses = dedupSortPortIPs(bonds[i].IPAddresses)
	}

	return ports, bonds
}

// ---- Switch CLI Silent Error & LAG / MLAG / IP Brief Parsers ----

func isCLIErrorOutput(out string) bool {
	clean := strings.TrimSpace(ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(out, "\r", ""), ""))
	if clean == "" {
		return true
	}
	low := strings.ToLower(clean)
	errPatterns := []string{
		"% invalid", "% unrecognized", "% incomplete", "% ambiguous", "% error",
		"unrecognized command", "invalid input", "unknown command",
		"error:", "wrong parameter", "command not found", "not supported",
	}
	for _, pat := range errPatterns {
		if strings.Contains(low, pat) {
			return true
		}
	}
	return false
}

func normalizeH3CAggName(raw string) (string, bool) {
	m := h3cAggNameRe.FindStringSubmatch(strings.TrimSpace(raw))
	if len(m) != 3 {
		return "", false
	}
	prefix := strings.ToUpper(m[1])
	switch prefix {
	case "BRIDGE-AGGREGATION", "BAGG":
		return "BAGG" + m[2], true
	case "ROUTE-AGGREGATION", "RAGG":
		return "RAGG" + m[2], true
	}
	return "", false
}

func normalizeSwitchInterfaceStatus(toks ...string) string {
	hasUp := false
	for _, raw := range toks {
		t := strings.ToLower(strings.TrimSpace(raw))
		if t == "" || t == "--" || t == "-" {
			continue
		}
		if t == "down" || t == "*down" || t == "admin-down" || t == "adm" || strings.HasPrefix(t, "down(") {
			return "down"
		}
		if t == "up" || strings.HasPrefix(t, "up(") {
			hasUp = true
		}
	}
	if hasUp {
		return "up"
	}
	return "unknown"
}

func extractVLANNumber(ifName string) string {
	if m := vlanDigitsRe.FindStringSubmatch(strings.TrimSpace(ifName)); len(m) == 2 {
		return m[1]
	}
	return ""
}

// extractSwitchBriefIPAndStatus 仅扫描 ip interface brief 的前 3 个状态/IP 列（fields[1..3]），
// 遇到 unassigned / -- / none / n/a 立即跳过，避免误将 Description 列中的对端 IP 解析为本口 IP。
func extractSwitchBriefIPAndStatus(fields []string) (ip string, prefix int, status string, ok bool) {
	maxCol := 3
	if len(fields)-1 < maxCol {
		maxCol = len(fields) - 1
	}
	ipCol := -1
	for i := 1; i <= maxCol; i++ {
		tok := strings.ToLower(strings.TrimSpace(fields[i]))
		if tok == "--" || tok == "unassigned" || tok == "none" || tok == "n/a" {
			return "", 0, "", false
		}
		if pIP, pPref, valid := parseIPv4WithPrefix(fields[i]); valid {
			ip, prefix, ok = pIP, pPref, true
			ipCol = i
			break
		}
	}
	if !ok {
		return "", 0, "", false
	}
	statusToks := make([]string, 0, maxCol)
	for i := 1; i <= maxCol; i++ {
		if i != ipCol {
			statusToks = append(statusToks, fields[i])
		}
	}
	return ip, prefix, normalizeSwitchInterfaceStatus(statusToks...), true
}

// parseCentecBondsAndMLAG 解析盛科 `show channel-group summary` 与 `show mlag summary`
func parseCentecBondsAndMLAG(chanOut, mlagOut, source string) []model.DeviceBondGroup {
	if isCLIErrorOutput(chanOut) {
		return nil
	}
	clean := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(chanOut, "\r", ""), "")

	// 解析 MLAG 映射（aggName lower -> mlagID）
	mlagByAgg := make(map[string]string)
	if !isCLIErrorOutput(mlagOut) {
		cleanMLAG := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(mlagOut, "\r", ""), "")
		for _, rawLine := range strings.Split(cleanMLAG, "\n") {
			fields := strings.Fields(strings.TrimSpace(rawLine))
			if len(fields) < 2 {
				continue
			}
			var mlagID, aggName string
			for _, f := range fields {
				tok := strings.Trim(f, ",:;()")
				if aggName == "" && centecAggNameRe.MatchString(tok) {
					aggName = strings.ToLower(tok)
				} else if mlagID == "" && isDigitsOnly(tok) {
					mlagID = tok
				}
			}
			if mlagID != "" && aggName != "" {
				mlagByAgg[aggName] = mlagID
			}
		}
	}

	type centecDraft struct {
		bond     model.DeviceBondGroup
		memSeen  map[string]bool
		upCount  int
		hasFlags bool
		aggFlag  string
	}
	byName := make(map[string]*centecDraft)
	var order []string
	getOrCreate := func(name string) *centecDraft {
		key := strings.ToLower(name)
		if d, ok := byName[key]; ok {
			return d
		}
		d := &centecDraft{
			bond: model.DeviceBondGroup{
				Name:       name,
				Kind:       "lag",
				LinkStatus: "unknown",
				Source:     source,
			},
			memSeen: map[string]bool{},
		}
		byName[key] = d
		order = append(order, key)
		return d
	}

	var cur *centecDraft
	for _, rawLine := range strings.Split(clean, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "---") || strings.HasPrefix(line, "===") {
			continue
		}
		low := strings.ToLower(line)
		if strings.HasPrefix(low, "flags:") || strings.HasPrefix(low, "group ") || strings.HasPrefix(low, "group\t") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}

		// 查找本行是否包含 aggN / PoN（可能带括号状态如 Po1(SU)）
		aggIdx := -1
		aggName := ""
		aggFlag := ""
		for i, f := range fields {
			base := f
			flag := ""
			if lp := strings.IndexByte(f, '('); lp > 0 && strings.HasSuffix(f, ")") {
				base = f[:lp]
				flag = strings.ToUpper(f[lp+1 : len(f)-1])
			}
			if centecAggNameRe.MatchString(base) {
				aggIdx = i
				aggName = base
				aggFlag = flag
				break
			}
		}

		if aggIdx >= 0 {
			cur = getOrCreate(aggName)
			if aggFlag != "" {
				cur.aggFlag = aggFlag
			}
			for _, f := range fields[aggIdx+1:] {
				tok := strings.Trim(f, ",")
				tl := strings.ToLower(tok)
				if tl == "lacp" || tl == "dynamic" {
					cur.bond.Mode = "lacp"
					continue
				}
				if tl == "static" || tl == "manual" {
					cur.bond.Mode = "static"
					continue
				}
				if m := centecMemberTokRe.FindStringSubmatch(tok); len(m) >= 2 {
					mem := m[1]
					flag := ""
					if len(m) >= 3 {
						flag = strings.TrimSpace(m[2])
					}
					if !cur.memSeen[mem] {
						cur.memSeen[mem] = true
						cur.bond.Members = append(cur.bond.Members, mem)
						if flag != "" {
							cur.hasFlags = true
							if strings.Contains(flag, "S") || strings.Contains(flag, "P") || strings.EqualFold(flag, "UP") {
								cur.upCount++
							}
						}
					}
				}
			}
		} else if cur != nil {
			// 续行成员端口
			for _, f := range fields {
				tok := strings.Trim(f, ",")
				if m := centecMemberTokRe.FindStringSubmatch(tok); len(m) >= 2 {
					mem := m[1]
					flag := ""
					if len(m) >= 3 {
						flag = strings.TrimSpace(m[2])
					}
					if !cur.memSeen[mem] {
						cur.memSeen[mem] = true
						cur.bond.Members = append(cur.bond.Members, mem)
						if flag != "" {
							cur.hasFlags = true
							if strings.Contains(flag, "S") || strings.Contains(flag, "P") || strings.EqualFold(flag, "UP") {
								cur.upCount++
							}
						}
					}
				}
			}
		}
	}

	var bonds []model.DeviceBondGroup
	for _, key := range order {
		d := byName[key]
		if len(d.bond.Members) == 0 {
			continue
		}
		if d.hasFlags {
			switch {
			case d.upCount == len(d.bond.Members):
				d.bond.LinkStatus = "up"
			case d.upCount > 0:
				d.bond.LinkStatus = "degraded"
			default:
				d.bond.LinkStatus = "down"
			}
		} else if d.aggFlag != "" {
			if strings.Contains(d.aggFlag, "U") {
				d.bond.LinkStatus = "up"
			} else if strings.Contains(d.aggFlag, "D") {
				d.bond.LinkStatus = "down"
			}
		}
		if mid := mlagByAgg[key]; mid != "" {
			d.bond.MlagID = mid
			d.bond.Kind = "mlag"
		}
		bonds = append(bonds, d.bond)
	}
	sort.Slice(bonds, func(i, j int) bool { return bonds[i].Name < bonds[j].Name })
	return bonds
}

// parseCentecIPBrief 解析盛科 `show ip interface brief`
func parseCentecIPBrief(out string) (map[string][]model.PortIPAddress, []model.SVIIP) {
	if isCLIErrorOutput(out) {
		return nil, nil
	}
	clean := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(out, "\r", ""), "")
	ifaceIPs := make(map[string][]model.PortIPAddress)
	var sviIPs []model.SVIIP

	for _, rawLine := range strings.Split(clean, "\n") {
		fields := strings.Fields(strings.TrimSpace(rawLine))
		if len(fields) < 2 {
			continue
		}
		ifName := fields[0]
		lowName := strings.ToLower(ifName)
		if lowName == "interface" || strings.HasPrefix(lowName, "---") ||
			strings.HasPrefix(lowName, "lo") || strings.HasPrefix(lowName, "null") {
			continue
		}
		ip, prefix, status, ok := extractSwitchBriefIPAndStatus(fields)
		if !ok {
			continue
		}

		switch {
		case lowName == "mgmt-if" || strings.HasPrefix(lowName, "mgmt"):
			ifaceIPs["MGMT"] = append(ifaceIPs["MGMT"], model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "mgmt",
			})
		case strings.HasPrefix(lowName, "vlan"):
			sviIPs = append(sviIPs, model.SVIIP{
				Interface: ifName,
				IP:        ip,
				Prefix:    prefix,
				VLAN:      extractVLANNumber(ifName),
				Status:    status,
			})
		case centecPortNameRe.MatchString(ifName) || centecAggNameRe.MatchString(ifName):
			ifaceIPs[ifName] = append(ifaceIPs[ifName], model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "direct",
			})
		}
	}
	for k := range ifaceIPs {
		ifaceIPs[k] = dedupSortPortIPs(ifaceIPs[k])
	}
	return ifaceIPs, dedupSortSVIIPs(sviIPs)
}

// parseH3CBondsAndMLAG 解析华三 `display link-aggregation verbose` 与 `display m-lag summary`
func parseH3CBondsAndMLAG(aggOut, mlagOut, source string) []model.DeviceBondGroup {
	if isCLIErrorOutput(aggOut) {
		return nil
	}
	clean := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(aggOut, "\r", ""), "")

	// 解析 M-LAG 映射（canonical BAGG/RAGG -> mlagID）
	mlagByAgg := make(map[string]string)
	if !isCLIErrorOutput(mlagOut) {
		cleanMLAG := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(mlagOut, "\r", ""), "")
		for _, rawLine := range strings.Split(cleanMLAG, "\n") {
			fields := strings.Fields(strings.TrimSpace(rawLine))
			if len(fields) < 2 {
				continue
			}
			var aggCanon, mlagID string
			for _, f := range fields {
				tok := strings.Trim(f, ",:;()")
				if aggCanon == "" {
					if c, ok := normalizeH3CAggName(tok); ok {
						aggCanon = c
						continue
					}
				}
				if mlagID == "" && isDigitsOnly(tok) {
					mlagID = tok
				}
			}
			if aggCanon != "" && mlagID != "" {
				mlagByAgg[aggCanon] = mlagID
			}
		}
	}

	type h3cDraft struct {
		bond     model.DeviceBondGroup
		memSeen  map[string]bool
		upCount  int
		hasStat  bool
		inRemote bool
	}
	var drafts []*h3cDraft
	var cur *h3cDraft

	for _, rawLine := range strings.Split(clean, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		low := strings.ToLower(line)

		if strings.HasPrefix(low, "aggregate interface:") {
			rawName := strings.TrimSpace(line[len("aggregate interface:"):])
			canon, ok := normalizeH3CAggName(rawName)
			if !ok {
				cur = nil
				continue
			}
			cur = &h3cDraft{
				bond: model.DeviceBondGroup{
					Name:       canon,
					Kind:       "lag",
					LinkStatus: "unknown",
					Source:     source,
				},
				memSeen: map[string]bool{},
			}
			drafts = append(drafts, cur)
			continue
		}
		if cur == nil {
			continue
		}
		if strings.HasPrefix(low, "aggregation mode:") {
			modeVal := strings.ToLower(strings.TrimSpace(line[len("aggregation mode:"):]))
			if strings.Contains(modeVal, "dynamic") || strings.Contains(modeVal, "lacp") {
				cur.bond.Mode = "lacp"
			} else if strings.Contains(modeVal, "static") {
				cur.bond.Mode = "static"
			}
			continue
		}
		if low == "local:" || strings.HasPrefix(low, "local:") {
			cur.inRemote = false
			continue
		}
		if low == "remote:" || strings.HasPrefix(low, "remote:") {
			cur.inRemote = true
			continue
		}
		if cur.inRemote {
			continue
		}

		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		portTok := h3cPortFlagSuffixRe.ReplaceAllString(fields[0], "")
		m := h3cPhysPortRe.FindStringSubmatch(portTok)
		if len(m) != 3 {
			continue
		}
		shortName, _, _ := normalizeH3CShortPortName(m[1], m[2])
		if cur.memSeen[shortName] {
			continue
		}
		cur.memSeen[shortName] = true
		cur.bond.Members = append(cur.bond.Members, shortName)
		stat := strings.ToUpper(fields[1])
		if stat == "S" || stat == "U" || stat == "I" || strings.HasPrefix(stat, "S(") || strings.HasPrefix(stat, "U(") {
			cur.hasStat = true
			if stat == "S" || strings.HasPrefix(stat, "S(") {
				cur.upCount++
			}
		}
	}

	var bonds []model.DeviceBondGroup
	for _, d := range drafts {
		if len(d.bond.Members) == 0 {
			continue
		}
		if d.hasStat {
			switch {
			case d.upCount == len(d.bond.Members):
				d.bond.LinkStatus = "up"
			case d.upCount > 0:
				d.bond.LinkStatus = "degraded"
			default:
				d.bond.LinkStatus = "down"
			}
		}
		if mid := mlagByAgg[d.bond.Name]; mid != "" {
			d.bond.MlagID = mid
			d.bond.Kind = "mlag"
		}
		bonds = append(bonds, d.bond)
	}
	sort.Slice(bonds, func(i, j int) bool { return bonds[i].Name < bonds[j].Name })
	return bonds
}

// parseH3CIPBrief 解析华三 `display ip interface brief`
func parseH3CIPBrief(out string) (map[string][]model.PortIPAddress, []model.SVIIP) {
	if isCLIErrorOutput(out) {
		return nil, nil
	}
	clean := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(out, "\r", ""), "")
	ifaceIPs := make(map[string][]model.PortIPAddress)
	var sviIPs []model.SVIIP

	for _, rawLine := range strings.Split(clean, "\n") {
		fields := strings.Fields(strings.TrimSpace(rawLine))
		if len(fields) < 2 {
			continue
		}
		ifName := fields[0]
		lowName := strings.ToLower(ifName)
		if lowName == "interface" || strings.HasPrefix(lowName, "---") ||
			strings.HasPrefix(lowName, "inloop") || strings.HasPrefix(lowName, "loop") ||
			strings.HasPrefix(lowName, "null") {
			continue
		}

		ip, prefix, status, ok := extractSwitchBriefIPAndStatus(fields)
		if !ok {
			continue
		}

		if strings.HasPrefix(lowName, "m-ge") || strings.HasPrefix(lowName, "m-gigabitethernet") || strings.HasPrefix(lowName, "mge") {
			ifaceIPs["MGMT"] = append(ifaceIPs["MGMT"], model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "mgmt",
			})
			continue
		}
		if strings.HasPrefix(lowName, "vlan") {
			sviIPs = append(sviIPs, model.SVIIP{
				Interface: ifName,
				IP:        ip,
				Prefix:    prefix,
				VLAN:      extractVLANNumber(ifName),
				Status:    status,
			})
			continue
		}
		if canon, isAgg := normalizeH3CAggName(ifName); isAgg {
			ifaceIPs[canon] = append(ifaceIPs[canon], model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "direct",
			})
			continue
		}
		if m := h3cPhysPortRe.FindStringSubmatch(ifName); len(m) == 3 {
			shortName, _, _ := normalizeH3CShortPortName(m[1], m[2])
			ifaceIPs[shortName] = append(ifaceIPs[shortName], model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "direct",
			})
		}
	}
	for k := range ifaceIPs {
		ifaceIPs[k] = dedupSortPortIPs(ifaceIPs[k])
	}
	return ifaceIPs, dedupSortSVIIPs(sviIPs)
}

// parseDPtechBondsAndMLAG 解析迪普 `show link-aggregation` 与 `show m-lag`（出错或不支持时静默返回 nil）
func parseDPtechBondsAndMLAG(aggOut, mlagOut, source string) []model.DeviceBondGroup {
	if isCLIErrorOutput(aggOut) {
		return nil
	}
	clean := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(aggOut, "\r", ""), "")

	mlagByBond := make(map[string]string)
	if !isCLIErrorOutput(mlagOut) {
		cleanMLAG := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(mlagOut, "\r", ""), "")
		for _, rawLine := range strings.Split(cleanMLAG, "\n") {
			fields := strings.Fields(strings.TrimSpace(rawLine))
			if len(fields) < 2 {
				continue
			}
			var bName, mlagID string
			for _, f := range fields {
				tok := strings.Trim(f, ",:;()")
				if bName == "" && dptechBondNameRe.MatchString(tok) {
					bName = strings.ToLower(tok)
				} else if mlagID == "" && isDigitsOnly(tok) {
					mlagID = tok
				}
			}
			if bName != "" && mlagID != "" {
				mlagByBond[bName] = mlagID
			}
		}
	}

	type dpDraft struct {
		bond     model.DeviceBondGroup
		memSeen  map[string]bool
		upCount  int
		hasFlags bool
	}
	byName := make(map[string]*dpDraft)
	var order []string
	getOrCreate := func(name string) *dpDraft {
		key := strings.ToLower(name)
		if d, ok := byName[key]; ok {
			return d
		}
		d := &dpDraft{
			bond: model.DeviceBondGroup{
				Name:       name,
				Kind:       "lag",
				LinkStatus: "unknown",
				Source:     source,
			},
			memSeen: map[string]bool{},
		}
		byName[key] = d
		order = append(order, key)
		return d
	}

	var cur *dpDraft
	for _, rawLine := range strings.Split(clean, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "---") || strings.HasPrefix(line, "===") {
			continue
		}
		low := strings.ToLower(line)
		if strings.HasPrefix(low, "link-aggregation group:") || strings.HasPrefix(low, "aggregation group:") || strings.HasPrefix(low, "group:") {
			if idx := strings.IndexByte(line, ':'); idx > 0 {
				name := strings.Fields(strings.TrimSpace(line[idx+1:]))
				if len(name) > 0 && dptechBondNameRe.MatchString(name[0]) {
					cur = getOrCreate(name[0])
					continue
				}
			}
		}
		if cur != nil && strings.HasPrefix(low, "mode:") {
			mv := strings.ToLower(strings.TrimSpace(line[len("mode:"):]))
			if strings.Contains(mv, "lacp") || strings.Contains(mv, "dynamic") {
				cur.bond.Mode = "lacp"
			} else if strings.Contains(mv, "static") || strings.Contains(mv, "manual") {
				cur.bond.Mode = "static"
			}
			continue
		}
		if cur != nil && (strings.HasPrefix(low, "status:") || strings.HasPrefix(low, "state:")) {
			if idx := strings.IndexByte(line, ':'); idx > 0 {
				cur.bond.LinkStatus = normalizeSwitchInterfaceStatus(strings.TrimSpace(line[idx+1:]))
			}
			continue
		}

		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		startIdx := 0
		if dptechBondNameRe.MatchString(fields[0]) {
			cur = getOrCreate(fields[0])
			startIdx = 1
		}
		if cur == nil {
			continue
		}
		for i := startIdx; i < len(fields); i++ {
			tok := strings.Trim(fields[i], ",;")
			tl := strings.ToLower(tok)
			if tl == "lacp" || tl == "dynamic" {
				cur.bond.Mode = "lacp"
				continue
			}
			if tl == "static" || tl == "manual" {
				cur.bond.Mode = "static"
				continue
			}
			if m := dptechMemberTokRe.FindStringSubmatch(tok); len(m) >= 2 {
				mem := m[1]
				flag := ""
				if len(m) >= 3 {
					flag = strings.ToUpper(m[2])
				}
				// 检查下一个 token 是否为成员状态词（如 Selected / Unselected / up / down）
				if flag == "" && i+1 < len(fields) {
					nxt := strings.ToLower(strings.Trim(fields[i+1], ",;"))
					if nxt == "selected" || nxt == "unselected" || nxt == "up" || nxt == "down" {
						flag = strings.ToUpper(nxt)
					}
				}
				if !cur.memSeen[mem] {
					cur.memSeen[mem] = true
					cur.bond.Members = append(cur.bond.Members, mem)
					if flag != "" {
						cur.hasFlags = true
						if flag == "S" || flag == "SELECTED" || flag == "UP" {
							cur.upCount++
						}
					}
				}
				continue
			}
			if cur.bond.LinkStatus == "unknown" && (tl == "up" || tl == "down") {
				cur.bond.LinkStatus = tl
			}
		}
	}

	var bonds []model.DeviceBondGroup
	for _, key := range order {
		d := byName[key]
		if len(d.bond.Members) == 0 {
			continue
		}
		if d.hasFlags {
			switch {
			case d.upCount == len(d.bond.Members):
				d.bond.LinkStatus = "up"
			case d.upCount > 0:
				d.bond.LinkStatus = "degraded"
			default:
				d.bond.LinkStatus = "down"
			}
		}
		if mid := mlagByBond[key]; mid != "" {
			d.bond.MlagID = mid
			d.bond.Kind = "mlag"
		}
		bonds = append(bonds, d.bond)
	}
	sort.Slice(bonds, func(i, j int) bool { return bonds[i].Name < bonds[j].Name })
	return bonds
}

// parseDPtechIPBrief 解析迪普 `show ip interface brief`（出错或不支持时静默返回 nil）
func parseDPtechIPBrief(out string) (map[string][]model.PortIPAddress, []model.SVIIP) {
	if isCLIErrorOutput(out) {
		return nil, nil
	}
	clean := ansiCSIRegex.ReplaceAllString(strings.ReplaceAll(out, "\r", ""), "")
	ifaceIPs := make(map[string][]model.PortIPAddress)
	var sviIPs []model.SVIIP

	for _, rawLine := range strings.Split(clean, "\n") {
		fields := strings.Fields(strings.TrimSpace(rawLine))
		if len(fields) < 2 {
			continue
		}
		ifName := fields[0]
		lowName := strings.ToLower(ifName)
		if lowName == "interface" || strings.HasPrefix(lowName, "---") ||
			strings.HasPrefix(lowName, "lo") || strings.HasPrefix(lowName, "null") {
			continue
		}

		ip, prefix, status, ok := extractSwitchBriefIPAndStatus(fields)
		if !ok {
			continue
		}

		switch {
		case lowName == "meth0_0" || strings.HasPrefix(lowName, "meth") || strings.HasPrefix(lowName, "mgmt"):
			ifaceIPs["MGMT"] = append(ifaceIPs["MGMT"], model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "mgmt",
			})
		case strings.HasPrefix(lowName, "vlan"):
			sviIPs = append(sviIPs, model.SVIIP{
				Interface: ifName,
				IP:        ip,
				Prefix:    prefix,
				VLAN:      extractVLANNumber(ifName),
				Status:    status,
			})
		case dptechBondNameRe.MatchString(ifName) || dptechPhysPortRe.MatchString(ifName):
			ifaceIPs[ifName] = append(ifaceIPs[ifName], model.PortIPAddress{
				IP:     ip,
				Prefix: prefix,
				Source: "direct",
			})
		}
	}
	for k := range ifaceIPs {
		ifaceIPs[k] = dedupSortPortIPs(ifaceIPs[k])
	}
	return ifaceIPs, dedupSortSVIIPs(sviIPs)
}

// applySwitchBondsAndIPs 将解析出的接口 IP 挂载到交换机物理端口与聚合组，并将聚合组 IP 传播至其成员物理口，同时计算聚合组速率
func applySwitchBondsAndIPs(ports []model.DevicePort, bonds []model.DeviceBondGroup, ifaceIPs map[string][]model.PortIPAddress) ([]model.DevicePort, []model.DeviceBondGroup) {
	ipByLower := make(map[string][]model.PortIPAddress, len(ifaceIPs))
	for k, v := range ifaceIPs {
		lk := strings.ToLower(strings.TrimSpace(k))
		ipByLower[lk] = append(ipByLower[lk], v...)
	}

	portIdxByLower := make(map[string]int, len(ports))
	for i := range ports {
		lp := strings.ToLower(strings.TrimSpace(ports[i].Name))
		portIdxByLower[lp] = i
		if ips := ipByLower[lp]; len(ips) > 0 {
			ports[i].IPAddresses = append(ports[i].IPAddresses, ips...)
		}
	}

	for j := range bonds {
		if bonds[j].SpeedMbps == 0 {
			var sumUp, sumAll int
			for _, m := range bonds[j].Members {
				if pi, ok := portIdxByLower[strings.ToLower(strings.TrimSpace(m))]; ok {
					sp := ports[pi].SpeedMbps
					sumAll += sp
					if ports[pi].LinkStatus == "up" {
						sumUp += sp
					}
				}
			}
			if sumUp > 0 {
				bonds[j].SpeedMbps = sumUp
			} else {
				bonds[j].SpeedMbps = sumAll
			}
		}

		lb := strings.ToLower(strings.TrimSpace(bonds[j].Name))
		if ips := ipByLower[lb]; len(ips) > 0 {
			for _, ip := range ips {
				prop := model.PortIPAddress{
					IP:     ip.IP,
					Prefix: ip.Prefix,
					Source: "bond",
					Via:    bonds[j].Name,
				}
				bonds[j].IPAddresses = append(bonds[j].IPAddresses, prop)
				for _, m := range bonds[j].Members {
					if pi, ok := portIdxByLower[strings.ToLower(strings.TrimSpace(m))]; ok {
						ports[pi].IPAddresses = append(ports[pi].IPAddresses, prop)
					}
				}
			}
		}
		bonds[j].IPAddresses = dedupSortPortIPs(bonds[j].IPAddresses)
	}

	for i := range ports {
		ports[i].IPAddresses = dedupSortPortIPs(ports[i].IPAddresses)
	}

	return ports, bonds
}
