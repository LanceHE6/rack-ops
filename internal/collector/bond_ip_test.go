package collector

import (
	"reflect"
	"testing"

	"github.com/LanceHE6/rackops/internal/model"
)

func hasPortIP(ips []model.PortIPAddress, ip string, prefix int, source, via string) bool {
	for _, item := range ips {
		if item.IP == ip && item.Prefix == prefix && item.Source == source && item.Via == via {
			return true
		}
	}
	return false
}

func TestParseLinuxNetworkSnapshotFullGraphAndCycleSafety(t *testing.T) {
	raw := `___NICS___
eth0|aa:bb:cc:00:00:01|up|1000|igb|
ens1f0|aa:bb:cc:00:00:02|up|10000|ixgbe|bond0
ens1f1|aa:bb:cc:00:00:03|up|10000|ixgbe|bond0
ens2f0|aa:bb:cc:00:00:04|up|25000|mlx5_core|
ens3f0|aa:bb:cc:00:00:05|up|1000|e1000e|
ens4f0|aa:bb:cc:00:00:06|up|10000|ixgbe|bond1
ens4f1|aa:bb:cc:00:00:07|down|10000|ixgbe|bond1
docker0|02:42:ac:11:00:01|up|1000||
___BONDS___
===BOND:bond0||-1|up===
Ethernet Channel Bonding Driver: v5.15.0
Bonding Mode: IEEE 802.3ad Dynamic link aggregation
MII Status: up

Slave Interface: ens1f0
MII Status: up
Speed: 10000 Mbps

Slave Interface: ens1f1
MII Status: up
Speed: 10000 Mbps
===BOND:bond1||-1|up===
Bonding Mode: fault-tolerance (active-backup)
Currently Active Slave: ens4f0
MII Status: up

Slave Interface: ens4f0
MII Status: up
Speed: 10000 Mbps

Slave Interface: ens4f1
MII Status: down
Speed: Unknown
___ADDRS___
1: lo    inet 127.0.0.1/8 scope host lo\       valid_lft forever preferred_lft forever
2: eth0    inet 192.168.10.10/24 brd 192.168.10.255 scope global eth0\       valid_lft forever preferred_lft forever
3: eth0.100@eth0    inet 192.168.100.10/24 scope global eth0.100\       valid_lft forever preferred_lft forever
4: bond0    inet 10.10.0.10/24 scope global bond0\       valid_lft forever preferred_lft forever
5: bond0.200@bond0    inet 10.10.200.10/24 scope global bond0.200\       valid_lft forever preferred_lft forever
6: br0    inet 10.20.0.10/24 scope global br0\       valid_lft forever preferred_lft forever
7: br-ex    inet 172.16.1.10/24 scope global br-ex\       valid_lft forever preferred_lft forever
8: brA    inet 10.99.0.10/24 scope global brA\       valid_lft forever preferred_lft forever
9: docker0    inet 172.17.0.1/16 scope global docker0\       valid_lft forever preferred_lft forever
10: veth1234    inet 169.254.1.1/32 scope global veth1234\       valid_lft forever preferred_lft forever
11: virbr0    inet 192.168.122.1/24 scope global virbr0\       valid_lft forever preferred_lft forever
12: cni0    inet 10.244.0.1/24 scope global cni0\       valid_lft forever preferred_lft forever
13: flannel.1    inet 10.244.0.0/32 scope global flannel.1\       valid_lft forever preferred_lft forever
14: calico0    inet 10.245.0.1/32 scope global calico0\       valid_lft forever preferred_lft forever
15: tunl0    inet 10.246.0.1/32 scope global tunl0\       valid_lft forever preferred_lft forever
16: kube-ipvs0    inet 10.96.0.1/32 scope global kube-ipvs0\       valid_lft forever preferred_lft forever
___VLANS___
VLAN Dev name    | VLAN ID
Name-Type: VLAN_NAME_TYPE_RAW_PLUS_VID_NO_PAD
bond0.200      | 200  | bond0
bond0.300      | 300  | bond0
___VLAN_LINKS___
3: eth0.100@eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc noqueue state UP link/ether aa:bb:cc:00:00:01 vlan protocol 802.1Q id 100
___BRIDGES___
br0|bond0.300
br0|veth1234
brA|brB
brB|brA
brB|ens3f0
___OVS___
br-ex|ens2f0
br-ex|virbr0
`

	ports, bonds := parseLinuxNetworkSnapshot(raw)
	if len(ports) != 7 {
		t.Fatalf("expected 7 physical NICs (docker0 skipped), got %d: %+v", len(ports), ports)
	}
	if len(bonds) != 2 {
		t.Fatalf("expected 2 bonds, got %d: %+v", len(bonds), bonds)
	}

	portByName := map[string]model.DevicePort{}
	for _, p := range ports {
		portByName[p.Name] = p
	}
	bondByName := map[string]model.DeviceBondGroup{}
	for _, b := range bonds {
		bondByName[b.Name] = b
	}

	// Bond0: 802.3ad, both slaves up -> up, speed 20000
	b0 := bondByName["bond0"]
	if b0.Kind != "bond" || b0.Mode != "802.3ad" || b0.LinkStatus != "up" || b0.SpeedMbps != 20000 || b0.Source != "ssh" {
		t.Fatalf("unexpected bond0: %+v", b0)
	}
	if !reflect.DeepEqual(b0.Members, []string{"ens1f0", "ens1f1"}) {
		t.Fatalf("unexpected bond0 members: %v", b0.Members)
	}
	if !hasPortIP(b0.IPAddresses, "10.10.0.10", 24, "bond", "bond0") ||
		!hasPortIP(b0.IPAddresses, "10.10.200.10", 24, "vlan", "bond0.200") ||
		!hasPortIP(b0.IPAddresses, "10.20.0.10", 24, "bridge", "br0") {
		t.Fatalf("unexpected bond0 IPAddresses: %+v", b0.IPAddresses)
	}

	// Bond1: active-backup, 1 up + 1 down -> degraded, ActiveSlave ens4f0, speed 10000
	b1 := bondByName["bond1"]
	if b1.Mode != "active-backup" || b1.LinkStatus != "degraded" || b1.ActiveSlave != "ens4f0" || b1.SpeedMbps != 10000 {
		t.Fatalf("unexpected bond1: %+v", b1)
	}

	// eth0: direct + VLAN on NIC
	eth0 := portByName["eth0"]
	if !hasPortIP(eth0.IPAddresses, "192.168.10.10", 24, "direct", "") ||
		!hasPortIP(eth0.IPAddresses, "192.168.100.10", 24, "vlan", "eth0.100") {
		t.Fatalf("unexpected eth0 IPAddresses: %+v", eth0.IPAddresses)
	}

	// ens1f0 / ens1f1: bond + VLAN on bond + Linux bridge -> VLAN -> bond
	for _, name := range []string{"ens1f0", "ens1f1"} {
		p := portByName[name]
		if !hasPortIP(p.IPAddresses, "10.10.0.10", 24, "bond", "bond0") ||
			!hasPortIP(p.IPAddresses, "10.10.200.10", 24, "vlan", "bond0.200") ||
			!hasPortIP(p.IPAddresses, "10.20.0.10", 24, "bridge", "br0") {
			t.Fatalf("unexpected %s IPAddresses: %+v", name, p.IPAddresses)
		}
	}

	// ens2f0: OVS bridge br-ex
	if !hasPortIP(portByName["ens2f0"].IPAddresses, "172.16.1.10", 24, "bridge", "br-ex") {
		t.Fatalf("expected OVS IP on ens2f0, got %+v", portByName["ens2f0"].IPAddresses)
	}

	// ens3f0: cyclic bridge brA <-> brB -> ens3f0
	if !hasPortIP(portByName["ens3f0"].IPAddresses, "10.99.0.10", 24, "bridge", "brA") {
		t.Fatalf("expected cyclic bridge IP on ens3f0, got %+v", portByName["ens3f0"].IPAddresses)
	}

	// 确认所有虚拟/容器网段都未混入任何物理口
	virtualIPs := map[string]bool{
		"127.0.0.1": true, "172.17.0.1": true, "169.254.1.1": true,
		"192.168.122.1": true, "10.244.0.1": true, "10.244.0.0": true,
		"10.245.0.1": true, "10.246.0.1": true, "10.96.0.1": true,
	}
	for _, p := range ports {
		for _, ip := range p.IPAddresses {
			if virtualIPs[ip.IP] {
				t.Fatalf("virtual IP %s unexpectedly attached to %s", ip.IP, p.Name)
			}
		}
	}
}

func TestParseCentecBondsMLAGAndIPBrief(t *testing.T) {
	chanOut := `
Flags: s - static, d - dynamic(LACP)
Group  Port-name  Protocol  Member-ports
-----+----------+---------+----------------------------------------
1      agg1       LACP      eth-0-1(S) eth-0-2(S)
2      agg2       Static    eth-0-3(S) eth-0-4(U)
`
	mlagOut := `
MLAG ID    Local Interface    State    Peer State
-------    ---------------    -----    ----------
10         agg1               active   active
`
	ipOut := `
Interface          IP-Address      Status      Protocol
mgmt-if            172.20.1.5/24   up          up
vlan1              10.0.1.1/24     up          up
vlan100            10.0.100.1/24   up          down
eth-0-48           192.168.10.1/30 up          up
agg1               10.1.1.1/30     up          up
`
	bonds := parseCentecBondsAndMLAG(chanOut, mlagOut, "telnet")
	if len(bonds) != 2 {
		t.Fatalf("expected 2 centec bonds, got %d: %+v", len(bonds), bonds)
	}
	if bonds[0].Name != "agg1" || bonds[0].Kind != "mlag" || bonds[0].MlagID != "10" ||
		bonds[0].Mode != "lacp" || bonds[0].LinkStatus != "up" ||
		!reflect.DeepEqual(bonds[0].Members, []string{"eth-0-1", "eth-0-2"}) {
		t.Fatalf("unexpected centec agg1: %+v", bonds[0])
	}
	if bonds[1].Name != "agg2" || bonds[1].Kind != "lag" || bonds[1].Mode != "static" || bonds[1].LinkStatus != "degraded" {
		t.Fatalf("unexpected centec agg2: %+v", bonds[1])
	}

	ifaceIPs, sviIPs := parseCentecIPBrief(ipOut)
	if !hasPortIP(ifaceIPs["MGMT"], "172.20.1.5", 24, "mgmt", "") {
		t.Fatalf("expected MGMT IP, got %+v", ifaceIPs["MGMT"])
	}
	if !hasPortIP(ifaceIPs["eth-0-48"], "192.168.10.1", 30, "direct", "") {
		t.Fatalf("expected eth-0-48 IP, got %+v", ifaceIPs["eth-0-48"])
	}
	if len(sviIPs) != 2 || sviIPs[0].Interface != "vlan1" || sviIPs[0].VLAN != "1" || sviIPs[0].Status != "up" ||
		sviIPs[1].Interface != "vlan100" || sviIPs[1].VLAN != "100" || sviIPs[1].Status != "down" {
		t.Fatalf("unexpected centec sviIPs: %+v", sviIPs)
	}
	if _, leaked := ifaceIPs["vlan1"]; leaked {
		t.Fatalf("SVI vlan1 should not appear in ifaceIPs")
	}

	ports := []model.DevicePort{
		{Name: "eth-0-1", SpeedMbps: 10000, LinkStatus: "up"},
		{Name: "eth-0-2", SpeedMbps: 10000, LinkStatus: "up"},
		{Name: "eth-0-48", SpeedMbps: 10000, LinkStatus: "up"},
	}
	ports, bonds = applySwitchBondsAndIPs(ports, bonds, ifaceIPs)
	if bonds[0].SpeedMbps != 20000 {
		t.Fatalf("expected agg1 speed=20000, got %d", bonds[0].SpeedMbps)
	}
	if !hasPortIP(bonds[0].IPAddresses, "10.1.1.1", 30, "bond", "agg1") {
		t.Fatalf("expected agg1 IP, got %+v", bonds[0].IPAddresses)
	}
	if !hasPortIP(ports[0].IPAddresses, "10.1.1.1", 30, "bond", "agg1") ||
		!hasPortIP(ports[1].IPAddresses, "10.1.1.1", 30, "bond", "agg1") {
		t.Fatalf("expected agg1 IP propagated to members, got p0=%+v p1=%+v", ports[0].IPAddresses, ports[1].IPAddresses)
	}
}

func TestParseH3CBondsMLAGIPBriefAndAlignRemap(t *testing.T) {
	aggOut := `
Aggregate Interface: Bridge-Aggregation1
Aggregation Mode: Dynamic
Local:
  Port                Status   Priority Oper-Key  Flag
  WGE1/0/1            S        32768    1         {ACDEF}
  Twenty-FiveGigE1/0/2 S       32768    1         {ACDEF}
Remote:
  Actor               Partner Priority Oper-Key  SystemID
  WGE1/0/1            1       32768    1         0x8000, 001e-0822-9e3c

Aggregate Interface: Route-Aggregation2
Aggregation Mode: Static
Local:
  Port                Status   Priority Oper-Key
  XGE1/0/25           S        32768    2
  XGE1/0/26           U        32768    2
`
	mlagOut := `
M-LAG system status: Ready
Interface              M-LAG ID   Local Status   Peer Status
Bridge-Aggregation1    1          Up             Up
`
	ipOut := `
Interface                Physical Protocol IP Address/Mask    Description
M-GE0/0/0                up       up       172.20.1.29/24     --
Vlan-interface100        up       up       10.10.100.1/24     --
RAGG2                    up       up       10.20.0.1/30       --
Twenty-FiveGigE1/0/1     up       up       10.30.0.1/30       --
InLoop0                  up       up(s)    127.0.0.1/8        --
`

	bonds := parseH3CBondsAndMLAG(aggOut, mlagOut, "ssh")
	if len(bonds) != 2 {
		t.Fatalf("expected 2 H3C bonds, got %d: %+v", len(bonds), bonds)
	}
	if bonds[0].Name != "BAGG1" || bonds[0].Kind != "mlag" || bonds[0].MlagID != "1" ||
		bonds[0].Mode != "lacp" || bonds[0].LinkStatus != "up" ||
		!reflect.DeepEqual(bonds[0].Members, []string{"25GE1/0/1", "25GE1/0/2"}) {
		t.Fatalf("unexpected H3C BAGG1: %+v", bonds[0])
	}
	if bonds[1].Name != "RAGG2" || bonds[1].Kind != "lag" || bonds[1].Mode != "static" || bonds[1].LinkStatus != "degraded" ||
		!reflect.DeepEqual(bonds[1].Members, []string{"XGE1/0/25", "XGE1/0/26"}) {
		t.Fatalf("unexpected H3C RAGG2: %+v", bonds[1])
	}

	ifaceIPs, sviIPs := parseH3CIPBrief(ipOut)
	if !hasPortIP(ifaceIPs["MGMT"], "172.20.1.29", 24, "mgmt", "") {
		t.Fatalf("expected H3C MGMT IP, got %+v", ifaceIPs["MGMT"])
	}
	if !hasPortIP(ifaceIPs["25GE1/0/1"], "10.30.0.1", 30, "direct", "") {
		t.Fatalf("expected normalized 25GE1/0/1 IP, got %+v", ifaceIPs["25GE1/0/1"])
	}
	if len(sviIPs) != 1 || sviIPs[0].Interface != "Vlan-interface100" || sviIPs[0].VLAN != "100" {
		t.Fatalf("unexpected H3C sviIPs: %+v", sviIPs)
	}

	probed := []model.DevicePort{
		{Name: "25GE1/0/1", SpeedMbps: 25000, LinkStatus: "up"},
		{Name: "25GE1/0/2", SpeedMbps: 25000, LinkStatus: "up"},
		{Name: "XGE1/0/25", SpeedMbps: 10000, LinkStatus: "up"},
		{Name: "XGE1/0/26", SpeedMbps: 10000, LinkStatus: "down"},
		{Name: "MGMT", SpeedMbps: 1000, LinkStatus: "up", IPAddresses: ifaceIPs["MGMT"]},
	}
	probed, bonds = applySwitchBondsAndIPs(probed, bonds, ifaceIPs)

	existing := []model.DevicePort{
		{Name: "eth-0-1"},
		{Name: "eth-0-2"},
		{Name: "eth-0-25"},
		{Name: "eth-0-26"},
	}
	alignedPorts, alignedBonds := alignSwitchPortsAndBonds(probed, bonds, existing)
	portMap := map[string]model.DevicePort{}
	for _, p := range alignedPorts {
		portMap[p.Name] = p
	}
	if _, ok := portMap["eth-0-1"]; !ok {
		t.Fatalf("expected 25GE1/0/1 aligned to eth-0-1, got %+v", alignedPorts)
	}
	if !hasPortIP(portMap["eth-0-1"].IPAddresses, "10.30.0.1", 30, "direct", "") {
		t.Fatalf("expected aligned eth-0-1 to retain IP, got %+v", portMap["eth-0-1"].IPAddresses)
	}
	if !hasPortIP(portMap["eth-0-25"].IPAddresses, "10.20.0.1", 30, "bond", "RAGG2") {
		t.Fatalf("expected aligned eth-0-25 to retain RAGG2 IP, got %+v", portMap["eth-0-25"].IPAddresses)
	}
	if _, ok := portMap["MGMT"]; !ok {
		t.Fatalf("expected MGMT port preserved after alignment")
	}
	if !reflect.DeepEqual(alignedBonds[0].Members, []string{"eth-0-1", "eth-0-2"}) {
		t.Fatalf("expected BAGG1 members remapped to eth-0-1/eth-0-2, got %v", alignedBonds[0].Members)
	}
	if !reflect.DeepEqual(alignedBonds[1].Members, []string{"eth-0-25", "eth-0-26"}) {
		t.Fatalf("expected RAGG2 members remapped to eth-0-25/eth-0-26, got %v", alignedBonds[1].Members)
	}
}

func TestParseDPtechAndSilentDegradation(t *testing.T) {
	aggOut := `
Link-aggregation group: bond1
Mode: LACP (dynamic)
Status: up
Member ports:
  twenty-fivegige0_0   Selected
  twenty-fivegige0_1   Selected
`
	mlagOut := `
M-LAG ID   Interface   Status
1          bond1       up
`
	ipOut := `
Interface             IP-Address        Status    Protocol
meth0_0               172.20.1.41/24    up        up
vlan-interface10      10.10.10.1/24     up        up
bond1                 10.10.1.1/30      up        up
twenty-fivegige0_0    10.10.2.1/30      up        up
`

	bonds := parseDPtechBondsAndMLAG(aggOut, mlagOut, "ssh")
	if len(bonds) != 1 || bonds[0].Name != "bond1" || bonds[0].Kind != "mlag" || bonds[0].MlagID != "1" ||
		bonds[0].Mode != "lacp" || bonds[0].LinkStatus != "up" ||
		!reflect.DeepEqual(bonds[0].Members, []string{"twenty-fivegige0_0", "twenty-fivegige0_1"}) {
		t.Fatalf("unexpected DPtech bonds: %+v", bonds)
	}
	ifaceIPs, sviIPs := parseDPtechIPBrief(ipOut)
	if !hasPortIP(ifaceIPs["MGMT"], "172.20.1.41", 24, "mgmt", "") {
		t.Fatalf("expected DPtech MGMT IP, got %+v", ifaceIPs["MGMT"])
	}
	if len(sviIPs) != 1 || sviIPs[0].Interface != "vlan-interface10" || sviIPs[0].VLAN != "10" {
		t.Fatalf("unexpected DPtech sviIPs: %+v", sviIPs)
	}

	// CLI 错误输出 / 不支持命令 / 空输出静默降级
	errOutputs := []string{
		"",
		"% Invalid input detected at '^' marker.",
		"% Unrecognized command found at '^' position.",
		"Error: Command not supported on this platform",
	}
	for _, bad := range errOutputs {
		if got := parseDPtechBondsAndMLAG(bad, bad, "ssh"); len(got) != 0 {
			t.Fatalf("expected silent nil for DPtech bonds on %q, got %+v", bad, got)
		}
		if ips, svis := parseDPtechIPBrief(bad); len(ips) != 0 || len(svis) != 0 {
			t.Fatalf("expected silent nil for DPtech IP brief on %q, got ips=%+v svis=%+v", bad, ips, svis)
		}
		if got := parseCentecBondsAndMLAG(bad, bad, "telnet"); len(got) != 0 {
			t.Fatalf("expected silent nil for Centec bonds on %q, got %+v", bad, got)
		}
		if got := parseH3CBondsAndMLAG(bad, bad, "ssh"); len(got) != 0 {
			t.Fatalf("expected silent nil for H3C bonds on %q, got %+v", bad, got)
		}
	}
}

func TestMergeDualSPPortsAndBonds(t *testing.T) {
	portsA := []model.DevicePort{
		{Name: "eth_1_0_0", Mac: "00:b3:42:01:00:01"},
		{Name: "eth_1_0_1", Mac: "00:b3:42:01:00:02"},
	}
	portsB := []model.DevicePort{
		{Name: "eth_1_0_0", Mac: "00:b3:42:02:00:01", IPAddresses: []model.PortIPAddress{{IP: "10.0.2.1", Prefix: 24, Source: "bond", Via: "bond0"}}},
		{Name: "eth_1_0_1", Mac: "00:b3:42:02:00:02", IPAddresses: []model.PortIPAddress{{IP: "10.0.2.1", Prefix: 24, Source: "bond", Via: "bond0"}}},
	}
	bondsA := []model.DeviceBondGroup{
		{Name: "bond0", Kind: "bond", Members: []string{"eth_1_0_0", "eth_1_0_1"}},
	}
	bondsB := []model.DeviceBondGroup{
		{Name: "bond0", Kind: "bond", Members: []string{"eth_1_0_0", "eth_1_0_1"}, ActiveSlave: "eth_1_0_0", IPAddresses: []model.PortIPAddress{{IP: "10.0.2.1", Prefix: 24, Source: "bond", Via: "bond0"}}},
	}

	mergedPorts, mergedBonds := mergeDualSPPortsAndBonds(portsA, portsB, bondsA, bondsB)
	if len(mergedPorts) != 4 || len(mergedBonds) != 2 {
		t.Fatalf("unexpected merged counts: ports=%d bonds=%d", len(mergedPorts), len(mergedBonds))
	}
	if mergedBonds[1].Name != "sp2_bond0" ||
		!reflect.DeepEqual(mergedBonds[1].Members, []string{"eth_2_0_0", "eth_2_0_1"}) ||
		mergedBonds[1].ActiveSlave != "eth_2_0_0" ||
		!hasPortIP(mergedBonds[1].IPAddresses, "10.0.2.1", 24, "bond", "sp2_bond0") {
		t.Fatalf("unexpected remapped SP-B bond: %+v", mergedBonds[1])
	}
	if !hasPortIP(mergedPorts[2].IPAddresses, "10.0.2.1", 24, "bond", "sp2_bond0") {
		t.Fatalf("expected SP-B port Via remapped to sp2_bond0, got %+v", mergedPorts[2].IPAddresses)
	}
}

func TestIsSkippedMgmtOrVirtualPort(t *testing.T) {
	shouldSkip := []string{
		"BAGG1",
		"RAGG2",
		"bond0",
		"Eth-Trunk1",
		"agg1",
		"Po1",
		"po12",
		"Bridge-Aggregation1",
		"Route-Aggregation2",
		"Port-Channel1",
		"MGE0/0/0",
		"meth0_0",
		"mgmt-if",
		"Vlan100",
	}
	for _, name := range shouldSkip {
		if !isSkippedMgmtOrVirtualPort(name, "") {
			t.Fatalf("expected %q to be skipped", name)
		}
	}

	shouldNotSkip := []string{
		"port1",
		"port0",
		"eth-0-1",
		"25GE1/0/1",
		"twenty-fivegige0_0",
		"XGE1/0/25",
		"GE1/0/1",
	}
	for _, name := range shouldNotSkip {
		if isSkippedMgmtOrVirtualPort(name, "") {
			t.Fatalf("expected %q NOT to be skipped", name)
		}
	}
}

func TestParseH3CBondsReferenceSuffixAndStaticWithoutLocalHeader(t *testing.T) {
	aggOut := `
Aggregate Interface: Bridge-Aggregation10
Aggregation Mode: Dynamic
Local:
  Port                Status   Priority Oper-Key  Flag
  WGE1/0/1(R)         S        32768    1         {ACDEF}
  XGE1/0/2(R)         S        32768    1         {ACDEF}
  GE1/0/3(M)          S        32768    1         {ACDEF}
Remote:
  Actor               Partner Priority Oper-Key  SystemID
  WGE1/0/1(R)         1       32768    1         0x8000, 001e-0822-9e3c
  WGE1/0/99           2       32768    1         0x8000, 001e-0822-9e3c

Aggregate Interface: Bridge-Aggregation20
Aggregation Mode: Static
Loadsharing Type: Shar
  Port                Status   Priority Oper-Key
  XGE1/0/10(R)        S        32768    2
  XGE1/0/11           S        32768    2
`
	bonds := parseH3CBondsAndMLAG(aggOut, "", "ssh")
	if len(bonds) != 2 {
		t.Fatalf("expected 2 H3C bonds (dynamic + static without Local: header), got %d: %+v", len(bonds), bonds)
	}
	if bonds[0].Name != "BAGG10" || bonds[0].Mode != "lacp" || bonds[0].LinkStatus != "up" ||
		!reflect.DeepEqual(bonds[0].Members, []string{"25GE1/0/1", "XGE1/0/2", "GE1/0/3"}) {
		t.Fatalf("unexpected H3C BAGG10 with (R)/(M) suffixes: %+v", bonds[0])
	}
	if bonds[1].Name != "BAGG20" || bonds[1].Mode != "static" || bonds[1].LinkStatus != "up" ||
		!reflect.DeepEqual(bonds[1].Members, []string{"XGE1/0/10", "XGE1/0/11"}) {
		t.Fatalf("unexpected H3C static BAGG20 without Local: header: %+v", bonds[1])
	}
}

func TestSwitchIPBriefIgnoresDescriptionIPs(t *testing.T) {
	centecOut := `
Interface          IP-Address      Status      Protocol  Description
eth-0-1            unassigned      up          up        to 10.10.1.5
eth-0-2            --              up          up        peer-10.10.1.6
eth-0-3            192.168.1.1/24  up          up        peer-10.99.99.99
`
	cIPs, cSVIs := parseCentecIPBrief(centecOut)
	if len(cSVIs) != 0 {
		t.Fatalf("expected 0 centec SVIs, got %+v", cSVIs)
	}
	if _, leaked := cIPs["eth-0-1"]; leaked {
		t.Fatalf("centec eth-0-1 description IP leaked: %+v", cIPs["eth-0-1"])
	}
	if _, leaked := cIPs["eth-0-2"]; leaked {
		t.Fatalf("centec eth-0-2 description IP leaked: %+v", cIPs["eth-0-2"])
	}
	if len(cIPs["eth-0-3"]) != 1 || cIPs["eth-0-3"][0].IP != "192.168.1.1" {
		t.Fatalf("unexpected centec eth-0-3 IPs: %+v", cIPs["eth-0-3"])
	}

	h3cOut := `
Interface                Physical Protocol IP Address/Mask    Description
Twenty-FiveGigE1/0/1     up       up       --                 to 10.10.1.5
XGE1/0/2                 up       up       unassigned         uplink 10.10.1.6
XGE1/0/3                 up       up       10.30.0.1/30       to-downlink 10.88.88.88
`
	hIPs, hSVIs := parseH3CIPBrief(h3cOut)
	if len(hSVIs) != 0 {
		t.Fatalf("expected 0 H3C SVIs, got %+v", hSVIs)
	}
	if _, leaked := hIPs["25GE1/0/1"]; leaked {
		t.Fatalf("H3C 25GE1/0/1 description IP leaked: %+v", hIPs["25GE1/0/1"])
	}
	if _, leaked := hIPs["XGE1/0/2"]; leaked {
		t.Fatalf("H3C XGE1/0/2 description IP leaked: %+v", hIPs["XGE1/0/2"])
	}
	if len(hIPs["XGE1/0/3"]) != 1 || hIPs["XGE1/0/3"][0].IP != "10.30.0.1" {
		t.Fatalf("unexpected H3C XGE1/0/3 IPs: %+v", hIPs["XGE1/0/3"])
	}

	dptechOut := `
Interface             IP-Address        Status    Protocol  Description
twenty-fivegige0_0    unassigned        up        up        to 10.10.1.5
twenty-fivegige0_1    --                up        up        peer 10.10.1.6
twenty-fivegige0_2    10.40.0.1/30      up        up        peer 10.77.77.77
`
	dIPs, dSVIs := parseDPtechIPBrief(dptechOut)
	if len(dSVIs) != 0 {
		t.Fatalf("expected 0 DPtech SVIs, got %+v", dSVIs)
	}
	if _, leaked := dIPs["twenty-fivegige0_0"]; leaked {
		t.Fatalf("DPtech twenty-fivegige0_0 description IP leaked: %+v", dIPs["twenty-fivegige0_0"])
	}
	if _, leaked := dIPs["twenty-fivegige0_1"]; leaked {
		t.Fatalf("DPtech twenty-fivegige0_1 description IP leaked: %+v", dIPs["twenty-fivegige0_1"])
	}
	if len(dIPs["twenty-fivegige0_2"]) != 1 || dIPs["twenty-fivegige0_2"][0].IP != "10.40.0.1" {
		t.Fatalf("unexpected DPtech twenty-fivegige0_2 IPs: %+v", dIPs["twenty-fivegige0_2"])
	}
}

func TestComputeSwitchScanFlags(t *testing.T) {
	validEmptyAgg := "Group  Port-name  Protocol  Member-ports\n-----+----------+---------+-------------\n"
	validEmptyIP := "Interface          IP-Address      Status      Protocol\n"

	for _, brand := range []string{"centec", "h3c", "dptech"} {
		bScan, sScan := computeSwitchScanFlags(brand, validEmptyAgg, validEmptyIP)
		if !bScan || !sScan {
			t.Fatalf("brand=%s valid empty output: expected true/true, got bond=%v svi=%v", brand, bScan, sScan)
		}
		bScan, sScan = computeSwitchScanFlags(brand, "% Invalid input detected", "% Unrecognized command")
		if bScan || sScan {
			t.Fatalf("brand=%s CLI error output: expected false/false, got bond=%v svi=%v", brand, bScan, sScan)
		}
		bScan, sScan = computeSwitchScanFlags(brand, "", "")
		if bScan || sScan {
			t.Fatalf("brand=%s empty output: expected false/false, got bond=%v svi=%v", brand, bScan, sScan)
		}
		bScan, sScan = computeSwitchScanFlags(brand, validEmptyAgg, "Error: Command not supported")
		if !bScan || sScan {
			t.Fatalf("brand=%s mixed output: expected true/false, got bond=%v svi=%v", brand, bScan, sScan)
		}
	}

	bScan, sScan := computeSwitchScanFlags("brocade", validEmptyAgg, validEmptyIP)
	if bScan || sScan {
		t.Fatalf("brocade should always return false/false, got bond=%v svi=%v", bScan, sScan)
	}
}

func TestParseCentecLowercaseSuspendedFlag(t *testing.T) {
	chanOut := `
Group  Port-name  Protocol  Member-ports
-----+----------+---------+----------------------------------------
1      agg1       LACP      eth-0-1(S) eth-0-2(s)
2      agg2       LACP      eth-0-3(s) eth-0-4(s)
`
	bonds := parseCentecBondsAndMLAG(chanOut, "", "telnet")
	if len(bonds) != 2 {
		t.Fatalf("expected 2 bonds, got %d: %+v", len(bonds), bonds)
	}
	if bonds[0].LinkStatus != "degraded" {
		t.Fatalf("expected agg1 with (S)+(s) to be degraded, got %+v", bonds[0])
	}
	if bonds[1].LinkStatus != "down" {
		t.Fatalf("expected agg2 with (s)+(s) to be down, got %+v", bonds[1])
	}
}
