package collector

import (
	"testing"

	"github.com/LanceHE6/rackops/internal/model"
)

func TestParseCentecInterfaceStatus(t *testing.T) {
	sample := `
Port      Status   Vlan   Duplex Speed    Type
--------- -------- ------ ------ -------- ---------------
eth-0-1   up       1      a-full a-1000   1000BASE-T
eth-0-2   down     1      auto   auto     1000BASE-T
eth-0-25  up       1      full   10G      10GBASE-SR
eth-0-26  admin-down 1    auto   auto     25GBASE-SR
eth-0-49  up       1      full   100G     100GBASE-SR4
vlan1     up       1      --     --       --
agg1      up       1      --     --       --
`
	ports := parseCentecInterfaceStatus(sample, "telnet")
	if len(ports) != 5 {
		t.Fatalf("expected 5 physical ports, got %d: %+v", len(ports), ports)
	}
	if ports[0].Name != "eth-0-1" || ports[0].Kind != model.PortKindRJ45 || ports[0].SpeedMbps != 1000 || ports[0].LinkStatus != "up" {
		t.Fatalf("unexpected port[0]: %+v", ports[0])
	}
	if ports[1].Name != "eth-0-2" || ports[1].SpeedMbps != 1000 || ports[1].LinkStatus != "down" {
		t.Fatalf("unexpected port[1]: %+v", ports[1])
	}
	if ports[2].Name != "eth-0-25" || ports[2].Kind != model.PortKindSFPPlus || ports[2].Media != model.PortMediaFiber || ports[2].SpeedMbps != 10000 {
		t.Fatalf("unexpected port[2]: %+v", ports[2])
	}
	if ports[3].Name != "eth-0-26" || ports[3].Kind != model.PortKindSFP28 || ports[3].SpeedMbps != 25000 || ports[3].LinkStatus != "down" {
		t.Fatalf("unexpected port[3]: %+v", ports[3])
	}
	if ports[4].Name != "eth-0-49" || ports[4].Kind != model.PortKindQSFP28 || ports[4].SpeedMbps != 100000 {
		t.Fatalf("unexpected port[4]: %+v", ports[4])
	}
}

func TestParseH3CInterfaceBrief(t *testing.T) {
	sample := `
Brief information on interfaces in bridge mode:
Link: ADM - administratively down; Stby - standby
Interface            Link Speed   Duplex Type PVID Description
GE1/0/1              UP   1G(a)   F(a)   A    1
GE1/0/2              DOWN auto    A      A    1
XGE1/0/25            UP   10G     F      T    1
25GE1/0/1            UP   25G     F      T    1
FGE1/0/49            ADM  auto    A      A    1
HGE1/0/50            UP   100G    F      T    1
Vlan1                UP   --      --     --   --
BAGG1                UP   20G     F      T    1
M-GE0/0/0            UP   1G      F      --   --
MGE0/0/0             UP   1G      F      --   --
MGE0/0/1             DOWN auto    A      --   --
`
	ports := parseH3CInterfaceBrief(sample, "ssh")
	if len(ports) != 6 {
		t.Fatalf("expected 6 physical ports (MGE/M-GE/Vlan/BAGG excluded), got %d: %+v", len(ports), ports)
	}
	// 验证 25GE1/0/1 排在 HGE1/0/50 前面（不被前缀 25 干扰）
	idx25, idx50 := -1, -1
	for i, p := range ports {
		if p.Name == "25GE1/0/1" {
			idx25 = i
		}
		if p.Name == "HGE1/0/50" {
			idx50 = i
		}
	}
	if idx25 < 0 || idx50 < 0 || idx25 >= idx50 {
		t.Fatalf("expected 25GE1/0/1 (idx=%d) before HGE1/0/50 (idx=%d)", idx25, idx50)
	}
	byName := make(map[string]model.DevicePort)
	for _, p := range ports {
		byName[p.Name] = p
	}
	if p := byName["GE1/0/1"]; p.Kind != model.PortKindRJ45 || p.SpeedMbps != 1000 || p.LinkStatus != "up" {
		t.Fatalf("unexpected GE1/0/1: %+v", p)
	}
	if p := byName["XGE1/0/25"]; p.Kind != model.PortKindSFPPlus || p.Media != model.PortMediaFiber || p.SpeedMbps != 10000 {
		t.Fatalf("unexpected XGE1/0/25: %+v", p)
	}
	if p := byName["25GE1/0/1"]; p.Kind != model.PortKindSFP28 || p.SpeedMbps != 25000 {
		t.Fatalf("unexpected 25GE1/0/1: %+v", p)
	}
	if p := byName["FGE1/0/49"]; p.Kind != model.PortKindQSFP || p.SpeedMbps != 40000 || p.LinkStatus != "down" {
		t.Fatalf("unexpected FGE1/0/49: %+v", p)
	}
	if p := byName["HGE1/0/50"]; p.Kind != model.PortKindQSFP28 || p.SpeedMbps != 100000 {
		t.Fatalf("unexpected HGE1/0/50: %+v", p)
	}
}

func TestParseBrocadeSwitchShow(t *testing.T) {
	sample := `
switchName:     Brocade-FC-01
Index Port Address  Media Speed   State       Proto
==================================================
  0   0   010000   id    N16      Online      FC  F-Port  50:0a:09:81:99:aa:bb:cc
  1   1   010100   id    N16      No_Light    FC
  2   2   010200   id    32G      Online      FC  E-Port
  3   3   010300   --    N16      No_Module   FC
`
	ports := parseBrocadeSwitchShow(sample, "ssh")
	if len(ports) != 4 {
		t.Fatalf("expected 4 FC ports, got %d: %+v", len(ports), ports)
	}
	if ports[0].Name != "port0" || ports[0].Kind != model.PortKindLC || ports[0].SpeedMbps != 16000 || ports[0].LinkStatus != "up" {
		t.Fatalf("unexpected port0: %+v", ports[0])
	}
	if ports[1].Name != "port1" || ports[1].LinkStatus != "down" {
		t.Fatalf("unexpected port1: %+v", ports[1])
	}
	if ports[2].Name != "port2" || ports[2].SpeedMbps != 32000 || ports[2].LinkStatus != "up" {
		t.Fatalf("unexpected port2: %+v", ports[2])
	}
}

func TestParseDPtechInterfaceStatus(t *testing.T) {
	dev := &model.Device{Name: "迪普交换机1", Vendor: "迪普", Model: "LSW6600", SubBrand: "other"}
	if got := detectSwitchBrand(dev); got != "dptech" {
		t.Fatalf("detectSwitchBrand = %q, want dptech", got)
	}

	sample := `
The number of ports: 5
port information:
port-name                speed     inuti    oututi   duplex   auto     state  VLAN     description
bond1                    50000M     0.01%    0.01%   full     disable  up     1-4094   bond1
twenty-fivegige0_0       25000M        0%       0%   full     disable  up     1-4094   twenty-fivegige0_0
twenty-fivegige0_1       25000M     0.01%    0.01%   full     disable  up     1-4094   twenty-fivegige0_1
hundredgige0_32          100000M       0%       0%   unknown  unknown  down   1        hundredgige0_32
twenty-fivegige0_40      25000M        0%       0%   unknown  unknown  down   1        twenty-fivegige0_40
`
	ports := parseDPtechInterfaceStatus(sample, "ssh")
	if len(ports) != 4 {
		t.Fatalf("expected 4 physical ports (bond1 excluded), got %d: %+v", len(ports), ports)
	}
	if ports[0].Name != "twenty-fivegige0_0" || ports[0].SpeedMbps != 25000 || ports[0].Kind != model.PortKindSFP28 || ports[0].LinkStatus != "up" {
		t.Fatalf("unexpected port[0]: %+v", ports[0])
	}
	if ports[2].Name != "hundredgige0_32" || ports[2].SpeedMbps != 100000 || ports[2].Kind != model.PortKindQSFP28 || ports[2].LinkStatus != "down" {
		t.Fatalf("unexpected port[2]: %+v", ports[2])
	}
	if ports[3].Name != "twenty-fivegige0_40" || ports[3].Seq != 4 {
		t.Fatalf("unexpected port[3] ordering: %+v", ports[3])
	}
}

func TestParseSwitchMgmtMAC(t *testing.T) {
	cases := []struct {
		name string
		out  string
		want string
	}{
		{
			name: "dptech meth0_0",
			out:  "Interface meth0_0\n    Hardware address is 00:24:ac:f0:9e:07\n    MTU: 1500",
			want: "00:24:ac:f0:9e:07",
		},
		{
			name: "h3c M-GigabitEthernet",
			out:  "M-GigabitEthernet0/0/0\nIP sending frames' format is PKTFMT_ETHNT_2, hardware address is 3891-d5ab-12ef",
			want: "38:91:d5:ab:12:ef",
		},
		{
			name: "centec mgmt-if",
			out:  "Interface mgmt-if\n  Hardware is Management, address is 001e.0822.9e3d",
			want: "00:1e:08:22:9e:3d",
		},
		{
			name: "brocade ifconfig",
			out:  "eth0      Link encap:Ethernet  HWaddr 10:00:00:27:F8:AB",
			want: "10:00:00:27:f8:ab",
		},
		{
			name: "zero mac ignored",
			out:  "Hardware address is 00:00:00:00:00:00",
			want: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseSwitchMgmtMAC(tc.out); got != tc.want {
				t.Fatalf("parseSwitchMgmtMAC = %q, want %q", got, tc.want)
			}
		})
	}
}
