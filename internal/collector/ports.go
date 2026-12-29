package collector

import (
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LanceHE6/rackops/internal/model"
	"golang.org/x/crypto/ssh"
)

// readSSHPortsAndBonds 在单次 SSH 会话中采集物理网口、Bond 聚合组、IPv4 地址与 VLAN/Bridge/OVS 映射
func readSSHPortsAndBonds(client *ssh.Client) ([]model.DevicePort, []model.DeviceBondGroup) {
	session, err := client.NewSession()
	if err != nil {
		return nil, nil
	}
	defer session.Close()

	out, err := session.Output(linuxNetworkSnapshotCmd)
	if err != nil && len(out) == 0 {
		return nil, nil
	}
	return parseLinuxNetworkSnapshot(string(out))
}

// readSSHPorts 通过 OS 视图读取网口清单（只读命令），作为 Redfish 不可用时的回退
func readSSHPorts(client *ssh.Client) []model.DevicePort {
	ports, _ := readSSHPortsAndBonds(client)
	return ports
}

var trailingDigitsRe = regexp.MustCompile(`(\d+)$`)

func parseFlexJSONString(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	var str string
	if err := json.Unmarshal(raw, &str); err == nil {
		return strings.TrimSpace(str)
	}
	var num float64
	if err := json.Unmarshal(raw, &num); err == nil {
		return strconv.Itoa(int(num))
	}
	return ""
}

func parseAssociatedMACs(raw json.RawMessage) []string {
	if len(raw) == 0 {
		return nil
	}
	var out []string
	var strs []string
	if err := json.Unmarshal(raw, &strs); err == nil {
		for _, item := range strs {
			if m := NormalizeMAC(item); m != "" && m != "00:00:00:00:00:00" {
				out = append(out, m)
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	var objs []struct {
		Address string `json:"address"`
	}
	if err := json.Unmarshal(raw, &objs); err == nil {
		for _, obj := range objs {
			if m := NormalizeMAC(obj.Address); m != "" && m != "00:00:00:00:00:00" {
				out = append(out, m)
			}
		}
	}
	return out
}

func parseCardSpeedMbps(cardModel, modelStr string) int {
	for _, src := range []string{cardModel, modelStr} {
		u := strings.ToUpper(strings.TrimSpace(src))
		if u == "" {
			continue
		}
		switch {
		case strings.Contains(u, "100G"):
			return 100000
		case strings.Contains(u, "40G"):
			return 40000
		case strings.Contains(u, "25G"):
			return 25000
		case strings.Contains(u, "10G"):
			return 10000
		case strings.Contains(u, "2.5G"):
			return 2500
		case strings.Contains(u, "1G"):
			return 1000
		}
	}
	return 0
}

func isDigitsOnly(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func redfishCardTag(adapterID string, idx int) string {
	id := strings.TrimSpace(adapterID)
	if id == "" {
		return fmt.Sprintf("NIC%d", idx+1)
	}
	lower := strings.ToLower(id)
	prefix := "NIC"
	if strings.Contains(lower, "onboard") || strings.Contains(lower, "lom") {
		prefix = "LOM"
	}
	if m := trailingDigitsRe.FindStringSubmatch(id); len(m) == 2 {
		return prefix + m[1]
	}
	return id
}

func collectRedfishMemberPaths(client *http.Client, base, collPath, user, password string) []string {
	body, ok := redfishGET(client, base+collPath, user, password)
	if !ok {
		return nil
	}
	var coll struct {
		Members []struct {
			ODataID string `json:"@odata.id"`
		} `json:"Members"`
	}
	if err := json.Unmarshal(body, &coll); err != nil {
		return nil
	}
	var out []string
	for _, m := range coll.Members {
		if u := absURL(base, m.ODataID); u != "" {
			out = append(out, u)
		}
	}
	return out
}

// redfishPorts 通过 Redfish NetworkAdapters（含浪潮 Oem.NetworkPorts）及 EthernetInterfaces 读取网卡端口（只读）
func redfishPorts(dev *model.Device, cred *model.DeviceCredential, password string) []model.DevicePort {
	if dev.BmcIP == "" || cred == nil {
		return nil
	}
	port := cred.BmcPort
	if port <= 0 {
		port = 443
	}
	client := &http.Client{
		Timeout: 8 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
		},
	}
	base := "https://" + net.JoinHostPort(dev.BmcIP, strconv.Itoa(port)) + "/redfish/v1"

	// 发现网卡集合候选路径：优先动态 Systems/Chassis 成员，兼容 /Systems/1 与 /Chassis/1
	seenCand := map[string]bool{}
	var adapterCollURLs []string
	addAdapterColl := func(u string) {
		if u == "" || seenCand[u] {
			return
		}
		seenCand[u] = true
		adapterCollURLs = append(adapterCollURLs, u)
	}
	var systemURLs []string
	seenSys := map[string]bool{}
	addSys := func(u string) {
		if u == "" || seenSys[u] {
			return
		}
		seenSys[u] = true
		systemURLs = append(systemURLs, u)
	}

	for _, su := range collectRedfishMemberPaths(client, base, "/Systems", cred.BmcUser, password) {
		addSys(su)
		addAdapterColl(strings.TrimRight(su, "/") + "/NetworkAdapters")
	}
	addSys(base + "/Systems/1")
	addAdapterColl(base + "/Systems/1/NetworkAdapters")

	for _, cu := range collectRedfishMemberPaths(client, base, "/Chassis", cred.BmcUser, password) {
		addAdapterColl(strings.TrimRight(cu, "/") + "/NetworkAdapters")
	}
	addAdapterColl(base + "/Chassis/1/NetworkAdapters")

	var adapters []string
	for _, collURL := range adapterCollURLs {
		body, ok := redfishGET(client, collURL, cred.BmcUser, password)
		if !ok {
			continue
		}
		var coll struct {
			Members []struct {
				ODataID string `json:"@odata.id"`
			} `json:"Members"`
		}
		if err := json.Unmarshal(body, &coll); err != nil || len(coll.Members) == 0 {
			continue
		}
		for _, m := range coll.Members {
			if u := absURL(base, m.ODataID); u != "" {
				adapters = append(adapters, u)
			}
		}
		if len(adapters) > 0 {
			break
		}
	}

	ports := []model.DevicePort{}
	globalSeq := 0
	for adapterIdx, adapterURL := range adapters {
		adapterBody, ok := redfishGET(client, adapterURL, cred.BmcUser, password)
		if !ok {
			continue
		}
		var adapter struct {
			ID         string `json:"Id"`
			Name       string `json:"Name"`
			Model      string `json:"Model"`
			PartNumber string `json:"PartNumber"`
			Ports      struct {
				ODataID string `json:"@odata.id"`
			} `json:"Ports"`
			NetworkPorts struct {
				ODataID string `json:"@odata.id"`
			} `json:"NetworkPorts"`
			Oem struct {
				CardModel    string `json:"CardModel"`
				NetworkPorts []struct {
					ODataID string `json:"@odata.id"`
				} `json:"NetworkPorts"`
			} `json:"Oem"`
		}
		if err := json.Unmarshal(adapterBody, &adapter); err != nil {
			continue
		}
		adapterName := strings.TrimSpace(adapter.Model)
		if strings.HasPrefix(strings.ToLower(adapterName), "0x") && strings.TrimSpace(adapter.Oem.CardModel) != "" {
			adapterName = strings.TrimSpace(adapter.Oem.CardModel) + " (" + adapterName + ")"
		} else if adapterName == "" {
			adapterName = strings.TrimSpace(adapter.Oem.CardModel)
		}
		if adapterName == "" {
			adapterName = strings.TrimSpace(adapter.Name)
		}
		cardTag := redfishCardTag(adapter.ID, adapterIdx)
		if adapter.ID != "" && adapterName != "" && !strings.Contains(adapterName, cardTag) {
			adapterName = cardTag + " · " + adapterName
		}

		var portURLs []string
		portsRef := adapter.Ports.ODataID
		if portsRef == "" {
			portsRef = adapter.NetworkPorts.ODataID
		}
		if portsURL := absURL(base, portsRef); portsURL != "" {
			if body, ok := redfishGET(client, portsURL, cred.BmcUser, password); ok {
				var coll struct {
					Members []struct {
						ODataID string `json:"@odata.id"`
					} `json:"Members"`
				}
				if err := json.Unmarshal(body, &coll); err == nil {
					for _, m := range coll.Members {
						if u := absURL(base, m.ODataID); u != "" {
							portURLs = append(portURLs, u)
						}
					}
				}
			}
		}
		// 浪潮 M5/M6：NetworkPorts 数组直接挂在 Oem.NetworkPorts
		if len(portURLs) == 0 && len(adapter.Oem.NetworkPorts) > 0 {
			for _, m := range adapter.Oem.NetworkPorts {
				if u := absURL(base, m.ODataID); u != "" {
					portURLs = append(portURLs, u)
				}
			}
		}

		cardFallbackSpeed := parseCardSpeedMbps(adapter.Oem.CardModel, adapter.Model)

		for idx, portURL := range portURLs {
			pBody, ok := redfishGET(client, portURL, cred.BmcUser, password)
			if !ok {
				continue
			}
			var raw struct {
				ID                         json.RawMessage `json:"Id"`
				Name                       json.RawMessage `json:"Name"`
				PhysicalPortNumber         json.RawMessage `json:"PhysicalPortNumber"`
				CurrentSpeedGbps           float64         `json:"CurrentSpeedGbps"`
				MaxSpeedGbps               float64         `json:"MaxSpeedGbps"`
				MediaType                  string          `json:"MediaType"`
				AssociatedNetworkAddresses json.RawMessage `json:"AssociatedNetworkAddresses"`
				Status                     struct {
					State  string `json:"State"`
					Health string `json:"Health"`
				} `json:"Status"`
				LinkStatus string `json:"LinkStatus"`
				Oem        struct {
					Inspur struct {
						PortType string `json:"PortType"`
						BDF      string `json:"BDF"`
					} `json:"Inspur"`
				} `json:"Oem"`
			}
			if err := json.Unmarshal(pBody, &raw); err != nil {
				continue
			}
			rawName := parseFlexJSONString(raw.Name)
			portNum := parseFlexJSONString(raw.PhysicalPortNumber)
			if portNum == "" {
				portNum = parseFlexJSONString(raw.ID)
			}
			name := rawName
			if name == "" || isDigitsOnly(name) {
				num := portNum
				if num == "" {
					num = strconv.Itoa(idx + 1)
				}
				if adapter.ID != "" {
					name = fmt.Sprintf("%s-P%s", cardTag, num)
				} else {
					name = "Port" + num
				}
			}

			speedMbps := int(raw.CurrentSpeedGbps * 1000)
			if speedMbps == 0 {
				speedMbps = int(raw.MaxSpeedGbps * 1000)
			}
			if speedMbps == 0 {
				speedMbps = cardFallbackSpeed
			}

			kind := model.PortKindUnknown
			media := model.PortMediaCopper
			portTypeLower := strings.ToLower(strings.TrimSpace(raw.Oem.Inspur.PortType))
			switch {
			case strings.EqualFold(raw.MediaType, "Fiber") || strings.Contains(portTypeLower, "optical"):
				media = model.PortMediaFiber
			case strings.EqualFold(raw.MediaType, "Copper") || strings.Contains(portTypeLower, "electric") || strings.Contains(portTypeLower, "rj45"):
				media = model.PortMediaCopper
			}
			switch {
			case speedMbps >= 40000:
				kind = model.PortKindQSFP
			case speedMbps >= 25000:
				kind = model.PortKindSFP28
			case speedMbps >= 10000:
				kind = model.PortKindSFPPlus
			case media == model.PortMediaCopper:
				kind = model.PortKindRJ45
			case media == model.PortMediaFiber:
				kind = model.PortKindSFP
			}
			linkStatus := "unknown"
			switch strings.ToLower(strings.TrimSpace(raw.LinkStatus)) {
			case "up", "linkup":
				linkStatus = "up"
			case "down", "linkdown":
				linkStatus = "down"
			}
			mac := ""
			if macs := parseAssociatedMACs(raw.AssociatedNetworkAddresses); len(macs) > 0 {
				mac = macs[0]
			}
			globalSeq++
			ports = append(ports, model.DevicePort{
				Name:       name,
				Kind:       kind,
				SpeedMbps:  speedMbps,
				Media:      media,
				Source:     "redfish",
				Mac:        mac,
				Adapter:    adapterName,
				LinkStatus: linkStatus,
				Seq:        globalSeq,
			})
		}
	}
	if len(ports) > 0 {
		return ports
	}

	// 兜底：部分厂商（如华为 iBMC / 浪潮旧固件 / 国产服务器）将网口放在 Systems/{id}/EthernetInterfaces
	for _, sysURL := range systemURLs {
		collURL := strings.TrimRight(sysURL, "/") + "/EthernetInterfaces"
		body, ok := redfishGET(client, collURL, cred.BmcUser, password)
		if !ok {
			continue
		}
		var coll struct {
			Members []struct {
				ODataID string `json:"@odata.id"`
			} `json:"Members"`
		}
		if err := json.Unmarshal(body, &coll); err != nil || len(coll.Members) == 0 {
			continue
		}
		var ethPorts []model.DevicePort
		for idx, m := range coll.Members {
			pBody, ok := redfishGET(client, absURL(base, m.ODataID), cred.BmcUser, password)
			if !ok {
				continue
			}
			var eth struct {
				Name                string `json:"Name"`
				ID                  string `json:"Id"`
				MACAddress          string `json:"MACAddress"`
				PermanentMACAddress string `json:"PermanentMACAddress"`
				SpeedMbps           int    `json:"SpeedMbps"`
				LinkStatus          string `json:"LinkStatus"`
			}
			if err := json.Unmarshal(pBody, &eth); err != nil {
				continue
			}
			mac := NormalizeMAC(eth.MACAddress)
			if mac == "" || mac == "00:00:00:00:00:00" {
				mac = NormalizeMAC(eth.PermanentMACAddress)
			}
			if mac == "" || mac == "00:00:00:00:00:00" {
				continue
			}
			name := strings.TrimSpace(eth.ID)
			if name == "" {
				name = strings.TrimSpace(eth.Name)
			}
			kind := model.PortKindRJ45
			media := model.PortMediaCopper
			if eth.SpeedMbps >= 40000 {
				kind, media = model.PortKindQSFP, model.PortMediaFiber
			} else if eth.SpeedMbps >= 25000 {
				kind, media = model.PortKindSFP28, model.PortMediaFiber
			} else if eth.SpeedMbps >= 10000 {
				kind, media = model.PortKindSFPPlus, model.PortMediaFiber
			}
			ls := "unknown"
			switch strings.ToLower(strings.TrimSpace(eth.LinkStatus)) {
			case "up", "linkup":
				ls = "up"
			case "down", "linkdown":
				ls = "down"
			}
			ethPorts = append(ethPorts, model.DevicePort{
				Name: name, Kind: kind, SpeedMbps: eth.SpeedMbps, Media: media,
				Source: "redfish", Mac: mac, LinkStatus: ls, Seq: idx + 1,
			})
		}
		if len(ethPorts) > 0 {
			return ethPorts
		}
	}
	return nil
}

type bmcPortInfo struct {
	Mac         string
	SpeedMbps   int
	LinkStatus  string
	IPAddresses []model.PortIPAddress
}

// readRedfishBMCMAC 通过 Redfish Managers EthernetInterfaces 读取服务器带外 BMC 口 MAC 与 IPv4
func readRedfishBMCMAC(client *http.Client, baseURL, bmcIP, user, password string) bmcPortInfo {
	var ifaceCollections []string
	if body, ok := redfishGET(client, baseURL+"/Managers", user, password); ok {
		var mgrs struct {
			Members []struct {
				ODataID string `json:"@odata.id"`
			} `json:"Members"`
		}
		if err := json.Unmarshal(body, &mgrs); err == nil {
			for _, m := range mgrs.Members {
				mURL := absURL(baseURL, m.ODataID)
				if mBody, ok := redfishGET(client, mURL, user, password); ok {
					var mgr struct {
						EthernetInterfaces struct {
							ODataID string `json:"@odata.id"`
						} `json:"EthernetInterfaces"`
					}
					if err := json.Unmarshal(mBody, &mgr); err == nil && mgr.EthernetInterfaces.ODataID != "" {
						ifaceCollections = append(ifaceCollections, absURL(baseURL, mgr.EthernetInterfaces.ODataID))
						continue
					}
				}
				ifaceCollections = append(ifaceCollections, strings.TrimRight(mURL, "/")+"/EthernetInterfaces")
			}
		}
	}
	if len(ifaceCollections) == 0 {
		ifaceCollections = []string{baseURL + "/Managers/1/EthernetInterfaces"}
	}

	type redfishIPv4Entry struct {
		Address    string `json:"Address"`
		SubnetMask string `json:"SubnetMask"`
	}
	extractBMCIPs := func(entries []redfishIPv4Entry) []model.PortIPAddress {
		var out []model.PortIPAddress
		for _, item := range entries {
			ip, pref, ok := parseIPv4WithPrefix(item.Address)
			if !ok {
				continue
			}
			if pref == 0 {
				pref = subnetMaskToPrefix(item.SubnetMask)
			}
			out = append(out, model.PortIPAddress{
				IP:     ip,
				Prefix: pref,
				Source: "bmc",
			})
		}
		return dedupSortPortIPs(out)
	}

	var fallback bmcPortInfo
	cleanBmcIP := strings.TrimSpace(bmcIP)
	for _, collURL := range ifaceCollections {
		body, ok := redfishGET(client, collURL, user, password)
		if !ok {
			continue
		}
		var coll struct {
			Members []struct {
				ODataID string `json:"@odata.id"`
			} `json:"Members"`
		}
		if err := json.Unmarshal(body, &coll); err != nil {
			continue
		}
		for _, m := range coll.Members {
			pBody, ok := redfishGET(client, absURL(baseURL, m.ODataID), user, password)
			if !ok {
				continue
			}
			var eth struct {
				MACAddress          string             `json:"MACAddress"`
				PermanentMACAddress string             `json:"PermanentMACAddress"`
				SpeedMbps           int                `json:"SpeedMbps"`
				LinkStatus          string             `json:"LinkStatus"`
				IPv4Addresses       []redfishIPv4Entry `json:"IPv4Addresses"`
				IPv4StaticAddresses []redfishIPv4Entry `json:"IPv4StaticAddresses"`
			}
			if err := json.Unmarshal(pBody, &eth); err != nil {
				continue
			}
			mac := NormalizeMAC(eth.MACAddress)
			if mac == "" {
				mac = NormalizeMAC(eth.PermanentMACAddress)
			}
			if mac == "00:00:00:00:00:00" {
				mac = ""
			}
			ips := extractBMCIPs(eth.IPv4Addresses)
			if len(ips) == 0 {
				ips = extractBMCIPs(eth.IPv4StaticAddresses)
			}
			if mac == "" && len(ips) == 0 {
				continue
			}
			ls := "unknown"
			switch strings.ToLower(strings.TrimSpace(eth.LinkStatus)) {
			case "up", "linkup":
				ls = "up"
			case "down", "linkdown":
				ls = "down"
			}
			info := bmcPortInfo{Mac: mac, SpeedMbps: eth.SpeedMbps, LinkStatus: ls, IPAddresses: ips}
			matchedIP := false
			if cleanBmcIP != "" {
				for _, ip := range ips {
					if ip.IP == cleanBmcIP {
						matchedIP = true
						break
					}
				}
			}
			if matchedIP {
				return info
			}
			if fallback.Mac == "" && (info.Mac != "" || len(fallback.IPAddresses) == 0) {
				fallback = info
			}
		}
	}
	return fallback
}

// SyncDevicePortsResult 单台设备网口采集同步结果
type SyncDevicePortsResult struct {
	DeviceID   int64  `json:"device_id"`
	DeviceName string `json:"device_name"`
	MgmtIP     string `json:"mgmt_ip"`
	SpBIP      string `json:"sp_b_ip,omitempty"`
	BmcIP      string `json:"bmc_ip"`
	Source     string `json:"source,omitempty"`
	Synced     int    `json:"synced"`
	BMCSynced  bool   `json:"bmc_synced,omitempty"`
	BMCMAC     string `json:"bmc_mac,omitempty"`
	Warning    string `json:"warning,omitempty"`
	Error      string `json:"error,omitempty"`
}

// mergeDualSPPorts 合并 SAN SP-A 与 SP-B 两个控制器采集到的网口：
// SP-A 保留原名；SP-B 中与 SP-A 重复 MAC 的口跳过，本地同名口（eth_1_* -> eth_2_*，其余加 sp2_ 前缀）区分两组，避免唯一索引冲突覆盖。
func mergeDualSPPorts(portsA, portsB []model.DevicePort) []model.DevicePort {
	merged, _ := mergeDualSPPortsAndBonds(portsA, portsB, nil, nil)
	return merged
}

// mergeDualSPPortsAndBonds 合并 SAN SP-A 与 SP-B 的物理网口与 Bond 聚合组，保证 SP-B 端口改名后 Bond 名称与成员一致。
func mergeDualSPPortsAndBonds(portsA, portsB []model.DevicePort, bondsA, bondsB []model.DeviceBondGroup) ([]model.DevicePort, []model.DeviceBondGroup) {
	if len(portsB) == 0 && len(bondsB) == 0 {
		return portsA, bondsA
	}
	merged := make([]model.DevicePort, 0, len(portsA)+len(portsB))
	usedNames := make(map[string]bool, len(portsA)+len(portsB))
	seenMACs := make(map[string]bool, len(portsA)+len(portsB))

	for _, p := range portsA {
		merged = append(merged, p)
		usedNames[p.Name] = true
		mac := strings.ToLower(strings.TrimSpace(p.Mac))
		if mac != "" && mac != "00:00:00:00:00:00" {
			seenMACs[mac] = true
		}
	}

	hasNativeEth2InB := false
	for _, p := range portsB {
		if strings.HasPrefix(strings.ToLower(p.Name), "eth_2_") {
			hasNativeEth2InB = true
			break
		}
	}

	spBPortMap := make(map[string]string, len(portsB))
	spBStartIdx := len(merged)
	for _, p := range portsB {
		origName := p.Name
		mac := strings.ToLower(strings.TrimSpace(p.Mac))
		if mac != "" && mac != "00:00:00:00:00:00" && seenMACs[mac] {
			continue
		}
		lowerName := strings.ToLower(p.Name)
		if !hasNativeEth2InB && strings.HasPrefix(lowerName, "eth_1_") {
			p.Name = "eth_2_" + p.Name[len("eth_1_"):]
		} else if !strings.HasPrefix(lowerName, "eth_2_") && !strings.HasPrefix(lowerName, "sp2_") {
			p.Name = "sp2_" + p.Name
		}
		base := p.Name
		for suffix := 2; usedNames[p.Name]; suffix++ {
			p.Name = fmt.Sprintf("%s_%d", base, suffix)
		}
		usedNames[p.Name] = true
		if mac != "" && mac != "00:00:00:00:00:00" {
			seenMACs[mac] = true
		}
		spBPortMap[origName] = p.Name
		merged = append(merged, p)
	}
	for i := range merged {
		merged[i].Seq = i + 1
	}

	mergedBonds := make([]model.DeviceBondGroup, 0, len(bondsA)+len(bondsB))
	usedBondNames := make(map[string]bool, len(bondsA)+len(bondsB))
	for _, b := range bondsA {
		mergedBonds = append(mergedBonds, b)
		usedBondNames[b.Name] = true
	}

	spBBondNameMap := make(map[string]string, len(bondsB))
	for _, b := range bondsB {
		origBondName := b.Name
		if usedBondNames[b.Name] || !strings.HasPrefix(strings.ToLower(b.Name), "sp2_") {
			if !strings.HasPrefix(strings.ToLower(b.Name), "sp2_") {
				b.Name = "sp2_" + b.Name
			}
			base := b.Name
			for suffix := 2; usedBondNames[b.Name]; suffix++ {
				b.Name = fmt.Sprintf("%s_%d", base, suffix)
			}
		}
		usedBondNames[b.Name] = true
		spBBondNameMap[origBondName] = b.Name

		if len(b.Members) > 0 {
			remapped := make([]string, 0, len(b.Members))
			for _, m := range b.Members {
				if mapped, ok := spBPortMap[m]; ok {
					remapped = append(remapped, mapped)
				} else {
					remapped = append(remapped, m)
				}
			}
			b.Members = remapped
		}
		if b.ActiveSlave != "" {
			if mapped, ok := spBPortMap[b.ActiveSlave]; ok {
				b.ActiveSlave = mapped
			}
		}
		if len(b.IPAddresses) > 0 && b.Name != origBondName {
			ips := make([]model.PortIPAddress, len(b.IPAddresses))
			for i, ip := range b.IPAddresses {
				if ip.Via == origBondName {
					ip.Via = b.Name
				}
				ips[i] = ip
			}
			b.IPAddresses = dedupSortPortIPs(ips)
		}
		mergedBonds = append(mergedBonds, b)
	}

	if len(spBBondNameMap) > 0 {
		for i := spBStartIdx; i < len(merged); i++ {
			if len(merged[i].IPAddresses) == 0 {
				continue
			}
			changed := false
			ips := make([]model.PortIPAddress, len(merged[i].IPAddresses))
			for j, ip := range merged[i].IPAddresses {
				if newVia, ok := spBBondNameMap[ip.Via]; ok && newVia != ip.Via {
					ip.Via = newVia
					changed = true
				}
				ips[j] = ip
			}
			if changed {
				merged[i].IPAddresses = dedupSortPortIPs(ips)
			}
		}
	}

	return merged, mergedBonds
}

func (e *Engine) syncSingleDevicePorts(id int64) SyncDevicePortsResult {
	dev, err := e.repo.GetDeviceByID(id)
	if err != nil {
		return SyncDevicePortsResult{DeviceID: id, Error: err.Error()}
	}
	if dev.MountStatus == model.MountStatusUnmounted {
		return SyncDevicePortsResult{
			DeviceID:   dev.ID,
			DeviceName: dev.Name,
			Error:      "设备已下架，跳过端口同步",
		}
	}
	res := SyncDevicePortsResult{
		DeviceID:   dev.ID,
		DeviceName: dev.Name,
		MgmtIP:     dev.MgmtIP,
		SpBIP:      dev.SpBIP,
		BmcIP:      dev.BmcIP,
	}
	cred, bmcPass, sshSecret, spBSSHSecret, _ := e.repo.GetDecryptedDeviceCredentialFull(dev.ID)
	var ports []model.DevicePort
	var bonds []model.DeviceBondGroup
	var bondsCollected bool
	var sviIPs []model.SVIIP
	var sviCollected bool
	var errs []string

	// 0. 交换机通过 SSH/Telnet 自动探测物理网口、聚合组与 SVI IP（支持盛科 / 华三 / 迪普 / 博科）
	if dev.Type == model.DeviceTypeSwitch {
		swRes, swErr := probeSwitchPorts(dev, cred, sshSecret)
		if swErr != nil {
			errs = append(errs, swErr.Error())
		} else {
			swPorts := swRes.Ports
			swBonds := swRes.Bonds
			if existing, lErr := e.repo.ListPortsByDevice(dev.ID); lErr == nil && len(existing) > 0 {
				swPorts, swBonds = alignSwitchPortsAndBonds(swPorts, swBonds, existing)
			}
			ports = swPorts
			bonds = swBonds
			bondsCollected = swRes.HasBondScan
			sviIPs = swRes.SVIIPs
			sviCollected = swRes.HasSVIScan
			res.Source = swRes.Source
		}
	}

	// 1. 主机/存储优先通过 OS SSH 读取物理 NIC、Bond 聚合组与 IPv4（存储同时支持 SP-A 与 SP-B 双控抓取）
	if dev.Type != model.DeviceTypeSwitch && cred != nil && cred.TerminalProtocol != "telnet" {
		var portsA, portsB []model.DevicePort
		var bondsA, bondsB []model.DeviceBondGroup
		sshOK := false
		if strings.TrimSpace(dev.MgmtIP) != "" && (cred.SSHUser != "" || sshSecret != "") {
			portA, userA, authA, secA := cred.ResolveSSHCreds("sp1", sshSecret, "")
			clientA, dialErr := dialSSHClient(dev.MgmtIP, portA, userA, authA, secA, 5*time.Second)
			if dialErr != nil {
				prefix := "SSH"
				if dev.Type == model.DeviceTypeStorage && strings.TrimSpace(dev.SpBIP) != "" {
					prefix = "SP-1 SSH"
				}
				errs = append(errs, prefix+": "+dialErr.Error())
			} else {
				portsA, bondsA = readSSHPortsAndBonds(clientA)
				clientA.Close()
				if len(portsA) > 0 {
					sshOK = true
				} else {
					errs = append(errs, "SP-1 SSH 已登录但未读取到带驱动的物理网卡")
				}
			}
		}

		if (dev.Type == model.DeviceTypeStorage || strings.TrimSpace(dev.SpBIP) != "") &&
			strings.TrimSpace(dev.SpBIP) != "" &&
			strings.TrimSpace(dev.SpBIP) != strings.TrimSpace(dev.MgmtIP) {
			portB, userB, authB, secB := cred.ResolveSSHCreds("sp2", sshSecret, spBSSHSecret)
			if userB != "" || secB != "" {
				clientB, dialErrB := dialSSHClient(dev.SpBIP, portB, userB, authB, secB, 5*time.Second)
				if dialErrB != nil {
					errs = append(errs, "SP-2 SSH: "+dialErrB.Error())
				} else {
					portsB, bondsB = readSSHPortsAndBonds(clientB)
					clientB.Close()
					if len(portsB) > 0 {
						sshOK = true
					} else {
						errs = append(errs, "SP-2 SSH 已登录但未读取到带驱动的物理网卡")
					}
				}
			}
		}

		ports, bonds = mergeDualSPPortsAndBonds(portsA, portsB, bondsA, bondsB)
		if len(ports) > 0 {
			res.Source = "ssh"
			bondsCollected = sshOK
		}
	}

	// 2. 若 SSH 未拿到业务网口，尝试 Redfish NetworkAdapters
	if len(ports) == 0 && dev.BmcIP != "" && cred != nil && cred.BmcUser != "" && bmcPass != "" {
		ports = redfishPorts(dev, cred, bmcPass)
		if len(ports) > 0 {
			res.Source = "redfish"
		} else {
			errs = append(errs, "Redfish 未返回有效业务网卡")
		}
	}

	if len(ports) > 0 {
		n, upErr := e.repo.UpsertCollectedPorts(dev.ID, ports)
		if upErr != nil {
			errs = append(errs, fmt.Sprintf("入库失败: %v", upErr))
		} else {
			res.Synced = n
		}
	}
	if bondsCollected {
		if bErr := e.repo.UpsertDeviceBonds(dev.ID, bonds); bErr != nil {
			errs = append(errs, fmt.Sprintf("聚合组入库失败: %v", bErr))
		}
	}
	if sviCollected {
		if sErr := e.repo.UpdateDeviceSVIIPs(dev.ID, sviIPs); sErr != nil {
			errs = append(errs, fmt.Sprintf("SVI IP 入库失败: %v", sErr))
		}
	}

	// 3. 对服务器尝试同步带外 BMC 口 MAC 与 IP（Managers/EthernetInterfaces）
	if dev.Type == model.DeviceTypeServer && dev.BmcIP != "" && cred != nil && cred.BmcUser != "" && bmcPass != "" {
		bPort := cred.BmcPort
		if bPort <= 0 {
			bPort = 443
		}
		client := &http.Client{
			Timeout: 6 * time.Second,
			Transport: &http.Transport{
				TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
			},
		}
		baseURL := "https://" + net.JoinHostPort(strings.TrimSpace(dev.BmcIP), strconv.Itoa(bPort)) + "/redfish/v1"
		bmcInfo := readRedfishBMCMAC(client, baseURL, dev.BmcIP, cred.BmcUser, bmcPass)
		if bmcInfo.Mac != "" || len(bmcInfo.IPAddresses) > 0 {
			if _, bmErr := e.repo.BackfillDeviceBMCPort(dev.ID, bmcInfo.Mac, bmcInfo.SpeedMbps, bmcInfo.LinkStatus, bmcInfo.IPAddresses); bmErr == nil {
				res.BMCSynced = true
				res.BMCMAC = bmcInfo.Mac
				if res.Source == "" {
					res.Source = "redfish_bmc"
				}
			}
		} else if res.Synced == 0 {
			errs = append(errs, "Redfish Managers 未返回 BMC MAC")
		}
	}

	if res.Synced == 0 && !res.BMCSynced {
		if len(errs) > 0 {
			res.Error = strings.Join(errs, "; ")
		} else {
			res.Error = "缺少可用的 SSH 或 Redfish 凭据"
		}
	} else if len(errs) > 0 {
		res.Warning = strings.Join(errs, "; ")
	}
	return res
}

// SyncDevicePorts 对指定设备并发执行只读网口与 MAC 同步（OS SSH + Redfish 网卡/BMC）
func (e *Engine) SyncDevicePorts(deviceIDs []int64) []SyncDevicePortsResult {
	results := make([]SyncDevicePortsResult, len(deviceIDs))
	if len(deviceIDs) == 0 {
		return results
	}
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	for i, id := range deviceIDs {
		wg.Add(1)
		go func(idx int, devID int64) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			results[idx] = e.syncSingleDevicePorts(devID)
		}(i, id)
	}
	wg.Wait()
	return results
}
