package repository

import (
	"math"
	"path/filepath"
	"testing"

	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
)

func setupMountPowerBondRepo(t *testing.T) *Repository {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "mount_power_bond_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	return NewRepository(database, make([]byte, 32))
}

func f64ptr(v float64) *float64 { return &v }

func TestUnmountMountLifecycleAndRackDeletion(t *testing.T) {
	repo := setupMountPowerBondRepo(t)

	row, err := repo.CreateRoomRow("TestRow-MP", 99, 2, 42, "cold", "up", "back", "MP")
	if err != nil {
		t.Fatalf("CreateRoomRow failed: %v", err)
	}
	racks, err := repo.ListRacksByRowID(row.ID)
	if err != nil || len(racks) < 2 {
		t.Fatalf("expected 2 racks, got len=%d err=%v", len(racks), err)
	}
	rack1, rack2 := racks[0], racks[1]

	srv, err := repo.CreateDevice(&model.Device{
		RackID:              rack1.ID,
		StartU:              10,
		UHeight:             2,
		Type:                model.DeviceTypeServer,
		Name:                "LifeCycle-Srv-01",
		Hostname:            "lc-srv-01",
		MgmtIP:              "10.88.1.10",
		BmcIP:               "10.88.2.10",
		EstimatedPowerWatts: f64ptr(320),
		PowerDisplayMode:    model.PowerDisplayAuto,
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice srv failed: %v", err)
	}
	sw, err := repo.CreateDevice(&model.Device{
		RackID:  rack2.ID,
		StartU:  40,
		UHeight: 1,
		Type:    model.DeviceTypeSwitch,
		Name:    "LifeCycle-SW-01",
		MgmtIP:  "10.88.1.1",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice sw failed: %v", err)
	}
	blocker, err := repo.CreateDevice(&model.Device{
		RackID:  rack2.ID,
		StartU:  5,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "Blocker-Srv",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice blocker failed: %v", err)
	}
	_ = blocker

	pSrv, err := repo.CreatePort(&model.DevicePort{DeviceID: srv.ID, Name: "eth0", Kind: model.PortKindSFPPlus})
	if err != nil {
		t.Fatalf("CreatePort srv: %v", err)
	}
	pSw, err := repo.CreatePort(&model.DevicePort{DeviceID: sw.ID, Name: "SFP+1", Kind: model.PortKindSFPPlus})
	if err != nil {
		t.Fatalf("CreatePort sw: %v", err)
	}
	if _, err := repo.CreateLink(&model.PortLink{APortID: pSrv.ID, BPortID: &pSw.ID}); err != nil {
		t.Fatalf("CreateLink: %v", err)
	}

	// 1. 下架（默认 unlinkAll = true）
	unmountRes, err := repo.UnmountDevice(srv.ID, "备件入库维修", true)
	if err != nil {
		t.Fatalf("UnmountDevice failed: %v", err)
	}
	if unmountRes.MountStatus != model.MountStatusUnmounted ||
		unmountRes.OriginRackID == nil || *unmountRes.OriginRackID != rack1.ID ||
		unmountRes.OriginRackCode != rack1.Code ||
		unmountRes.OriginRowName != row.Name ||
		unmountRes.OriginStartU != 10 ||
		unmountRes.UnmountNote != "备件入库维修" ||
		unmountRes.UnlinkedCount != 1 {
		t.Fatalf("unexpected UnmountDeviceResult: %+v", unmountRes)
	}

	// 重复下架应拒绝
	if _, err := repo.UnmountDevice(srv.ID, "", true); err == nil {
		t.Fatalf("expected error on duplicate unmount")
	}

	// 迁移下架设备应拒绝
	if _, err := repo.MoveDevice(srv.ID, rack2.ID, 1, "keep"); err == nil {
		t.Fatalf("expected error on MoveDevice for unmounted device")
	}

	// 2. 下架设备应从在架视图全面排除
	mountedList, err := repo.ListAllDevices()
	if err != nil {
		t.Fatalf("ListAllDevices() failed: %v", err)
	}
	for _, d := range mountedList {
		if d.ID == srv.ID {
			t.Fatalf("unmounted device should not appear in ListAllDevices()")
		}
	}

	rack1Devs, err := repo.ListDevicesByRackID(rack1.ID)
	if err != nil {
		t.Fatalf("ListDevicesByRackID failed: %v", err)
	}
	if len(rack1Devs) != 0 {
		t.Fatalf("expected 0 mounted devices in rack1, got %d", len(rack1Devs))
	}

	mountedSearch, err := repo.SearchDevices("LifeCycle-Srv-01")
	if err != nil {
		t.Fatalf("SearchDevices default failed: %v", err)
	}
	if len(mountedSearch) != 0 {
		t.Fatalf("expected 0 search results in mounted scope, got %d", len(mountedSearch))
	}

	allPorts, err := repo.ListAllPorts()
	if err != nil {
		t.Fatalf("ListAllPorts failed: %v", err)
	}
	for _, p := range allPorts {
		if p.DeviceID == srv.ID {
			t.Fatalf("unmounted device port should not appear in ListAllPorts")
		}
	}

	portSums, err := repo.PortSummaries()
	if err != nil {
		t.Fatalf("PortSummaries failed: %v", err)
	}
	if _, exists := portSums[srv.ID]; exists {
		t.Fatalf("unmounted device should not appear in PortSummaries")
	}

	readiness, err := repo.GetPortReadinessSummary()
	if err != nil {
		t.Fatalf("GetPortReadinessSummary failed: %v", err)
	}
	for _, id := range readiness.MissingAnyMacDevices {
		if id == srv.ID {
			t.Fatalf("unmounted device should not appear in GetPortReadinessSummary")
		}
	}

	links, err := repo.ListLinks(LinkFilter{DeviceID: srv.ID})
	if err != nil {
		t.Fatalf("ListLinks failed: %v", err)
	}
	if len(links) != 0 {
		t.Fatalf("expected 0 links after unmount with unlink_all=true, got %d", len(links))
	}

	topo, err := repo.GetNetworkTopology(NetworkTopologyFilter{})
	if err != nil {
		t.Fatalf("GetNetworkTopology failed: %v", err)
	}
	for _, n := range topo.Nodes {
		if n.DeviceID == srv.ID {
			t.Fatalf("unmounted device should not appear in network topology")
		}
	}

	// 3. 下架设备出现在 unmounted / all 列表与搜索（支持按原机柜与备注搜索）
	unmountedList, err := repo.ListAllDevices(model.MountStatusUnmounted)
	if err != nil || len(unmountedList) != 1 || unmountedList[0].ID != srv.ID {
		t.Fatalf("expected srv in unmounted list, got len=%d err=%v", len(unmountedList), err)
	}
	if unmountedList[0].EffectivePowerWatts != nil || unmountedList[0].PowerSource != model.PowerSourceNone {
		t.Fatalf("unmounted device effective power should be nil/none, got %v / %s", unmountedList[0].EffectivePowerWatts, unmountedList[0].PowerSource)
	}

	allList, err := repo.ListAllDevices("all")
	if err != nil {
		t.Fatalf("ListAllDevices(all) failed: %v", err)
	}
	foundInAll := false
	for _, d := range allList {
		if d.ID == srv.ID {
			foundInAll = true
		}
	}
	if !foundInAll {
		t.Fatalf("expected srv in ListAllDevices(all)")
	}

	searchByNote, err := repo.SearchDevices("备件入库", model.MountStatusUnmounted)
	if err != nil || len(searchByNote) != 1 || searchByNote[0].ID != srv.ID {
		t.Fatalf("expected SearchDevices by unmount_note to find srv, got len=%d err=%v", len(searchByNote), err)
	}
	searchByOrigin, err := repo.SearchDevices(rack1.Code, model.MountStatusUnmounted)
	if err != nil || len(searchByOrigin) != 1 || searchByOrigin[0].ID != srv.ID {
		t.Fatalf("expected SearchDevices by origin_rack_code to find srv, got len=%d err=%v", len(searchByOrigin), err)
	}

	// 4. 删除原机柜后，下架设备应保持完好，origin_rack_id 置空，文本快照保留
	if err := repo.DeleteRack(rack1.ID); err != nil {
		t.Fatalf("DeleteRack(rack1) failed: %v", err)
	}
	afterRackDel, err := repo.GetDeviceByID(srv.ID)
	if err != nil {
		t.Fatalf("GetDeviceByID after deleting origin rack failed: %v", err)
	}
	if afterRackDel.MountStatus != model.MountStatusUnmounted ||
		afterRackDel.OriginRackID != nil ||
		afterRackDel.OriginRackCode != rack1.Code ||
		afterRackDel.OriginRowName != row.Name ||
		afterRackDel.OriginStartU != 10 {
		t.Fatalf("unexpected device after origin rack deletion: %+v", afterRackDel)
	}

	// 5. 编辑下架设备资产信息与功耗配置应成功，且保持 rack_id=0 / start_u=0 / unmounted
	afterRackDel.Name = "LifeCycle-Srv-01-Edited"
	afterRackDel.Owner = "王工"
	afterRackDel.EstimatedPowerWatts = f64ptr(400)
	afterRackDel.PowerDisplayMode = model.PowerDisplayManual
	if err := repo.UpdateDevice(afterRackDel, nil); err != nil {
		t.Fatalf("UpdateDevice on unmounted device failed: %v", err)
	}
	edited, err := repo.GetDeviceByID(srv.ID)
	if err != nil {
		t.Fatalf("GetDeviceByID edited failed: %v", err)
	}
	if edited.Name != "LifeCycle-Srv-01-Edited" || edited.Owner != "王工" ||
		edited.MountStatus != model.MountStatusUnmounted || edited.RackID != 0 || edited.StartU != 0 ||
		edited.EstimatedPowerWatts == nil || *edited.EstimatedPowerWatts != 400 ||
		edited.PowerDisplayMode != model.PowerDisplayManual {
		t.Fatalf("unexpected edited unmounted device: %+v", edited)
	}

	// 6. 重新上架到 U 冲突位置（rack2 U5..U6 被 blocker 占用）应拒绝
	if _, err := repo.MountDevice(srv.ID, rack2.ID, 4, 2); err == nil {
		t.Fatalf("expected U conflict error when mounting into occupied U")
	}

	// 7. 重新上架到空闲 U 位应成功
	mountRes, err := repo.MountDevice(srv.ID, rack2.ID, 15, 0)
	if err != nil {
		t.Fatalf("MountDevice failed: %v", err)
	}
	if mountRes.MountStatus != model.MountStatusMounted ||
		mountRes.RackID != rack2.ID ||
		mountRes.RackCode != rack2.Code ||
		mountRes.RowName != row.Name ||
		mountRes.StartU != 15 ||
		mountRes.UHeight != 2 {
		t.Fatalf("unexpected MountDeviceResult: %+v", mountRes)
	}

	// 重复上架应拒绝
	if _, err := repo.MountDevice(srv.ID, rack2.ID, 20, 2); err == nil {
		t.Fatalf("expected error on duplicate mount")
	}

	remounted, err := repo.GetDeviceByID(srv.ID)
	if err != nil {
		t.Fatalf("GetDeviceByID remounted failed: %v", err)
	}
	if remounted.MountStatus != model.MountStatusMounted || remounted.RackID != rack2.ID ||
		remounted.StartU != 15 || remounted.UnmountedAt != nil || remounted.UnmountNote != "" ||
		remounted.OriginRackID != nil || remounted.OriginRackCode != "" || remounted.OriginRowName != "" || remounted.OriginStartU != 0 {
		t.Fatalf("unexpected remounted device state (origin_* should be cleared): %+v", remounted)
	}
	// 回归校验：重新上架到 rack2 后，按原机柜编号 rack1.Code 搜索不应命中该设备
	staleOriginHits, err := repo.SearchDevices(rack1.Code)
	if err != nil {
		t.Fatalf("SearchDevices(rack1.Code) failed: %v", err)
	}
	for _, d := range staleOriginHits {
		if d.ID == srv.ID {
			t.Fatalf("remounted device should not match old origin rack code %q in SearchDevices", rack1.Code)
		}
	}
	if remounted.EffectivePowerWatts == nil || *remounted.EffectivePowerWatts != 400 || remounted.PowerSource != model.PowerSourceManual {
		t.Fatalf("expected hydrated manual power 400W after remount, got %v / %s", remounted.EffectivePowerWatts, remounted.PowerSource)
	}

	// 8. 测试 unlinkAll=false：连线保留在库中，但下架期间不出现在 ListLinks / GetNetworkTopology
	if _, err := repo.CreateLink(&model.PortLink{APortID: pSrv.ID, BPortID: &pSw.ID}); err != nil {
		t.Fatalf("CreateLink for keep-link test: %v", err)
	}
	unmountKeep, err := repo.UnmountDevice(srv.ID, "保留线缆测试", false)
	if err != nil {
		t.Fatalf("UnmountDevice unlinkAll=false failed: %v", err)
	}
	if unmountKeep.UnlinkedCount != 0 {
		t.Fatalf("expected UnlinkedCount=0 when unlinkAll=false, got %d", unmountKeep.UnlinkedCount)
	}
	linksWhileUnmounted, err := repo.ListLinks(LinkFilter{DeviceID: srv.ID})
	if err != nil || len(linksWhileUnmounted) != 0 {
		t.Fatalf("expected 0 visible links while unmounted, got len=%d err=%v", len(linksWhileUnmounted), err)
	}
	topoWhileUnmounted, err := repo.GetNetworkTopology(NetworkTopologyFilter{})
	if err != nil {
		t.Fatalf("GetNetworkTopology failed: %v", err)
	}
	for _, l := range topoWhileUnmounted.Links {
		if l.APortID == pSrv.ID || (l.BPortID != nil && *l.BPortID == pSrv.ID) {
			t.Fatalf("unmounted device link should be excluded from topology")
		}
	}
}

func TestRackPowerAggregationAndTelemetryPersistence(t *testing.T) {
	repo := setupMountPowerBondRepo(t)

	row, err := repo.CreateRoomRow("PowerRow", 98, 1, 42, "cold", "up", "back", "PW")
	if err != nil {
		t.Fatalf("CreateRoomRow failed: %v", err)
	}
	racks, err := repo.ListRacksByRowID(row.ID)
	if err != nil || len(racks) != 1 {
		t.Fatalf("ListRacksByRowID failed: %v", err)
	}
	rack := racks[0]

	// 校验非法功耗参数
	if _, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 1, UHeight: 1, Type: model.DeviceTypeServer, Name: "BadPower1",
		EstimatedPowerWatts: f64ptr(-10),
	}, nil); err == nil {
		t.Fatalf("expected error for negative estimated_power_watts")
	}
	if _, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 1, UHeight: 1, Type: model.DeviceTypeServer, Name: "BadPower2",
		PowerDisplayMode: "invalid",
	}, nil); err == nil {
		t.Fatalf("expected error for invalid power_display_mode")
	}

	// D1: auto + redfish 250W (online/on) -> effective 250W (redfish)
	d1, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 1, UHeight: 2, Type: model.DeviceTypeServer, Name: "Pwr-D1",
		EstimatedPowerWatts: f64ptr(500), PowerDisplayMode: model.PowerDisplayAuto,
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice d1: %v", err)
	}
	if err := repo.UpdateTelemetry(&model.DeviceTelemetry{
		DeviceID:           d1.ID,
		OnlineStatus:       "online",
		PowerState:         "on",
		HealthStatus:       "ok",
		PowerWatts:         f64ptr(250),
		PowerAvgWatts:      f64ptr(240),
		PowerPeakWatts:     f64ptr(310),
		PowerCapacityWatts: f64ptr(1600),
		PowerSupplies: []model.PowerSupplyDetail{
			{Name: "PSU1", InputWatts: f64ptr(130), OutputWatts: f64ptr(125), CapacityWatts: f64ptr(800), Health: "OK"},
			{Name: "PSU2", InputWatts: f64ptr(130), OutputWatts: f64ptr(125), CapacityWatts: f64ptr(800), Health: "OK"},
		},
	}); err != nil {
		t.Fatalf("UpdateTelemetry d1: %v", err)
	}

	// D2: manual 180W (even with redfish 300W) -> effective 180W (manual)
	d2, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 4, UHeight: 2, Type: model.DeviceTypeServer, Name: "Pwr-D2",
		EstimatedPowerWatts: f64ptr(180), PowerDisplayMode: model.PowerDisplayManual,
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice d2: %v", err)
	}
	if err := repo.UpdateTelemetry(&model.DeviceTelemetry{
		DeviceID: d2.ID, OnlineStatus: "online", PowerState: "on", HealthStatus: "ok", PowerWatts: f64ptr(300),
	}); err != nil {
		t.Fatalf("UpdateTelemetry d2: %v", err)
	}

	// D3: auto + no redfish + manual 90W -> effective 90W (manual)
	_, err = repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 7, UHeight: 1, Type: model.DeviceTypeSwitch, Name: "Pwr-D3",
		EstimatedPowerWatts: f64ptr(90), PowerDisplayMode: model.PowerDisplayAuto,
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice d3: %v", err)
	}

	// D4: powered off + redfish 200W -> effective 0W (counted)
	d4, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 9, UHeight: 2, Type: model.DeviceTypeServer, Name: "Pwr-D4-Off",
		EstimatedPowerWatts: f64ptr(200),
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice d4: %v", err)
	}
	if err := repo.UpdateTelemetry(&model.DeviceTelemetry{
		DeviceID: d4.ID, OnlineStatus: "online", PowerState: "off", HealthStatus: "ok", PowerWatts: f64ptr(200),
	}); err != nil {
		t.Fatalf("UpdateTelemetry d4: %v", err)
	}

	// D5: offline + manual 150W -> effective 0W (counted)
	d5, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 12, UHeight: 2, Type: model.DeviceTypeServer, Name: "Pwr-D5-Offline",
		EstimatedPowerWatts: f64ptr(150),
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice d5: %v", err)
	}
	if err := repo.UpdateTelemetry(&model.DeviceTelemetry{
		DeviceID: d5.ID, OnlineStatus: "offline", PowerState: "unknown", HealthStatus: "critical",
	}); err != nil {
		t.Fatalf("UpdateTelemetry d5: %v", err)
	}

	// D6: no power data at all -> nil (not counted)
	_, err = repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 15, UHeight: 1, Type: model.DeviceTypeOther, Name: "Pwr-D6-None",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice d6: %v", err)
	}

	// D7: unmounted with manual 500W -> excluded from rack total
	d7, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 18, UHeight: 2, Type: model.DeviceTypeServer, Name: "Pwr-D7-Unmounted",
		EstimatedPowerWatts: f64ptr(500),
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice d7: %v", err)
	}
	if _, err := repo.UnmountDevice(d7.ID, "下架测试", true); err != nil {
		t.Fatalf("UnmountDevice d7: %v", err)
	}

	// 期望机柜汇总：250 + 180 + 90 + 0 + 0 = 520W，有效计入设备数 = 5
	racksAfter, err := repo.ListRacksByRowID(row.ID)
	if err != nil || len(racksAfter) != 1 {
		t.Fatalf("ListRacksByRowID failed: %v", err)
	}
	if racksAfter[0].TotalPowerWatts == nil || math.Abs(*racksAfter[0].TotalPowerWatts-520) > 1e-6 || racksAfter[0].PowerDeviceCount != 5 {
		t.Fatalf("ListRacksByRowID power mismatch: total=%v count=%d", racksAfter[0].TotalPowerWatts, racksAfter[0].PowerDeviceCount)
	}

	rackDetail, err := repo.GetRackByID(rack.ID)
	if err != nil {
		t.Fatalf("GetRackByID failed: %v", err)
	}
	if rackDetail.TotalPowerWatts == nil || math.Abs(*rackDetail.TotalPowerWatts-520) > 1e-6 || rackDetail.PowerDeviceCount != 5 {
		t.Fatalf("GetRackByID power mismatch: total=%v count=%d", rackDetail.TotalPowerWatts, rackDetail.PowerDeviceCount)
	}

	// 验证 D1 功耗明细回读
	d1Full, err := repo.GetDeviceByID(d1.ID)
	if err != nil {
		t.Fatalf("GetDeviceByID d1 failed: %v", err)
	}
	if d1Full.Telemetry == nil || d1Full.Telemetry.PowerWatts == nil || *d1Full.Telemetry.PowerWatts != 250 ||
		d1Full.Telemetry.PowerPeakWatts == nil || *d1Full.Telemetry.PowerPeakWatts != 310 ||
		len(d1Full.Telemetry.PowerSupplies) != 2 ||
		d1Full.EffectivePowerWatts == nil || *d1Full.EffectivePowerWatts != 250 || d1Full.PowerSource != model.PowerSourceRedfish {
		t.Fatalf("unexpected d1 telemetry/power: dev=%+v tel=%+v", d1Full, d1Full.Telemetry)
	}

	// 验证 SVI IP 写入以及常规 UpdateTelemetry 不覆盖已有 SVI IP
	sviList := []model.SVIIP{
		{Interface: "Vlan-interface10", IP: "10.10.10.1", Prefix: 24, VLAN: "10", Status: "up"},
		{Interface: "Vlan-interface20", IP: "10.10.20.1", Prefix: 24, VLAN: "20", Status: "up"},
	}
	if err := repo.UpdateDeviceSVIIPs(d1.ID, sviList); err != nil {
		t.Fatalf("UpdateDeviceSVIIPs failed: %v", err)
	}
	// 常规遥测更新（SVIIPs 为空）不应清空既有 svi_ips_json
	if err := repo.UpdateTelemetry(&model.DeviceTelemetry{
		DeviceID: d1.ID, OnlineStatus: "online", PowerState: "on", HealthStatus: "ok", PowerWatts: f64ptr(260),
	}); err != nil {
		t.Fatalf("second UpdateTelemetry failed: %v", err)
	}
	d1After, err := repo.GetDeviceByID(d1.ID)
	if err != nil {
		t.Fatalf("GetDeviceByID d1After failed: %v", err)
	}
	if d1After.Telemetry == nil || len(d1After.Telemetry.SVIIPs) != 2 || d1After.Telemetry.SVIIPs[0].IP != "10.10.10.1" {
		t.Fatalf("expected SVI IPs preserved after regular telemetry update, got %+v", d1After.Telemetry.SVIIPs)
	}
}

func TestBondsPortIPsLinksTopologyAndBMCBackfill(t *testing.T) {
	repo := setupMountPowerBondRepo(t)

	row, err := repo.CreateRoomRow("BondRow", 97, 1, 42, "cold", "up", "back", "BD")
	if err != nil {
		t.Fatalf("CreateRoomRow failed: %v", err)
	}
	racks, err := repo.ListRacksByRowID(row.ID)
	if err != nil || len(racks) != 1 {
		t.Fatalf("ListRacksByRowID failed: %v", err)
	}
	rack := racks[0]

	srv, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 1, UHeight: 2, Type: model.DeviceTypeServer, Name: "Bond-Srv-01", MgmtIP: "10.99.1.10", BmcIP: "10.99.2.10",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice srv: %v", err)
	}
	sw, err := repo.CreateDevice(&model.Device{
		RackID: rack.ID, StartU: 40, UHeight: 1, Type: model.DeviceTypeSwitch, Name: "Bond-SW-01", MgmtIP: "10.99.1.1",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice sw: %v", err)
	}

	// 空聚合组应返回非 nil 空切片
	emptyBonds, err := repo.ListBondGroupsByDevice(srv.ID)
	if err != nil || emptyBonds == nil || len(emptyBonds) != 0 {
		t.Fatalf("expected non-nil empty bond slice, got %#v err=%v", emptyBonds, err)
	}

	// 创建手工端口（含手工 MAC）验证采集不覆盖手工 MAC
	if _, err := repo.CreatePort(&model.DevicePort{
		DeviceID: srv.ID, Name: "ens3f0", Kind: model.PortKindSFPPlus, SpeedMbps: 10000,
		Media: model.PortMediaFiber, Source: model.PortSrcManual, Mac: "aa:bb:cc:dd:ee:01",
	}); err != nil {
		t.Fatalf("CreatePort manual ens3f0: %v", err)
	}

	// SSH 采集端口带 IP
	if _, err := repo.UpsertCollectedPorts(srv.ID, []model.DevicePort{
		{
			Name: "ens3f0", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber,
			Seq: 1, Source: "ssh", Mac: "11:22:33:44:55:66", LinkStatus: "up",
			IPAddresses: []model.PortIPAddress{{IP: "10.99.10.10", Prefix: 24, Source: "bond", Via: "bond0"}},
		},
		{
			Name: "ens3f1", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber,
			Seq: 2, Source: "ssh", Mac: "11:22:33:44:55:67", LinkStatus: "up",
			IPAddresses: []model.PortIPAddress{{IP: "10.99.10.10", Prefix: 24, Source: "bond", Via: "bond0"}},
		},
	}); err != nil {
		t.Fatalf("UpsertCollectedPorts srv: %v", err)
	}

	// Redfish 采集无 IP 时不应清空已有 IP
	if _, err := repo.UpsertCollectedPorts(srv.ID, []model.DevicePort{
		{
			Name: "ens3f0", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber,
			Seq: 1, Source: "redfish", Mac: "99:99:99:99:99:99", LinkStatus: "up",
		},
		{
			Name: "ens3f1", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber,
			Seq: 2, Source: "redfish", Mac: "11:22:33:44:55:67", LinkStatus: "up",
		},
	}); err != nil {
		t.Fatalf("UpsertCollectedPorts redfish: %v", err)
	}

	// 交换机端口
	if _, err := repo.UpsertCollectedPorts(sw.ID, []model.DevicePort{
		{
			Name: "Ten-GigabitEthernet1/0/1", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber,
			Seq: 1, Source: "ssh", LinkStatus: "up",
			IPAddresses: []model.PortIPAddress{{IP: "10.99.10.1", Prefix: 24, Source: "bond", Via: "Bridge-Aggregation1"}},
		},
	}); err != nil {
		t.Fatalf("UpsertCollectedPorts sw: %v", err)
	}

	// 写入聚合组（含大小写不敏感成员匹配）
	if err := repo.UpsertDeviceBonds(srv.ID, []model.DeviceBondGroup{
		{
			Name:        "bond0",
			Kind:        "bond",
			Mode:        "802.3ad",
			LinkStatus:  "up",
			SpeedMbps:   20000,
			IPAddresses: []model.PortIPAddress{{IP: "10.99.10.10", Prefix: 24, Source: "direct"}},
			Members:     []string{"ENS3F0", "ens3f1"},
			ActiveSlave: "ens3f0",
			Source:      "ssh",
		},
		{
			Name:       "bond-stale",
			Kind:       "bond",
			Mode:       "active-backup",
			LinkStatus: "down",
			Members:    []string{},
		},
	}); err != nil {
		t.Fatalf("UpsertDeviceBonds srv initial: %v", err)
	}

	// 二次 Upsert 去掉 bond-stale，验证旧聚合组被清理
	if err := repo.UpsertDeviceBonds(srv.ID, []model.DeviceBondGroup{
		{
			Name:        "bond0",
			Kind:        "bond",
			Mode:        "802.3ad",
			LinkStatus:  "up",
			SpeedMbps:   20000,
			IPAddresses: []model.PortIPAddress{{IP: "10.99.10.10", Prefix: 24, Source: "direct"}},
			Members:     []string{"ENS3F0", "ens3f1"},
			ActiveSlave: "ens3f0",
			Source:      "ssh",
		},
	}); err != nil {
		t.Fatalf("UpsertDeviceBonds srv second: %v", err)
	}

	if err := repo.UpsertDeviceBonds(sw.ID, []model.DeviceBondGroup{
		{
			Name:       "Bridge-Aggregation1",
			Kind:       "mlag",
			Mode:       "dynamic",
			MlagID:     "MLAG-1",
			LinkStatus: "up",
			SpeedMbps:  20000,
			Members:    []string{"Ten-GigabitEthernet1/0/1"},
			Source:     "ssh",
		},
	}); err != nil {
		t.Fatalf("UpsertDeviceBonds sw: %v", err)
	}

	bonds, err := repo.ListBondGroupsByDevice(srv.ID)
	if err != nil || len(bonds) != 1 || bonds[0].Name != "bond0" || len(bonds[0].Members) != 2 || len(bonds[0].IPAddresses) != 1 {
		t.Fatalf("unexpected ListBondGroupsByDevice result: %+v err=%v", bonds, err)
	}

	// 验证端口查询：手工 MAC 保留、IP 保留、BondGroup 关联成功
	srvPorts, err := repo.ListPortsByDevice(srv.ID)
	if err != nil {
		t.Fatalf("ListPortsByDevice srv: %v", err)
	}
	var ens0 *model.DevicePort
	for i := range srvPorts {
		if srvPorts[i].Name == "ens3f0" {
			ens0 = &srvPorts[i]
		}
	}
	if ens0 == nil {
		t.Fatalf("ens3f0 not found")
	}
	if ens0.Mac != "aa:bb:cc:dd:ee:01" {
		t.Fatalf("expected manual MAC preserved, got %q", ens0.Mac)
	}
	if len(ens0.IPAddresses) != 1 || ens0.IPAddresses[0].IP != "10.99.10.10" {
		t.Fatalf("expected ens3f0 IP preserved after redfish upsert, got %+v", ens0.IPAddresses)
	}
	if ens0.BondGroupID == nil || ens0.BondGroup == nil || ens0.BondGroup.Name != "bond0" || ens0.BondGroup.Mode != "802.3ad" {
		t.Fatalf("expected ens3f0 hydrated with bond0, got id=%v group=%+v", ens0.BondGroupID, ens0.BondGroup)
	}

	// 建立链路并验证 ListLinks & GetNetworkTopology 带出端口 IP 和 BondGroup，且拓扑 q 支持搜索聚合组名与端口 IP
	swPorts, err := repo.ListPortsByDevice(sw.ID)
	if err != nil {
		t.Fatalf("ListPortsByDevice sw: %v", err)
	}
	var swP *model.DevicePort
	for i := range swPorts {
		if swPorts[i].Name == "Ten-GigabitEthernet1/0/1" {
			swP = &swPorts[i]
		}
	}
	if swP == nil {
		t.Fatalf("switch port not found")
	}
	if _, err := repo.CreateLink(&model.PortLink{APortID: ens0.ID, BPortID: &swP.ID}); err != nil {
		t.Fatalf("CreateLink bond ports: %v", err)
	}

	linkRows, err := repo.ListLinks(LinkFilter{DeviceID: srv.ID})
	if err != nil || len(linkRows) != 1 {
		t.Fatalf("ListLinks failed: len=%d err=%v", len(linkRows), err)
	}
	lr := linkRows[0]
	if len(lr.APortIPs) != 1 || lr.APortIPs[0].IP != "10.99.10.10" ||
		lr.ABondGroup == nil || lr.ABondGroup.Name != "bond0" ||
		len(lr.BPortIPs) != 1 || lr.BPortIPs[0].IP != "10.99.10.1" ||
		lr.BBondGroup == nil || lr.BBondGroup.Name != "Bridge-Aggregation1" || lr.BBondGroup.MlagID != "MLAG-1" {
		t.Fatalf("unexpected LinkRow bond/IP fields: %+v", lr)
	}

	topoByBond, err := repo.GetNetworkTopology(NetworkTopologyFilter{Query: "Bridge-Aggregation1"})
	if err != nil || len(topoByBond.Links) != 1 {
		t.Fatalf("expected topology search by bond name to match 1 link, got len=%d err=%v", len(topoByBond.Links), err)
	}
	tl := topoByBond.Links[0]
	if tl.ABondGroup == nil || tl.ABondGroup.Name != "bond0" || tl.BBondGroup == nil || tl.BBondGroup.Name != "Bridge-Aggregation1" ||
		len(tl.APortIPs) != 1 || tl.APortIPs[0].IP != "10.99.10.10" {
		t.Fatalf("unexpected topology link bond/IP hydration: %+v", tl)
	}

	topoByIP, err := repo.GetNetworkTopology(NetworkTopologyFilter{Query: "10.99.10.10"})
	if err != nil || len(topoByIP.Links) != 1 {
		t.Fatalf("expected topology search by port IP to match 1 link, got len=%d err=%v", len(topoByIP.Links), err)
	}

	// 验证 SSH 采集空 IP 时会清空旧 IP
	if _, err := repo.UpsertCollectedPorts(srv.ID, []model.DevicePort{
		{Name: "ens3f0", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber, Seq: 1, Source: "ssh", LinkStatus: "up"},
		{Name: "ens3f1", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber, Seq: 2, Source: "ssh", LinkStatus: "up"},
	}); err != nil {
		t.Fatalf("UpsertCollectedPorts ssh clear IP: %v", err)
	}
	ens0Reloaded, err := repo.GetPort(ens0.ID)
	if err != nil {
		t.Fatalf("GetPort ens0: %v", err)
	}
	if len(ens0Reloaded.IPAddresses) != 0 {
		t.Fatalf("expected ssh empty IP list to clear old IPs, got %+v", ens0Reloaded.IPAddresses)
	}

	// 验证 BackfillDeviceBMCPort：仅传 IP（mac 为空）也应写入 ip_addrs_json
	changed, err := repo.BackfillDeviceBMCPort(srv.ID, "", 0, "", []model.PortIPAddress{
		{IP: "10.99.2.10", Prefix: 24, Source: "bmc"},
	})
	if err != nil || !changed {
		t.Fatalf("BackfillDeviceBMCPort IP-only failed: changed=%v err=%v", changed, err)
	}
	// 再补齐 MAC
	changed, err = repo.BackfillDeviceBMCPort(srv.ID, "de:ad:be:ef:00:01", 1000, "up", []model.PortIPAddress{
		{IP: "10.99.2.10", Prefix: 24, Source: "bmc"},
	})
	if err != nil || !changed {
		t.Fatalf("BackfillDeviceBMCPort MAC+IP failed: changed=%v err=%v", changed, err)
	}
	srvPortsAfter, err := repo.ListPortsByDevice(srv.ID)
	if err != nil {
		t.Fatalf("ListPortsByDevice after BMC backfill: %v", err)
	}
	var bmcPort *model.DevicePort
	for i := range srvPortsAfter {
		if srvPortsAfter[i].Name == "BMC" {
			bmcPort = &srvPortsAfter[i]
		}
	}
	if bmcPort == nil || bmcPort.Mac != "de:ad:be:ef:00:01" || len(bmcPort.IPAddresses) != 1 || bmcPort.IPAddresses[0].IP != "10.99.2.10" {
		t.Fatalf("unexpected BMC port after backfill: %+v", bmcPort)
	}

	// 手工锁定 BMC MAC 后，BackfillDeviceBMCPort 应保留手工 MAC 但仍可更新 IP
	if _, err := repo.db.Exec(`UPDATE device_ports SET source = 'manual', mac = 'aa:aa:aa:aa:aa:aa' WHERE id = ?`, bmcPort.ID); err != nil {
		t.Fatalf("lock manual BMC MAC: %v", err)
	}
	changed, err = repo.BackfillDeviceBMCPort(srv.ID, "ff:ff:ff:ff:ff:ff", 1000, "up", []model.PortIPAddress{
		{IP: "10.99.2.11", Prefix: 24, Source: "bmc"},
	})
	if err != nil || !changed {
		t.Fatalf("BackfillDeviceBMCPort with manual MAC + new IP failed: changed=%v err=%v", changed, err)
	}
	bmcLocked, err := repo.GetPort(bmcPort.ID)
	if err != nil {
		t.Fatalf("GetPort bmcLocked: %v", err)
	}
	if bmcLocked.Mac != "aa:aa:aa:aa:aa:aa" || len(bmcLocked.IPAddresses) != 1 || bmcLocked.IPAddresses[0].IP != "10.99.2.11" {
		t.Fatalf("expected manual BMC MAC preserved and IP updated, got %+v", bmcLocked)
	}
}

func TestRemountClearsOriginAndSearchScopesOriginToUnmounted(t *testing.T) {
	repo := setupMountPowerBondRepo(t)

	rowA, err := repo.CreateRoomRow("OrigRowA", 95, 1, 42, "cold", "up", "back", "OA")
	if err != nil {
		t.Fatalf("CreateRoomRow A: %v", err)
	}
	rowB, err := repo.CreateRoomRow("OrigRowB", 96, 1, 42, "cold", "up", "back", "OB")
	if err != nil {
		t.Fatalf("CreateRoomRow B: %v", err)
	}
	racksA, _ := repo.ListRacksByRowID(rowA.ID)
	racksB, _ := repo.ListRacksByRowID(rowB.ID)
	rackA, rackB := racksA[0], racksB[0]

	dev, err := repo.CreateDevice(&model.Device{
		RackID: rackA.ID, StartU: 3, UHeight: 2, Type: model.DeviceTypeServer, Name: "OriginCheck-Srv",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice: %v", err)
	}
	if _, err := repo.UnmountDevice(dev.ID, "临时下架检查", true); err != nil {
		t.Fatalf("UnmountDevice: %v", err)
	}
	if _, err := repo.MountDevice(dev.ID, rackB.ID, 8, 2); err != nil {
		t.Fatalf("MountDevice to rackB: %v", err)
	}

	got, err := repo.GetDeviceByID(dev.ID)
	if err != nil {
		t.Fatalf("GetDeviceByID: %v", err)
	}
	if got.OriginRackID != nil || got.OriginRackCode != "" || got.OriginRowName != "" || got.OriginStartU != 0 {
		t.Fatalf("expected origin_* cleared after MountDevice, got %+v", got)
	}

	// 即使历史数据里残留了 origin_rack_code，SearchDevices 对在架设备也不应按 origin_* 误匹配
	if _, err := repo.db.Exec(`UPDATE devices SET origin_rack_code = ?, origin_row_name = ?, unmount_note = '历史备注' WHERE id = ?`, rackA.Code, rowA.Name, dev.ID); err != nil {
		t.Fatalf("seed stale origin fields: %v", err)
	}
	hits, err := repo.SearchDevices(rackA.Code)
	if err != nil {
		t.Fatalf("SearchDevices(rackA.Code): %v", err)
	}
	for _, h := range hits {
		if h.ID == dev.ID {
			t.Fatalf("mounted device should not match stale origin_rack_code %q", rackA.Code)
		}
	}
	noteHits, err := repo.SearchDevices("历史备注")
	if err != nil {
		t.Fatalf("SearchDevices(历史备注): %v", err)
	}
	for _, h := range noteHits {
		if h.ID == dev.ID {
			t.Fatalf("mounted device should not match stale unmount_note")
		}
	}
}
