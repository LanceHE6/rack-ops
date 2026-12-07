package repository

import (
	"database/sql"
	"math"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"

	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
)

func openTestRepo(t *testing.T, name string) (*Repository, *sql.DB) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), name)
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	return NewRepository(database, make([]byte, 32)), database
}

func TestDemoTopologySeedIdempotencyAndProtection(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "seed_topo.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}

	var metaLinks string
	if err := database.QueryRow(`SELECT value FROM app_meta WHERE key = 'demo_links_v1'`).Scan(&metaLinks); err != nil || metaLinks != "1" {
		t.Fatalf("expected demo_links_v1 = '1', got %q err=%v", metaLinks, err)
	}

	repo := NewRepository(database, make([]byte, 32))
	topo1, err := repo.GetNetworkTopology(NetworkTopologyFilter{})
	if err != nil {
		t.Fatalf("GetNetworkTopology failed: %v", err)
	}
	if topo1.Stats.DeviceNodes != 34 || topo1.Stats.ExternalNodes != 1 {
		t.Fatalf("expected 34 demo devices and 1 deduplicated external node, got %+v", topo1.Stats)
	}
	if topo1.Stats.TotalLinks == 0 || topo1.Stats.ReservedLinks < 1 || topo1.Stats.FaultLinks < 1 {
		t.Fatalf("expected seeded up/reserved/fault links, got %+v", topo1.Stats)
	}
	if len(topo1.Facets.NetworkPlanes) < 5 {
		t.Fatalf("expected all 5 network planes in seeded topology, got %v", topo1.Facets.NetworkPlanes)
	}
	_ = database.Close()

	// 重新执行 InitDB 应严格幂等，不重复建链
	database2, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("second InitDB failed: %v", err)
	}
	defer database2.Close()
	repo2 := NewRepository(database2, make([]byte, 32))
	topo2, err := repo2.GetNetworkTopology(NetworkTopologyFilter{})
	if err != nil {
		t.Fatalf("second GetNetworkTopology failed: %v", err)
	}
	if topo2.Stats.TotalLinks != topo1.Stats.TotalLinks || topo2.Stats.TotalNodes != topo1.Stats.TotalNodes {
		t.Fatalf("re-init changed seeded topology: before=%+v after=%+v", topo1.Stats, topo2.Stats)
	}
}

func TestDemoTopologySeedSkipsExistingRealDBAndMigratesLegacySchema(t *testing.T) {
	// 模拟无 network_plane / vlan / network_topology_positions 的旧库且有真实设备与连线
	dbPath := filepath.Join(t.TempDir(), "legacy.db")
	raw, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("open sqlite failed: %v", err)
	}
	_, err = raw.Exec(`
		CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'viewer', enabled INTEGER NOT NULL DEFAULT 1, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
		CREATE TABLE room_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, rack_count INTEGER NOT NULL DEFAULT 0, default_u_height INTEGER NOT NULL DEFAULT 42, aisle_direction TEXT NOT NULL DEFAULT 'cold', prefix TEXT NOT NULL DEFAULT '', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
		CREATE TABLE racks (id INTEGER PRIMARY KEY AUTOINCREMENT, row_id INTEGER NOT NULL, col_index INTEGER NOT NULL, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, total_u INTEGER NOT NULL DEFAULT 42, description TEXT NOT NULL DEFAULT '', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
		CREATE TABLE devices (id INTEGER PRIMARY KEY AUTOINCREMENT, rack_id INTEGER NOT NULL, start_u INTEGER NOT NULL, u_height INTEGER NOT NULL DEFAULT 1, type TEXT NOT NULL DEFAULT 'server', sub_brand TEXT NOT NULL DEFAULT 'other', name TEXT NOT NULL, hostname TEXT NOT NULL DEFAULT '', asset_tag TEXT NOT NULL DEFAULT '', vendor TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', serial_number TEXT NOT NULL DEFAULT '', mgmt_ip TEXT NOT NULL DEFAULT '', bmc_ip TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
		CREATE TABLE device_credentials (device_id INTEGER PRIMARY KEY, bmc_protocol TEXT NOT NULL DEFAULT 'redfish', bmc_port INTEGER NOT NULL DEFAULT 443, bmc_user TEXT NOT NULL DEFAULT '', bmc_password_enc TEXT NOT NULL DEFAULT '', bmc_insecure_tls INTEGER NOT NULL DEFAULT 1, ssh_port INTEGER NOT NULL DEFAULT 22, ssh_user TEXT NOT NULL DEFAULT 'root', ssh_auth_type TEXT NOT NULL DEFAULT 'password', ssh_secret_enc TEXT NOT NULL DEFAULT '');
		CREATE TABLE device_telemetry (device_id INTEGER PRIMARY KEY, online_status TEXT NOT NULL DEFAULT 'unknown', power_state TEXT NOT NULL DEFAULT 'unknown', health_status TEXT NOT NULL DEFAULT 'unknown', max_temp_c REAL, inlet_temp_c REAL, cpu_model TEXT NOT NULL DEFAULT '', cpu_count INTEGER NOT NULL DEFAULT 0, memory_gb INTEGER NOT NULL DEFAULT 0, disk_count INTEGER NOT NULL DEFAULT 0, disk_health_summary TEXT NOT NULL DEFAULT '', firmware_version TEXT NOT NULL DEFAULT '', os_info TEXT NOT NULL DEFAULT '', raw_sensors_json TEXT NOT NULL DEFAULT '', last_collected_at DATETIME, last_error TEXT NOT NULL DEFAULT '');
		CREATE TABLE device_ports (id INTEGER PRIMARY KEY AUTOINCREMENT, device_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'unknown', speed_mbps INTEGER NOT NULL DEFAULT 0, media TEXT NOT NULL DEFAULT 'copper', seq INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'manual', mac TEXT NOT NULL DEFAULT '', adapter TEXT NOT NULL DEFAULT '', link_status TEXT NOT NULL DEFAULT 'unknown', note TEXT NOT NULL DEFAULT '', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, UNIQUE(device_id, name));
		CREATE TABLE port_links (id INTEGER PRIMARY KEY AUTOINCREMENT, a_port_id INTEGER NOT NULL, b_port_id INTEGER, b_external TEXT NOT NULL DEFAULT '', cable_kind TEXT NOT NULL DEFAULT 'other', cable_label TEXT NOT NULL DEFAULT '', length_m REAL, status TEXT NOT NULL DEFAULT 'up', note TEXT NOT NULL DEFAULT '', created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL);
		CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');

		INSERT INTO room_rows (id, name, sort_order, rack_count, default_u_height, aisle_direction, prefix, created_at, updated_at) VALUES (1, '生产排', 1, 1, 42, 'cold', 'P', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO racks (id, row_id, col_index, code, name, total_u, created_at, updated_at) VALUES (1, 1, 1, 'P01', 'P01', 42, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO devices (id, rack_id, start_u, u_height, type, name, mgmt_ip, notes, created_at, updated_at) VALUES
			(1, 1, 40, 1, 'switch', 'Real-Core-SW', '10.10.1.1', 'production', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
			(2, 1, 1, 2, 'server', 'Real-Srv-01', '10.10.2.1', 'production', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
			(3, 1, 3, 2, 'server', 'Real-Srv-02', '10.10.2.2', 'production', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
			(4, 1, 5, 2, 'server', 'Real-Srv-03', '10.10.2.3', 'production', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
			(5, 1, 7, 2, 'server', 'Real-Srv-04', '10.10.2.4', 'production', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO device_ports (id, device_id, name, kind, speed_mbps, media, seq, created_at, updated_at) VALUES
			(1, 1, 'SFP+1', 'sfp_plus', 10000, 'fiber', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
			(2, 2, 'SFP+1', 'sfp_plus', 10000, 'fiber', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
		INSERT INTO port_links (id, a_port_id, b_port_id, cable_kind, status, created_at, updated_at) VALUES
			(1, 1, 2, 'om4', 'up', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
	`)
	if err != nil {
		t.Fatalf("seed legacy db failed: %v", err)
	}
	_ = raw.Close()

	migrated, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB migration failed: %v", err)
	}
	defer migrated.Close()

	var linksMeta string
	if err := migrated.QueryRow(`SELECT value FROM app_meta WHERE key = 'demo_links_v1'`).Scan(&linksMeta); err != nil || linksMeta != "skip" {
		t.Fatalf("expected demo_links_v1 = 'skip' on existing real DB, got %q err=%v", linksMeta, err)
	}

	repo := NewRepository(migrated, make([]byte, 32))
	links, err := repo.ListLinks(LinkFilter{})
	if err != nil || len(links) != 1 {
		t.Fatalf("expected exactly 1 legacy link preserved, got len=%d err=%v", len(links), err)
	}
	if _, err := repo.SaveNetworkTopologyLayout("tier", []model.NetworkTopologyLayoutPosition{{NodeKey: "dev:1", X: 10, Y: 20}}); err != nil {
		t.Fatalf("expected network_topology_positions table migrated and writable: %v", err)
	}
}

func TestNetworkTopologyDeterministicDerivations(t *testing.T) {
	// 1. Subnets: mgmt -> sp_b -> bmc 顺序 + 去重 + 忽略非法/IPv6
	subnets := ExtractDeviceSubnets("192.168.10.2", "192.168.10.99", "172.16.30.11")
	if len(subnets) != 2 || subnets[0] != "192.168.10.0/24" || subnets[1] != "172.16.30.0/24" {
		t.Fatalf("unexpected subnets: %v", subnets)
	}
	if empty := ExtractDeviceSubnets("bad-ip", "::1", ""); empty == nil || len(empty) != 0 {
		t.Fatalf("expected non-nil empty slice for invalid/v6 IPs, got %#v", empty)
	}

	// 2. Tier derivation
	if got := DeriveNodeTier("external", "external", "GW", "", false, 0); got != "external" {
		t.Fatalf("expected external, got %q", got)
	}
	if got := DeriveNodeTier("device", "switch", "Switch-A", "spine-01", false, 0); got != "core" {
		t.Fatalf("expected core from hostname spine, got %q", got)
	}
	if got := DeriveNodeTier("device", "switch", "汇聚交换机-1", "", false, 0); got != "core" {
		t.Fatalf("expected core from Chinese keyword, got %q", got)
	}
	if got := DeriveNodeTier("device", "switch", "Leaf-A", "", true, 0); got != "core" {
		t.Fatalf("expected core when connected to external, got %q", got)
	}
	if got := DeriveNodeTier("device", "switch", "Leaf-B", "", false, 2); got != "core" {
		t.Fatalf("expected core when connected to >=2 switches, got %q", got)
	}
	if got := DeriveNodeTier("device", "switch", "Leaf-C", "", false, 1); got != "access" {
		t.Fatalf("expected access when connected to 1 switch, got %q", got)
	}
	if got := DeriveNodeTier("device", "storage", "SAN-1", "", false, 0); got != "endpoint" {
		t.Fatalf("expected endpoint for storage, got %q", got)
	}

	// 3. Network plane derivation priority
	if got := DeriveLinkNetworkPlane("business", false, "BMC", "BMC", "", "", "storage", "brocade", "", ""); got != "business" {
		t.Fatalf("expected explicit DB value 'business' to win, got %q", got)
	}
	if got := DeriveLinkNetworkPlane("", false, "BMC", "BMC", "", "", "server", "", "", ""); got != "uplink" {
		t.Fatalf("expected uplink for external endpoint, got %q", got)
	}
	if got := DeriveLinkNetworkPlane("", true, "GE1", "", "bmc", "", "switch", "", "server", ""); got != "bmc" {
		t.Fatalf("expected bmc, got %q", got)
	}
	if got := DeriveLinkNetworkPlane("", true, "GE2", "", "Port0", "MGMT", "switch", "", "switch", ""); got != "mgmt" {
		t.Fatalf("expected mgmt, got %q", got)
	}
	if got := DeriveLinkNetworkPlane("", true, "FC1", "", "FC1", "", "switch", "brocade", "server", ""); got != "storage" {
		t.Fatalf("expected storage for brocade switch, got %q", got)
	}
	if got := DeriveLinkNetworkPlane("", true, "SFP+1", "", "SFP+1", "", "switch", "h3c", "switch", "centec"); got != "uplink" {
		t.Fatalf("expected uplink for switch-to-switch, got %q", got)
	}
	if got := DeriveLinkNetworkPlane("", true, "SFP+2", "", "SFP+1", "", "switch", "h3c", "server", "inspur_m6"); got != "business" {
		t.Fatalf("expected business default, got %q", got)
	}
}

func TestNetworkTopologyFilteringAndInvariants(t *testing.T) {
	repo, _ := openTestRepo(t, "filter_topo.db")

	full, err := repo.GetNetworkTopology(NetworkTopologyFilter{})
	if err != nil {
		t.Fatalf("full GetNetworkTopology failed: %v", err)
	}
	if len(full.Facets.Rows) < 2 || len(full.Facets.Racks) < 8 {
		t.Fatalf("unexpected facets rows/racks: %+v", full.Facets)
	}

	// 找到 B排 ID（无直接上联外部节点）
	var rowBID int64
	for _, rf := range full.Facets.Rows {
		if rf.Name == "B排" {
			rowBID = rf.ID
			break
		}
	}
	if rowBID == 0 {
		t.Fatal("expected B排 in facets")
	}

	// 1. 按 B排过滤：external 节点应被裁剪，facets 保持全量，stats 反映子图
	subRowB, err := repo.GetNetworkTopology(NetworkTopologyFilter{RowID: rowBID})
	if err != nil {
		t.Fatalf("row B filter failed: %v", err)
	}
	if subRowB.Stats.ExternalNodes != 0 {
		t.Fatalf("expected external node pruned for row B, got %d", subRowB.Stats.ExternalNodes)
	}
	if len(subRowB.Facets.Rows) != len(full.Facets.Rows) || len(subRowB.Facets.Racks) != len(full.Facets.Racks) {
		t.Fatalf("facets must reflect full dataset even when filtered")
	}
	assertTopologyReferentialIntegrity(t, subRowB)

	// 2. 按 A排过滤：H3C-S6800-Core-A 在 A排且直连 Core-GW，故 external 保留
	var rowAID int64
	for _, rf := range full.Facets.Rows {
		if rf.Name == "A排" {
			rowAID = rf.ID
			break
		}
	}
	subRowA, err := repo.GetNetworkTopology(NetworkTopologyFilter{RowID: rowAID})
	if err != nil {
		t.Fatalf("row A filter failed: %v", err)
	}
	if subRowA.Stats.ExternalNodes != 1 {
		t.Fatalf("expected external node retained for row A (linked to Core-A), got %d", subRowA.Stats.ExternalNodes)
	}
	assertTopologyReferentialIntegrity(t, subRowA)

	// 3. 显式 device_type=external：保留外部节点，不返回设备节点与悬空链路
	subExt, err := repo.GetNetworkTopology(NetworkTopologyFilter{DeviceType: "external"})
	if err != nil {
		t.Fatalf("device_type=external failed: %v", err)
	}
	if subExt.Stats.ExternalNodes != 1 || subExt.Stats.DeviceNodes != 0 || len(subExt.Links) != 0 {
		t.Fatalf("unexpected external-only filter result: %+v", subExt.Stats)
	}

	// 4. 按 network_plane=storage 过滤：仅保留存储链路及相关节点
	subStorage, err := repo.GetNetworkTopology(NetworkTopologyFilter{NetworkPlane: model.NetworkPlaneStorage})
	if err != nil {
		t.Fatalf("storage filter failed: %v", err)
	}
	if subStorage.Stats.TotalLinks == 0 || subStorage.Stats.ExternalNodes != 0 {
		t.Fatalf("unexpected storage subgraph stats: %+v", subStorage.Stats)
	}
	for _, l := range subStorage.Links {
		if l.NetworkPlane != model.NetworkPlaneStorage {
			t.Fatalf("found non-storage link %+v", l)
		}
	}
	assertTopologyReferentialIntegrity(t, subStorage)

	// 5. 按 status=fault 过滤：仅保留故障链路
	subFault, err := repo.GetNetworkTopology(NetworkTopologyFilter{Status: model.LinkStatusFault})
	if err != nil {
		t.Fatalf("fault filter failed: %v", err)
	}
	if subFault.Stats.FaultLinks < 1 || subFault.Stats.TotalLinks != subFault.Stats.FaultLinks {
		t.Fatalf("expected only fault links, got %+v", subFault.Stats)
	}
	assertTopologyReferentialIntegrity(t, subFault)

	// 6. 按线缆标签关键字 q=C-EXT-01 搜索：返回对应链路及其两端（Core-A 与 Core-GW）
	subQ, err := repo.GetNetworkTopology(NetworkTopologyFilter{Query: "C-EXT-01"})
	if err != nil {
		t.Fatalf("q=C-EXT-01 failed: %v", err)
	}
	if subQ.Stats.TotalLinks != 1 || subQ.Stats.TotalNodes != 2 {
		t.Fatalf("expected 1 link & 2 nodes for C-EXT-01, got %+v", subQ.Stats)
	}
	assertTopologyReferentialIntegrity(t, subQ)
}

func assertTopologyReferentialIntegrity(t *testing.T, resp *model.NetworkTopologyResponse) {
	t.Helper()
	nodeSet := make(map[string]bool, len(resp.Nodes))
	for _, n := range resp.Nodes {
		nodeSet[n.Key] = true
		if n.Subnets == nil || n.Tags == nil || n.Positions == nil {
			t.Fatalf("node %s has nil slice/map: subnets=%v tags=%v pos=%v", n.Key, n.Subnets, n.Tags, n.Positions)
		}
	}
	for _, l := range resp.Links {
		if !nodeSet[l.SourceKey] || !nodeSet[l.TargetKey] {
			t.Fatalf("dangling link %d (%s -> %s) not in nodes", l.ID, l.SourceKey, l.TargetKey)
		}
	}
}

func TestPortLinkNetworkPlaneAndVLANPartialUpdate(t *testing.T) {
	repo, _ := openTestRepo(t, "link_plane.db")
	rows, _ := repo.ListRoomRows()
	rack, err := repo.CreateRack(rows[0].ID, 42)
	if err != nil {
		t.Fatalf("CreateRack failed: %v", err)
	}
	sw, _ := repo.CreateDevice(&model.Device{RackID: rack.ID, StartU: 40, UHeight: 1, Type: model.DeviceTypeSwitch, Name: "Test-SW"}, nil)
	srv, _ := repo.CreateDevice(&model.Device{RackID: rack.ID, StartU: 1, UHeight: 2, Type: model.DeviceTypeServer, Name: "Test-SRV"}, nil)
	pSw, _ := repo.CreatePort(&model.DevicePort{DeviceID: sw.ID, Name: "SFP+1", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber})
	pSrv, _ := repo.CreatePort(&model.DevicePort{DeviceID: srv.ID, Name: "SFP+1", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber})

	// 非法 network_plane 应被拒绝
	if _, err := repo.CreateLink(&model.PortLink{
		APortID: pSw.ID, BPortID: &pSrv.ID, NetworkPlane: "invalid_plane",
	}); err == nil {
		t.Fatal("expected error for invalid network_plane")
	}

	// 创建带 network_plane & vlan 的链路
	created, err := repo.CreateLink(&model.PortLink{
		APortID: pSw.ID, BPortID: &pSrv.ID, CableKind: "om4", Status: "up",
		NetworkPlane: model.NetworkPlaneStorage, VLAN: "100,200", Note: "initial",
	})
	if err != nil {
		t.Fatalf("CreateLink failed: %v", err)
	}

	got, err := repo.GetLink(created.ID)
	if err != nil || got.NetworkPlane != model.NetworkPlaneStorage || got.VLAN != "100,200" {
		t.Fatalf("GetLink mismatch: %+v err=%v", got, err)
	}

	ports, err := repo.ListPortsByDevice(sw.ID)
	if err != nil {
		t.Fatalf("ListPortsByDevice failed: %v", err)
	}
	var foundView *model.PortLinkView
	for _, p := range ports {
		if p.ID == pSw.ID {
			foundView = p.Link
			break
		}
	}
	if foundView == nil || foundView.NetworkPlane != model.NetworkPlaneStorage || foundView.VLAN != "100,200" {
		t.Fatalf("ListPortsByDevice PortLinkView mismatch: %+v", foundView)
	}

	// 省略指针（nil）时保留原值
	if err := repo.UpdateLink(created.ID, &model.PortLink{
		APortID: pSw.ID, BPortID: &pSrv.ID, CableKind: "om4", Status: "up", Note: "updated note",
	}, LinkPatch{NetworkPlane: nil, VLAN: nil}); err != nil {
		t.Fatalf("UpdateLink preserve failed: %v", err)
	}
	afterPreserve, _ := repo.GetLink(created.ID)
	if afterPreserve.NetworkPlane != model.NetworkPlaneStorage || afterPreserve.VLAN != "100,200" || afterPreserve.Note != "updated note" {
		t.Fatalf("expected preserved network_plane/vlan, got %+v", afterPreserve)
	}

	// 显式传入空串 "" 时清空字段
	empty := ""
	if err := repo.UpdateLink(created.ID, &model.PortLink{
		APortID: pSw.ID, BPortID: &pSrv.ID, CableKind: "om4", Status: "up",
	}, LinkPatch{NetworkPlane: &empty, VLAN: &empty}); err != nil {
		t.Fatalf("UpdateLink clear failed: %v", err)
	}
	afterClear, _ := repo.GetLink(created.ID)
	if afterClear.NetworkPlane != "" || afterClear.VLAN != "" {
		t.Fatalf("expected cleared network_plane/vlan, got %+v", afterClear)
	}
}

func TestSaveAndResetNetworkTopologyLayout(t *testing.T) {
	repo, _ := openTestRepo(t, "layout_pos.db")

	if _, err := repo.SaveNetworkTopologyLayout("invalid", nil); err == nil {
		t.Fatal("expected error for invalid layout_mode")
	}
	if _, err := repo.SaveNetworkTopologyLayout("tier", []model.NetworkTopologyLayoutPosition{{NodeKey: "", X: 1, Y: 2}}); err == nil {
		t.Fatal("expected error for empty node_key")
	}
	if _, err := repo.SaveNetworkTopologyLayout("tier", []model.NetworkTopologyLayoutPosition{{NodeKey: "dev:1", X: math.NaN(), Y: 2}}); err == nil {
		t.Fatal("expected error for NaN coordinate")
	}

	saved, err := repo.SaveNetworkTopologyLayout("tier", []model.NetworkTopologyLayoutPosition{
		{NodeKey: "dev:1", X: 320.5, Y: 140.25},
	})
	if err != nil || saved != 1 {
		t.Fatalf("SaveNetworkTopologyLayout tier failed: saved=%d err=%v", saved, err)
	}
	if _, err := repo.SaveNetworkTopologyLayout("rack", []model.NetworkTopologyLayoutPosition{
		{NodeKey: "dev:1", X: 100, Y: 200},
	}); err != nil {
		t.Fatalf("SaveNetworkTopologyLayout rack failed: %v", err)
	}

	topo, err := repo.GetNetworkTopology(NetworkTopologyFilter{})
	if err != nil {
		t.Fatalf("GetNetworkTopology failed: %v", err)
	}
	var dev1 *model.NetworkTopologyNode
	for i := range topo.Nodes {
		if topo.Nodes[i].Key == "dev:1" {
			dev1 = &topo.Nodes[i]
			break
		}
	}
	if dev1 == nil || dev1.Positions["tier"].X != 320.5 || dev1.Positions["rack"].Y != 200 {
		t.Fatalf("unexpected persisted positions: %+v", dev1)
	}

	// 只重置 tier，保留 rack
	if err := repo.ResetNetworkTopologyLayout("tier"); err != nil {
		t.Fatalf("ResetNetworkTopologyLayout(tier) failed: %v", err)
	}
	topo2, _ := repo.GetNetworkTopology(NetworkTopologyFilter{})
	for _, n := range topo2.Nodes {
		if n.Key == "dev:1" {
			if _, ok := n.Positions["tier"]; ok {
				t.Fatalf("expected tier position deleted")
			}
			if n.Positions["rack"].X != 100 {
				t.Fatalf("expected rack position preserved, got %+v", n.Positions)
			}
		}
	}

	// 清空全部
	if err := repo.ResetNetworkTopologyLayout(""); err != nil {
		t.Fatalf("ResetNetworkTopologyLayout('') failed: %v", err)
	}
	topo3, _ := repo.GetNetworkTopology(NetworkTopologyFilter{})
	for _, n := range topo3.Nodes {
		if n.Key == "dev:1" && len(n.Positions) != 0 {
			t.Fatalf("expected all positions cleared, got %+v", n.Positions)
		}
	}
}
