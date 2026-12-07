package repository

import (
	"path/filepath"
	"testing"

	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
)

func TestPortSlotAssignmentAndListAllPorts(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "ports_slot_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))
	rows, err := repo.ListRoomRows()
	if err != nil || len(rows) == 0 || len(rows[0].Racks) == 0 {
		t.Fatalf("ListRoomRows failed: %v", err)
	}
	rack := rows[0].Racks[0]

	dev, err := repo.CreateDevice(&model.Device{
		RackID:     rack.ID,
		StartU:     1,
		UHeight:    2,
		Type:       model.DeviceTypeServer,
		SubBrand:   "inspur_m6",
		RearLayout: "inspur_m6",
		Vendor:     "浪潮",
		Name:       "Slot-Test-Srv",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	names, err := repo.CreatePortCard(dev.ID, PortCardSpec{
		Name:      "NIC1",
		Kind:      model.PortKindSFPPlus,
		SpeedMbps: 10000,
		Media:     model.PortMediaFiber,
		Count:     2,
		SeqStart:  0,
		Naming:    "f",
		Slot:      "R2-S1",
	})
	if err != nil || len(names) != 2 {
		t.Fatalf("CreatePortCard failed: names=%v err=%v", names, err)
	}

	ports, err := repo.ListPortsByDevice(dev.ID)
	if err != nil || len(ports) != 3 {
		t.Fatalf("ListPortsByDevice failed: len=%d err=%v", len(ports), err)
	}
	if ports[0].Slot != "BMC" || ports[1].Slot != "R2-S1" || ports[2].Slot != "R2-S1" {
		t.Fatalf("expected slot R2-S1, got %q / %q", ports[0].Slot, ports[1].Slot)
	}

	updated, err := repo.AssignPortsSlot(dev.ID, []int64{ports[1].ID, ports[2].ID}, "OCP1")
	if err != nil || updated != 2 {
		t.Fatalf("AssignPortsSlot failed: updated=%d err=%v", updated, err)
	}

	allPorts, err := repo.ListAllPorts()
	if err != nil {
		t.Fatalf("ListAllPorts failed: %v", err)
	}
	found := 0
	for _, ap := range allPorts {
		if ap.DeviceID == dev.ID {
			found++
			if ap.Name != "BMC" && (ap.Slot != "OCP1" || ap.DeviceSubBrand != "inspur_m6" || ap.DeviceRearLayout != "inspur_m6") {
				t.Fatalf("unexpected PortGeomRow: %+v", ap)
			}
		}
	}
	if found != 3 {
		t.Fatalf("expected 2 ports in ListAllPorts for dev %d, got %d", dev.ID, found)
	}
}

func TestApplyDiscoveredLinksReplaceConflict(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "apply_links_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))
	rows, err := repo.ListRoomRows()
	if err != nil || len(rows) == 0 || len(rows[0].Racks) == 0 {
		t.Fatalf("ListRoomRows failed: %v", err)
	}
	rack, err := repo.CreateRack(rows[0].ID, 42)
	if err != nil {
		t.Fatalf("CreateRack failed: %v", err)
	}

	sw, err := repo.CreateDevice(&model.Device{RackID: rack.ID, StartU: 40, UHeight: 1, Type: model.DeviceTypeSwitch, SubBrand: "centec", Name: "SW-1"}, nil)
	if err != nil {
		t.Fatalf("CreateDevice sw failed: %v", err)
	}
	srv, err := repo.CreateDevice(&model.Device{RackID: rack.ID, StartU: 1, UHeight: 2, Type: model.DeviceTypeServer, SubBrand: "inspur_m6", Name: "SRV-1"}, nil)
	if err != nil {
		t.Fatalf("CreateDevice srv failed: %v", err)
	}
	pSw1, _ := repo.CreatePort(&model.DevicePort{DeviceID: sw.ID, Name: "eth-0-1", Kind: model.PortKindRJ45, SpeedMbps: 1000, Media: model.PortMediaCopper})
	pSw2, _ := repo.CreatePort(&model.DevicePort{DeviceID: sw.ID, Name: "eth-0-2", Kind: model.PortKindRJ45, SpeedMbps: 1000, Media: model.PortMediaCopper})
	pSrv1, _ := repo.CreatePort(&model.DevicePort{DeviceID: srv.ID, Name: "eno1", Kind: model.PortKindRJ45, SpeedMbps: 1000, Media: model.PortMediaCopper})

	if _, err := repo.CreateLink(&model.PortLink{APortID: pSw2.ID, BPortID: &pSrv1.ID, CableKind: "cat6", Status: "up"}); err != nil {
		t.Fatalf("seed CreateLink failed: %v", err)
	}

	// 1. 不允许替换时，应记录 skipped_conflict
	res1, err := repo.ApplyDiscoveredLinks([]ApplyDiscoveredLinkItem{
		{APortID: pSw1.ID, BPortID: pSrv1.ID, CableKind: "cat6a", ReplaceExisting: false},
	}, "up")
	if err != nil {
		t.Fatalf("ApplyDiscoveredLinks(false) failed: %v", err)
	}
	if res1.SkippedConflict != 1 || res1.Created != 0 || res1.Replaced != 0 {
		t.Fatalf("expected skipped_conflict=1, got %+v", res1)
	}

	// 2. 允许替换时，应删除原冲突链路并创建新链路
	res2, err := repo.ApplyDiscoveredLinks([]ApplyDiscoveredLinkItem{
		{APortID: pSw1.ID, BPortID: pSrv1.ID, CableKind: "cat6a", Note: "auto", ReplaceExisting: true},
	}, "up")
	if err != nil {
		t.Fatalf("ApplyDiscoveredLinks(true) failed: %v", err)
	}
	if res2.Replaced != 1 {
		t.Fatalf("expected replaced=1, got %+v", res2)
	}

	// 3. 再次应用同一对端口，应识别为 skipped_existing
	res3, err := repo.ApplyDiscoveredLinks([]ApplyDiscoveredLinkItem{
		{APortID: pSw1.ID, BPortID: pSrv1.ID, CableKind: "cat6a", ReplaceExisting: true},
	}, "up")
	if err != nil {
		t.Fatalf("ApplyDiscoveredLinks(repeat) failed: %v", err)
	}
	if res3.SkippedExisting != 1 {
		t.Fatalf("expected skipped_existing=1, got %+v", res3)
	}
}

func TestDeviceCredentialPersistenceInRackList(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "cred_rack_list.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))
	rows, _ := repo.ListRoomRows()
	rack, err := repo.CreateRack(rows[0].ID, 42)
	if err != nil {
		t.Fatalf("CreateRack failed: %v", err)
	}

	dev, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 40, UHeight: 1, Type: model.DeviceTypeSwitch, SubBrand: "centec", Name: "SW-Telnet",
	}, &model.DeviceCredential{
		TerminalProtocol: "ssh", SSHPort: 22, SSHUser: "root", SSHAuthType: "password",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	if err := repo.UpdateDevice(dev, &model.DeviceCredential{
		TerminalProtocol: "telnet", SSHPort: 23, SSHUser: "root", SSHAuthType: "password",
	}); err != nil {
		t.Fatalf("UpdateDevice failed: %v", err)
	}

	list, err := repo.ListDevicesByRackID(rack.ID)
	if err != nil || len(list) != 1 || list[0].Credential == nil {
		t.Fatalf("ListDevicesByRackID missing credential: len=%d err=%v", len(list), err)
	}
	if list[0].Credential.TerminalProtocol != "telnet" || list[0].Credential.SSHPort != 23 {
		t.Fatalf("expected telnet/23 in ListDevicesByRackID, got %+v", list[0].Credential)
	}
}

func TestUpdatePortsCardAttributes(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "update_card_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))
	rows, _ := repo.ListRoomRows()
	rack, _ := repo.CreateRack(rows[0].ID, 42)
	dev, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 1, UHeight: 2, Type: model.DeviceTypeServer, SubBrand: "inspur_m6", Name: "SRV-Card",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}
	if _, err := repo.CreatePortCard(dev.ID, PortCardSpec{
		Name: "NIC1", Kind: model.PortKindRJ45, SpeedMbps: 1000, Media: model.PortMediaCopper, Count: 2, Naming: "f", Slot: "R1-S1",
	}); err != nil {
		t.Fatalf("CreatePortCard failed: %v", err)
	}
	ports, _ := repo.ListPortsByDevice(dev.ID)
	ids := []int64{ports[1].ID, ports[2].ID}
	adapter := "Intel X710-DA2"
	newSlot := "OCP1"
	n, err := repo.UpdatePortsCard(dev.ID, UpdatePortCardSpec{
		PortIDs: ids, Adapter: &adapter, Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber, Slot: &newSlot,
	})
	if err != nil || n != 2 {
		t.Fatalf("UpdatePortsCard failed: n=%d err=%v", n, err)
	}
	after, _ := repo.ListPortsByDevice(dev.ID)
	for _, p := range after[1:] {
		if p.Adapter != adapter || p.Kind != model.PortKindSFPPlus || p.SpeedMbps != 10000 || p.Media != model.PortMediaFiber || p.Slot != "OCP1" {
			t.Fatalf("unexpected updated port: %+v", p)
		}
	}
	bmcSlot := "BMC"
	if _, err := repo.UpdatePortsCard(dev.ID, UpdatePortCardSpec{PortIDs: ids, Slot: &bmcSlot}); err == nil {
		t.Fatalf("expected error assigning BMC slot to normal card")
	}
}

func TestIgnoreAndRestoreWarningAlertsOnly(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "alerts_ignore_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))
	if err := repo.IgnoreAlert(model.IgnoredAlert{
		AlertKey: "dev-1", Severity: "critical", Title: "离线", IgnoredBy: "admin",
	}); err == nil {
		t.Fatalf("expected error ignoring critical alert")
	}

	if err := repo.IgnoreAlert(model.IgnoredAlert{
		AlertKey: "dev-2", Severity: "warning", Title: "Redfish 401", Reason: "auth failed", IgnoredBy: "admin",
	}); err != nil {
		t.Fatalf("IgnoreAlert warning failed: %v", err)
	}

	items, err := repo.ListIgnoredAlerts()
	if err != nil || len(items) != 1 || items[0].AlertKey != "dev-2" {
		t.Fatalf("unexpected ListIgnoredAlerts: %+v err=%v", items, err)
	}

	if err := repo.RestoreIgnoredAlert("dev-2"); err != nil {
		t.Fatalf("RestoreIgnoredAlert failed: %v", err)
	}
	items, _ = repo.ListIgnoredAlerts()
	if len(items) != 0 {
		t.Fatalf("expected 0 ignored alerts after restore, got %d", len(items))
	}
}

func TestResolveAndUnresolveAlertWithFingerprint(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "alerts_resolve_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))
	if err := repo.ResolveAlert(model.ResolvedAlert{
		AlertKey: "dev-51", Fingerprint: "critical|hardware|disk0", Severity: "critical", Title: "172.20.2.6", Reason: "disk0", ResolvedBy: "admin",
	}); err != nil {
		t.Fatalf("ResolveAlert failed: %v", err)
	}
	list, err := repo.ListResolvedAlerts()
	if err != nil || len(list) != 1 || list[0].Fingerprint != "critical|hardware|disk0" {
		t.Fatalf("unexpected ListResolvedAlerts: %+v err=%v", list, err)
	}
	if err := repo.UnresolveAlert("dev-51"); err != nil {
		t.Fatalf("UnresolveAlert failed: %v", err)
	}
	list, _ = repo.ListResolvedAlerts()
	if len(list) != 0 {
		t.Fatalf("expected 0 resolved alerts after unresolve, got %d", len(list))
	}
}
