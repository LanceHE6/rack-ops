package repository

import (
	"path/filepath"
	"testing"

	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
)

func TestMoveDeviceCrossRackAndLinkActions(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "move_device_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))
	rows, err := repo.ListRoomRows()
	if err != nil || len(rows) == 0 || len(rows[0].Racks) < 2 {
		t.Fatalf("expected seeded racks >= 2, got err=%v", err)
	}
	rack1 := rows[0].Racks[0]
	rack2 := rows[0].Racks[1]

	srv, err := repo.CreateDevice(&model.Device{
		RackID: rack1.ID, StartU: 1, UHeight: 2, Type: model.DeviceTypeServer, Name: "Move-Srv",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice srv: %v", err)
	}
	swSame, err := repo.CreateDevice(&model.Device{
		RackID: rack1.ID, StartU: 10, UHeight: 1, Type: model.DeviceTypeSwitch, Name: "SameRack-SW",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice swSame: %v", err)
	}
	swOther, err := repo.CreateDevice(&model.Device{
		RackID: rack2.ID, StartU: 10, UHeight: 1, Type: model.DeviceTypeSwitch, Name: "OtherRack-SW",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice swOther: %v", err)
	}
	blocker, err := repo.CreateDevice(&model.Device{
		RackID: rack2.ID, StartU: 5, UHeight: 2, Type: model.DeviceTypeServer, Name: "Rack2-Blocker",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice blocker: %v", err)
	}
	_ = blocker

	// Expect U conflict in rack2 at U5..U6
	if _, err := repo.MoveDevice(srv.ID, rack2.ID, 4, "keep"); err == nil {
		t.Fatalf("expected U conflict error when overlapping Rack2-Blocker")
	}

	pSrv1, _ := repo.CreatePort(&model.DevicePort{DeviceID: srv.ID, Name: "eth0", Kind: model.PortKindRJ45})
	pSrv2, _ := repo.CreatePort(&model.DevicePort{DeviceID: srv.ID, Name: "eth1", Kind: model.PortKindRJ45})
	pSrv3, _ := repo.CreatePort(&model.DevicePort{DeviceID: srv.ID, Name: "eth2", Kind: model.PortKindRJ45})
	pSame, _ := repo.CreatePort(&model.DevicePort{DeviceID: swSame.ID, Name: "ge1", Kind: model.PortKindRJ45})
	pOther, _ := repo.CreatePort(&model.DevicePort{DeviceID: swOther.ID, Name: "ge1", Kind: model.PortKindRJ45})

	// Link 1: same rack; Link 2: rack2 switch; Link 3: external
	if _, err := repo.CreateLink(&model.PortLink{APortID: pSrv1.ID, BPortID: &pSame.ID}); err != nil {
		t.Fatalf("CreateLink same rack: %v", err)
	}
	if _, err := repo.CreateLink(&model.PortLink{APortID: pSrv2.ID, BPortID: &pOther.ID}); err != nil {
		t.Fatalf("CreateLink other rack: %v", err)
	}
	if _, err := repo.CreateLink(&model.PortLink{APortID: pSrv3.ID, BExternal: "Core-Uplink"}); err != nil {
		t.Fatalf("CreateLink external: %v", err)
	}

	// 1) Move rack1 -> rack2 keeping all links
	res, err := repo.MoveDevice(srv.ID, rack2.ID, 1, "keep")
	if err != nil {
		t.Fatalf("MoveDevice keep failed: %v", err)
	}
	if res.FromRackID != rack1.ID || res.ToRackID != rack2.ID || res.ToStartU != 1 || res.UnlinkedCount != 0 {
		t.Fatalf("unexpected MoveDevice result: %+v", res)
	}
	links, err := repo.ListLinks(LinkFilter{DeviceID: srv.ID})
	if err != nil || len(links) != 3 {
		t.Fatalf("expected 3 links kept, got len=%d err=%v", len(links), err)
	}

	// 2) Move rack2 -> rack1 with unlink_same_rack (should remove pSrv2 <-> pOther which is in rack2)
	res, err = repo.MoveDevice(srv.ID, rack1.ID, 20, "unlink_same_rack")
	if err != nil {
		t.Fatalf("MoveDevice unlink_same_rack failed: %v", err)
	}
	if res.UnlinkedCount != 1 {
		t.Fatalf("expected UnlinkedCount=1, got %d", res.UnlinkedCount)
	}
	links, err = repo.ListLinks(LinkFilter{DeviceID: srv.ID})
	if err != nil || len(links) != 2 {
		t.Fatalf("expected 2 links remaining, got len=%d err=%v", len(links), err)
	}

	// 3) Move rack1 -> rack2 with unlink_all (should clear remaining 2 links)
	res, err = repo.MoveDevice(srv.ID, rack2.ID, 20, "unlink_all")
	if err != nil {
		t.Fatalf("MoveDevice unlink_all failed: %v", err)
	}
	if res.UnlinkedCount != 2 {
		t.Fatalf("expected UnlinkedCount=2, got %d", res.UnlinkedCount)
	}
	links, err = repo.ListLinks(LinkFilter{DeviceID: srv.ID})
	if err != nil || len(links) != 0 {
		t.Fatalf("expected 0 links remaining, got len=%d err=%v", len(links), err)
	}
	movedDev, err := repo.GetDeviceByID(srv.ID)
	if err != nil || movedDev.RackID != rack2.ID || movedDev.StartU != 20 {
		t.Fatalf("unexpected movedDev state: %+v err=%v", movedDev, err)
	}
}
