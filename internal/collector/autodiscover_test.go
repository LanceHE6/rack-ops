package collector

import (
	"testing"

	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

func TestNormalizeMACAndPortResolution(t *testing.T) {
	cases := map[string]string{
		"0c27-79fd-c679":    "0c:27:79:fd:c6:79",
		"001e.0822.9e3d":    "00:1e:08:22:9e:3d",
		"00:1E:08:22:9E:3C": "00:1e:08:22:9e:3c",
		"00b342058aae":      "00:b3:42:05:8a:ae",
		"eth-0-19":          "",
		"12345":             "",
	}
	for in, want := range cases {
		if got := NormalizeMAC(in); got != want {
			t.Fatalf("NormalizeMAC(%q) = %q, want %q", in, got, want)
		}
	}

	dbPorts := []repository.PortGeomRow{
		{ID: 1, Name: "MGMT", Slot: "MGMT"},
		{ID: 2, Name: "eth-0-1"},
		{ID: 3, Name: "eth-0-18"},
		{ID: 4, Name: "eth-0-25"},
	}
	if p := ResolveSwitchDBPort(dbPorts, "Ten-GigabitEthernet1/0/1"); p == nil || p.ID != 2 {
		t.Fatalf("expected eth-0-1, got %+v", p)
	}
	if p := ResolveSwitchDBPort(dbPorts, "WGE1/0/25"); p == nil || p.ID != 4 {
		t.Fatalf("expected eth-0-25, got %+v", p)
	}
	if p := ResolveSwitchDBPort(dbPorts, "GigabitEthernet1/0/18"); p == nil || p.ID != 3 {
		t.Fatalf("expected eth-0-18, got %+v", p)
	}
	if p := ResolveSwitchDBPort(dbPorts, "MGE0/0/0"); p != nil {
		t.Fatalf("expected MGE0/0/0 skipped, got %+v", p)
	}
	if p := ResolveSwitchDBPort(dbPorts, "XGE1/0/1.10"); p != nil {
		t.Fatalf("expected subinterface skipped, got %+v", p)
	}
}

func TestH3CAndCentecParsers(t *testing.T) {
	h3cLocal := `
Chassis ID          : 0c27-79fd-c1f9
System name         : H3C
`
	cid, sys := parseH3CLLDPLocal(h3cLocal)
	if cid != "0c:27:79:fd:c1:f9" || sys != "H3C" {
		t.Fatalf("unexpected h3c local: %q %q", cid, sys)
	}

	h3cVerbose := `
LLDP neighbor-information of port 1[Ten-GigabitEthernet1/0/1]:
LLDP agent nearest-bridge:
 LLDP neighbor index : 1
 Chassis type        : MAC address
 Chassis ID          : 0c27-79fd-c679
 Port ID type        : Interface name
 Port ID             : Ten-GigabitEthernet1/0/1
 Port description    : Ten-GigabitEthernet1/0/1 Interface
 System name         : H3C
 Management address  : 172.20.1.22
`
	nbs := parseH3CLLDPVerbose(h3cVerbose)
	if len(nbs) != 1 || nbs[0].LocalPort != "Ten-GigabitEthernet1/0/1" || nbs[0].MgmtIP != "172.20.1.22" {
		t.Fatalf("unexpected h3c verbose parse: %+v", nbs)
	}

	centecIf := `Interface eth-0-1
  Interface current state: UP
  Hardware is Ethernet, address is 001e.0822.9e3d (bia 001e.0822.9e3d)`
	if m := parseCentecInterfaceMAC(centecIf); m != "00:1e:08:22:9e:3d" {
		t.Fatalf("unexpected centec eth-0-1 mac: %q", m)
	}

	centecLLDP := `
Local Port eth-0-1 has 1 neighbor(s)
Remote LLDP Information of port eth-0-1
============================================================
Neighbor Index : 1
Chassis ID type: Mac address
Chassis ID     : 0c:27:79:fd:c1:f9
Port ID type   : Interface Name
Port ID        : XGE1/0/3
System Name    : H3C
`
	cn := parseCentecLLDPNeighbors(centecLLDP)
	if len(cn) != 1 || cn[0].LocalPort != "eth-0-1" || cn[0].PortID != "XGE1/0/3" {
		t.Fatalf("unexpected centec lldp parse: %+v", cn)
	}

	centecMac := `
Vlan    Mac Address       Type        Ports
----    -----------       --------    -----
1       001e.0855.7d17    dynamic     eth-0-1(MO)
1       3473.79f9.5f44    dynamic     eth-0-5
`
	cm := parseCentecMacTable(centecMac)
	if len(cm) != 2 || cm[0].Port != "eth-0-1" || cm[1].Mac != "34:73:79:f9:5f:44" {
		t.Fatalf("unexpected centec mac parse: %+v", cm)
	}

	briefOut := `
Local Port  : management interface
Remote Port : eth-0-20
Hold Time   : 120
Expire Time : 94
System Name : switch-25G
------------------------------------------------------------
Local Port  : eth-0-9
Remote Port : eth-0-19
Hold Time   : 120
Expire Time : 120
System Name : switch-25G
`
	detOut := `
Remote LLDP Information
============================================================
Chassis ID type: Mac address
Chassis ID     : 00:1e:08:22:9e:3c
Port ID type   : Interface Name
Port ID        : eth-0-19
System Name        : switch-25G
Management Address  : 172.20.1.5
`
	merged := parseCentecLLDPBriefWithDetail(briefOut, detOut)
	if len(merged) != 1 || merged[0].LocalPort != "eth-0-9" || merged[0].MgmtIP != "172.20.1.5" {
		t.Fatalf("unexpected centec v7.1 brief+detail merge: %+v", merged)
	}
}

func TestMatchDiscoveredLinksAndConflicts(t *testing.T) {
	sw1 := &model.Device{ID: 1, Type: model.DeviceTypeSwitch, SubBrand: "h3c", Name: "SW-H3C", MgmtIP: "172.20.1.29"}
	sw2 := &model.Device{ID: 2, Type: model.DeviceTypeSwitch, SubBrand: "centec", Name: "SW-Centec", MgmtIP: "172.20.1.5"}
	srv := &model.Device{ID: 3, Type: model.DeviceTypeServer, Name: "SRV-1"}
	srv2 := &model.Device{ID: 4, Type: model.DeviceTypeServer, Name: "SRV-2"}
	devices := []*model.Device{sw1, sw2, srv, srv2}

	ports := []repository.PortGeomRow{
		{ID: 101, DeviceID: 1, DeviceName: "SW-H3C", DeviceType: "switch", RackCode: "A01", Name: "eth-0-1", Kind: "sfp_plus", SpeedMbps: 10000, Media: "fiber"},
		{ID: 102, DeviceID: 1, DeviceName: "SW-H3C", DeviceType: "switch", RackCode: "A01", Name: "eth-0-2", Kind: "sfp_plus", SpeedMbps: 10000, Media: "fiber"},
		{ID: 103, DeviceID: 1, DeviceName: "SW-H3C", DeviceType: "switch", RackCode: "A01", Name: "eth-0-3", Kind: "sfp_plus", SpeedMbps: 10000, Media: "fiber"},
		{ID: 201, DeviceID: 2, DeviceName: "SW-Centec", DeviceType: "switch", RackCode: "A01", Name: "eth-0-19", Kind: "sfp_plus", SpeedMbps: 10000, Media: "fiber"},
		{ID: 202, DeviceID: 2, DeviceName: "SW-Centec", DeviceType: "switch", RackCode: "A01", Name: "eth-0-20", Kind: "rj45", SpeedMbps: 1000, Media: "copper"},
		{ID: 301, DeviceID: 3, DeviceName: "SRV-1", DeviceType: "server", RackCode: "A02", Name: "enp1s0f0", Kind: "sfp_plus", SpeedMbps: 10000, Media: "fiber", Mac: "34:73:79:f9:5f:44"},
		{ID: 401, DeviceID: 4, DeviceName: "SRV-2", DeviceType: "server", RackCode: "A02", Name: "eno1", Kind: "rj45", SpeedMbps: 1000, Media: "copper", Mac: "aa:bb:cc:dd:ee:02"},
		{ID: 402, DeviceID: 4, DeviceName: "SRV-2", DeviceType: "server", RackCode: "A02", Name: "eno2", Kind: "rj45", SpeedMbps: 1000, Media: "copper", Mac: "aa:bb:cc:dd:ee:03"},
	}

	b402 := int64(402)
	existingLinks := []repository.LinkRow{
		// SW2 eth-0-20 目前错误接在 SRV-2 eno2，后面将由 MAC 发现冲突应接 eno1
		{ID: 99, APortID: 202, ADeviceName: "SW-Centec", APortName: "eth-0-20", BPortID: &b402, BDeviceName: "SRV-2", BPortName: "eno2", CableKind: "cat6a", Status: "up"},
	}

	raw := map[int64]SwitchRawTelemetry{
		1: {
			DeviceID:       1,
			LocalChassisID: "0c:27:79:fd:c1:f9",
			Protocol:       "telnet",
			LLDPNeighbors: []LLDPNeighborEntry{
				{LocalPort: "XGE1/0/1", ChassisID: "001e-0822-9e3c", PortID: "eth-0-19"},
				{LocalPort: "XGE1/0/2", ChassisID: "3473-79f9-5f46", PortID: "3473-79f9-5f44"},
			},
			MacEntries: []MacTableEntry{
				{Mac: "34:73:79:f9:5f:44", Port: "XGE1/0/2"},
				// 即使 uplink XGE1/0/1 也学到 SRV-2 的 MAC，因为被标记为 LLDP 交换机级联口，不应误连
				{Mac: "aa:bb:cc:dd:ee:02", Port: "XGE1/0/1"},
				// XGE1/0/3 学到两台不同服务器的 MAC（级联特征），也应自动过滤
				{Mac: "34:73:79:f9:5f:44", Port: "XGE1/0/3"},
				{Mac: "aa:bb:cc:dd:ee:02", Port: "XGE1/0/3"},
			},
		},
		2: {
			DeviceID:     2,
			LocalEth1Mac: "00:1e:08:22:9e:3d", // 对应 chassis 00:1e:08:22:9e:3c
			Protocol:     "telnet",
			LLDPNeighbors: []LLDPNeighborEntry{
				{LocalPort: "eth-0-19", ChassisID: "0c:27:79:fd:c1:f9", PortID: "XGE1/0/1"},
			},
			MacEntries: []MacTableEntry{
				{Mac: "aa:bb:cc:dd:ee:02", Port: "eth-0-20"},
			},
		},
	}

	resp := MatchDiscoveredLinks(devices, ports, existingLinks, []*model.Device{sw1, sw2}, raw)
	if resp.Stats.NewCount != 2 || resp.Stats.ConflictCount != 1 {
		t.Fatalf("unexpected stats: %+v, candidates=%+v", resp.Stats, resp.Candidates)
	}

	byPair := map[string]DiscoveredCandidate{}
	for _, c := range resp.Candidates {
		byPair[c.Key] = c
	}
	if c, ok := byPair["101-201"]; !ok || c.Source != "lldp_bidirectional" || c.Status != "new" {
		t.Fatalf("expected bidirectional switch link 101-201, got %+v", byPair["101-201"])
	}
	if c, ok := byPair["102-301"]; !ok || c.Source != "lldp+mac" || c.Status != "new" || c.CableKind != "om3" {
		t.Fatalf("expected lldp+mac server link 102-301, got %+v", byPair["102-301"])
	}
	if c, ok := byPair["202-401"]; !ok || c.Source != "mac" || c.Status != "conflict" || c.CableKind != "cat6a" || len(c.ExistingLinks) != 1 {
		t.Fatalf("expected conflict mac link 202-401, got %+v", byPair["202-401"])
	}
}

func TestMatchDiscoveredLinksBMCPortAndUnmatchedStats(t *testing.T) {
	sw := &model.Device{ID: 1, Name: "SW-1", Type: model.DeviceTypeSwitch, MgmtIP: "172.20.1.1", SubBrand: "centec"}
	srv := &model.Device{ID: 2, Name: "SRV-1", Type: model.DeviceTypeServer, BmcIP: "172.20.3.10"}

	ports := []repository.PortGeomRow{
		{ID: 10, DeviceID: 1, DeviceName: "SW-1", DeviceType: "switch", Name: "eth-0-1", Kind: "rj45"},
		{ID: 11, DeviceID: 1, DeviceName: "SW-1", DeviceType: "switch", Name: "eth-0-2", Kind: "rj45"},
		{ID: 20, DeviceID: 2, DeviceName: "SRV-1", DeviceType: "server", Name: "BMC", Slot: "BMC", Kind: "rj45", Mac: "aa:bb:cc:11:22:33"},
	}

	raw := map[int64]SwitchRawTelemetry{
		1: {
			DeviceID: 1,
			MacEntries: []MacTableEntry{
				{Mac: "aa:bb:cc:11:22:33", Port: "eth-0-1"},
				{Mac: "de:ad:be:ef:00:01", Port: "eth-0-2"},
			},
		},
	}

	resp := MatchDiscoveredLinks([]*model.Device{sw, srv}, ports, nil, []*model.Device{sw}, raw)
	if len(resp.Candidates) != 1 {
		t.Fatalf("expected 1 candidate (SW eth-0-1 <-> SRV BMC), got %d: %+v", len(resp.Candidates), resp.Candidates)
	}
	c := resp.Candidates[0]
	if c.APortID != 10 || c.BPortID != 20 || c.BPortName != "BMC" {
		t.Fatalf("unexpected candidate endpoints: %+v", c)
	}
	if resp.Stats.UnmatchedSwitchPorts != 1 || resp.Stats.UnmatchedMACs != 1 {
		t.Fatalf("expected UnmatchedSwitchPorts=1 UnmatchedMACs=1, got %+v", resp.Stats)
	}
}

func TestMatchDiscoveredLinksSwitchMGMTPort(t *testing.T) {
	mgmtSw := &model.Device{ID: 1, Name: "盛科SW 172.20.1.3", Type: model.DeviceTypeSwitch, MgmtIP: "172.20.1.3", SubBrand: "centec"}
	dptechSw := &model.Device{ID: 2, Name: "迪普交换机1", Type: model.DeviceTypeSwitch, MgmtIP: "172.20.1.41", SubBrand: "dptech"}

	ports := []repository.PortGeomRow{
		{ID: 10, DeviceID: 1, DeviceName: "盛科SW 172.20.1.3", DeviceType: "switch", Name: "eth-0-16", Kind: "rj45"},
		{ID: 20, DeviceID: 2, DeviceName: "迪普交换机1", DeviceType: "switch", Name: "MGMT", Slot: "MGMT", Kind: "rj45", Mac: "00:24:ac:f0:9e:07"},
	}

	raw := map[int64]SwitchRawTelemetry{
		1: {
			DeviceID: 1,
			MacEntries: []MacTableEntry{
				{Mac: "00:24:ac:f0:9e:07", Port: "eth-0-16"},
			},
		},
	}

	resp := MatchDiscoveredLinks([]*model.Device{mgmtSw, dptechSw}, ports, nil, []*model.Device{mgmtSw}, raw)
	if len(resp.Candidates) != 1 {
		t.Fatalf("expected 1 candidate (1.3 eth-0-16 <-> 迪普交换机1 MGMT), got %d: %+v", len(resp.Candidates), resp.Candidates)
	}
	c := resp.Candidates[0]
	if c.APortID != 10 || c.BPortID != 20 || c.BPortName != "MGMT" {
		t.Fatalf("unexpected candidate endpoints: %+v", c)
	}
}
