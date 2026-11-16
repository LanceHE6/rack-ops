package collector

import (
	"crypto/tls"
	"encoding/json"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/LanceHE6/rackops/internal/model"
	"golang.org/x/crypto/ssh"
)

// sshPorts 通过 OS 视图读取网口清单（只读命令），作为 Redfish 不可用时的回退
func readSSHPorts(client *ssh.Client) []model.DevicePort {
	session, err := client.NewSession()
	if err != nil {
		return nil
	}
	defer session.Close()

	// 只取物理网口：/sys/class/net/<if>/device 存在才是真实 NIC，可过滤 bond/bridge/docker/veth/overlay 等逻辑口
	cmd := `for d in /sys/class/net/*; do n=${d##*/}; [ "$n" = "lo" ] && continue; [ -e "$d/device" ] || continue; ` +
		`mac=$(cat $d/address 2>/dev/null); st=$(cat $d/operstate 2>/dev/null); ` +
		`sp=$(cat $d/speed 2>/dev/null); dv=$(basename $(readlink -f $d/device/driver 2>/dev/null) 2>/dev/null); ` +
		`echo "$n|$mac|$st|$sp|$dv"; done`
	out, err := session.Output(cmd)
	if err != nil && len(out) == 0 {
		return nil
	}

	ports := []model.DevicePort{}
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		f := strings.Split(line, "|")
		if len(f) < 5 {
			continue
		}
		name := f[0]
		mac := f[1]
		oper := f[2]
		speedMbps, _ := strconv.Atoi(strings.TrimSpace(f[3]))
		if speedMbps < 0 {
			speedMbps = 0
		}
		driver := strings.ToLower(strings.TrimSpace(f[4]))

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
		// 网卡驱动可进一步判断光口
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

		// 没有 /sys/class/net/<if>/device/driver 的都不是物理网卡（bond/bridge/docker/veth/overlay 等），跳过
		if driver == "" {
			continue
		}
		// 跳过 VLAN/子接口（名字带点）
		if strings.Contains(name, ".") {
			continue
		}
		adapter := driver

		ports = append(ports, model.DevicePort{
			Name:       name,
			Kind:       kind,
			SpeedMbps:  speedMbps,
			Media:      media,
			Source:     "ssh",
			Mac:        mac,
			Adapter:    adapter,
			LinkStatus: linkStatus,
		})
	}
	sort.Slice(ports, func(i, j int) bool { return ports[i].Name < ports[j].Name })
	for i := range ports {
		ports[i].Seq = i + 1
	}
	return ports
}

// redfishPorts 通过 Redfish NetworkAdapters 读取网卡端口（只读）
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

	// 找网卡集合：Systems/{id}/NetworkAdapters 或 Chassis/{id}/NetworkAdapters
	var adapters []string
	for _, path := range []string{"/Systems/1/NetworkAdapters", "/Chassis/1/NetworkAdapters"} {
		body, ok := redfishGET(client, base+path, cred.BmcUser, password)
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
			adapters = append(adapters, absURL(base, m.ODataID))
		}
		break
	}
	if len(adapters) == 0 {
		return nil
	}

	ports := []model.DevicePort{}
	for _, adapterURL := range adapters {
		adapterBody, ok := redfishGET(client, adapterURL, cred.BmcUser, password)
		if !ok {
			continue
		}
		var adapter struct {
			Name       string `json:"Name"`
			Model      string `json:"Model"`
			PartNumber string `json:"PartNumber"`
			Ports      struct {
				ODataID string `json:"@odata.id"`
			} `json:"Ports"`
		}
		if err := json.Unmarshal(adapterBody, &adapter); err != nil {
			continue
		}
		adapterName := strings.TrimSpace(adapter.Model)
		if adapterName == "" {
			adapterName = strings.TrimSpace(adapter.Name)
		}
		portsURL := absURL(base, adapter.Ports.ODataID)
		if portsURL == "" {
			continue
		}
		body, ok := redfishGET(client, portsURL, cred.BmcUser, password)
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
		for idx, m := range coll.Members {
			pBody, ok := redfishGET(client, absURL(base, m.ODataID), cred.BmcUser, password)
			if !ok {
				continue
			}
			var raw struct {
				Name                     string   `json:"Name"`
				PhysicalPortNumber       string   `json:"PhysicalPortNumber"`
				CurrentSpeedGbps         float64  `json:"CurrentSpeedGbps"`
				MaxSpeedGbps             float64  `json:"MaxSpeedGbps"`
				MediaType                string   `json:"MediaType"`
				AssociatedNetworkAddresses []string `json:"AssociatedNetworkAddresses"`
				Status                   struct {
					State  string `json:"State"`
					Health string `json:"Health"`
				} `json:"Status"`
				LinkStatus string `json:"LinkStatus"`
			}
			if err := json.Unmarshal(pBody, &raw); err != nil {
				continue
			}
			name := strings.TrimSpace(raw.Name)
			if name == "" {
				name = "Port" + strconv.Itoa(idx+1)
			}
			speedMbps := int(raw.CurrentSpeedGbps * 1000)
			if speedMbps == 0 {
				speedMbps = int(raw.MaxSpeedGbps * 1000)
			}
			kind := model.PortKindUnknown
			media := model.PortMediaCopper
			switch {
			case strings.EqualFold(raw.MediaType, "Fiber"):
				media = model.PortMediaFiber
			case strings.EqualFold(raw.MediaType, "Copper"):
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
			}
			linkStatus := "unknown"
			switch strings.ToLower(raw.LinkStatus) {
			case "up", "linkup":
				linkStatus = "up"
			case "down", "linkdown":
				linkStatus = "down"
			}
			mac := ""
			if len(raw.AssociatedNetworkAddresses) > 0 {
				mac = raw.AssociatedNetworkAddresses[0]
			}
			ports = append(ports, model.DevicePort{
				Name:       name,
				Kind:       kind,
				SpeedMbps:  speedMbps,
				Media:      media,
				Source:     "redfish",
				Mac:        mac,
				Adapter:    adapterName,
				LinkStatus: linkStatus,
				Seq:        idx + 1,
			})
		}
	}
	return ports
}
