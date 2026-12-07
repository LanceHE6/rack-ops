package collector

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

func TestCollectDeviceDoesNotOverwritePorts(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/redfish/v1/Systems":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Systems/1"}]}`))
		case "/redfish/v1/Systems/1":
			_, _ = w.Write([]byte(`{
				"PowerState":"On",
				"Status":{"Health":"OK"},
				"ProcessorSummary":{"Count":2,"Model":"Mock Xeon"},
				"MemorySummary":{"TotalSystemMemoryGiB":256},
				"BiosVersion":"1.2.3"
			}`))
		case "/redfish/v1/Chassis/1/Thermal":
			_, _ = w.Write([]byte(`{"Temperatures":[{"Name":"Inlet Temp","ReadingCelsius":24.5,"Status":{"Health":"OK"}}]}`))
		case "/redfish/v1/Systems/1/NetworkAdapters":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Systems/1/NetworkAdapters/1"}]}`))
		case "/redfish/v1/Systems/1/NetworkAdapters/1":
			_, _ = w.Write([]byte(`{"Model":"MockNIC","Ports":{"@odata.id":"/redfish/v1/Systems/1/NetworkAdapters/1/Ports"}}`))
		case "/redfish/v1/Systems/1/NetworkAdapters/1/Ports":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Systems/1/NetworkAdapters/1/Ports/1"}]}`))
		case "/redfish/v1/Systems/1/NetworkAdapters/1/Ports/1":
			_, _ = w.Write([]byte(`{"Name":"eth0","CurrentSpeedGbps":10,"MediaType":"Fiber","LinkStatus":"Down","AssociatedNetworkAddresses":["aa:bb:cc:dd:ee:ff"]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatalf("parse url failed: %v", err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatalf("parse port failed: %v", err)
	}

	dbPath := filepath.Join(t.TempDir(), "collector_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := repository.NewRepository(database, make([]byte, 32))
	rows, err := repo.ListRoomRows()
	if err != nil || len(rows) == 0 || len(rows[0].Racks) == 0 {
		t.Fatalf("ListRoomRows failed: %v", err)
	}
	rack := rows[0].Racks[0]

	created, err := repo.CreateDevice(&model.Device{
		RackID:  rack.ID,
		StartU:  1,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "Test-Server-01",
		BmcIP:   u.Hostname(),
	}, &model.DeviceCredential{
		BmcProtocol: "redfish",
		BmcPort:     port,
		BmcUser:     "admin",
		BmcPasswordEnc: "secret",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	// Manually create a port that would conflict by name with Redfish eth0
	manualPort, err := repo.CreatePort(&model.DevicePort{
		DeviceID:   created.ID,
		Name:       "eth0",
		Kind:       model.PortKindRJ45,
		SpeedMbps:  1000,
		Media:      model.PortMediaCopper,
		Source:     "manual",
		Mac:        "11:22:33:44:55:66",
		LinkStatus: "up",
		Seq:        1,
	})
	if err != nil {
		t.Fatalf("CreatePort failed: %v", err)
	}

	engine := NewEngine(repo, 300)
	if err := engine.CollectDevice(created.ID); err != nil {
		t.Fatalf("CollectDevice failed: %v", err)
	}

	// Verify telemetry WAS updated
	gotDev, err := repo.GetDeviceByID(created.ID)
	if err != nil {
		t.Fatalf("GetDeviceByID failed: %v", err)
	}
	if gotDev.Telemetry == nil || gotDev.Telemetry.OnlineStatus != "online" || gotDev.Telemetry.CPUModel != "Mock Xeon" {
		t.Fatalf("expected telemetry to be updated, got %+v", gotDev.Telemetry)
	}

	// Verify ports were NOT touched or added
	ports, err := repo.ListPortsByDevice(created.ID)
	if err != nil {
		t.Fatalf("ListDevicePorts failed: %v", err)
	}
	if len(ports) != 2 {
		t.Fatalf("expected 2 ports (BMC + manual eth0), got %d", len(ports))
	}
	p := ports[1]
	if p.ID != manualPort.ID || p.LinkStatus != "up" || p.SpeedMbps != 1000 || p.Kind != model.PortKindRJ45 || p.Mac != "11:22:33:44:55:66" {
		t.Fatalf("manual port was unexpectedly modified: %+v", fmt.Sprintf("%+v", p))
	}
}

func TestCollectDeviceAndSyncDevicePortsBackfillBMCMAC(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/redfish/v1/Systems":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Systems/1"}]}`))
		case "/redfish/v1/Systems/1":
			_, _ = w.Write([]byte(`{"PowerState":"On","Status":{"Health":"OK"}}`))
		case "/redfish/v1/Managers":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Managers/1"}]}`))
		case "/redfish/v1/Managers/1":
			_, _ = w.Write([]byte(`{"EthernetInterfaces":{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces"}}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces/1"}]}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces/1":
			_, _ = w.Write([]byte(`{"MACAddress":"AA:BB:CC:11:22:33","SpeedMbps":1000,"LinkStatus":"LinkUp","IPv4Addresses":[{"Address":"127.0.0.1"}]}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	port, _ := strconv.Atoi(u.Port())

	dbPath := filepath.Join(t.TempDir(), "bmc_mac_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := repository.NewRepository(database, make([]byte, 32))
	rows, _ := repo.ListRoomRows()
	rack := rows[0].Racks[0]

	created, err := repo.CreateDevice(&model.Device{
		RackID:  rack.ID,
		StartU:  1,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "BMC-Srv-01",
		BmcIP:   u.Hostname(),
	}, &model.DeviceCredential{
		BmcProtocol:    "redfish",
		BmcPort:        port,
		BmcUser:         "admin",
		BmcPasswordMask: "secret",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}
	manualPort, err := repo.CreatePort(&model.DevicePort{
		DeviceID:   created.ID,
		Name:       "eth0",
		Kind:       model.PortKindRJ45,
		SpeedMbps:  1000,
		Media:      model.PortMediaCopper,
		Source:     "manual",
		Mac:        "11:22:33:44:55:66",
		LinkStatus: "up",
		Seq:        1,
	})
	if err != nil {
		t.Fatalf("CreatePort failed: %v", err)
	}

	sumBefore, err := repo.GetPortReadinessSummary()
	if err != nil {
		t.Fatalf("GetPortReadinessSummary before: %v", err)
	}
	if sumBefore.MissingBMCMacHosts != 1 {
		t.Fatalf("expected MissingBMCMacHosts=1, got %+v", sumBefore)
	}

	engine := NewEngine(repo, 300)
	if err := engine.CollectDevice(created.ID); err != nil {
		t.Fatalf("CollectDevice failed: %v", err)
	}

	ports, err := repo.ListPortsByDevice(created.ID)
	if err != nil {
		t.Fatalf("ListPortsByDevice failed: %v", err)
	}
	if len(ports) != 2 {
		t.Fatalf("expected 2 ports, got %d", len(ports))
	}
	if ports[0].Slot != "BMC" || ports[0].Mac != "aa:bb:cc:11:22:33" || ports[0].LinkStatus != "up" {
		t.Fatalf("expected BMC MAC backfilled, got %+v", ports[0])
	}
	if ports[1].ID != manualPort.ID || ports[1].Mac != "11:22:33:44:55:66" {
		t.Fatalf("manual port unexpectedly changed: %+v", ports[1])
	}

	sumAfter, err := repo.GetPortReadinessSummary()
	if err != nil {
		t.Fatalf("GetPortReadinessSummary after: %v", err)
	}
	if sumAfter.MissingBMCMacHosts != 0 {
		t.Fatalf("expected MissingBMCMacHosts=0 after backfill, got %+v", sumAfter)
	}

	syncRes := engine.SyncDevicePorts([]int64{created.ID})
	if len(syncRes) != 1 || !syncRes[0].BMCSynced || syncRes[0].BMCMAC != "aa:bb:cc:11:22:33" || syncRes[0].Error != "" {
		t.Fatalf("unexpected SyncDevicePorts result: %+v", syncRes)
	}
}

func TestSyncDevicePortsInspurRedfish(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/redfish/v1/Systems":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Systems/1"}]}`))
		case "/redfish/v1/Chassis":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":""}]}`))
		case "/redfish/v1/Chassis/1/NetworkAdapters":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard0"},{"@odata.id":"/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard1"}]}`))
		case "/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard0":
			_, _ = w.Write([]byte(`{"Id":"outboardPCIeCard0","Model":"Ethernet Connection X722 for 1GbE","Oem":{"CardModel":"2*10GE","NetworkPorts":[{"@odata.id":"/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard0/NetworkPorts/1"},{"@odata.id":"/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard0/NetworkPorts/2"}]}}`))
		case "/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard0/NetworkPorts/1":
			_, _ = w.Write([]byte(`{"Id":1,"Name":1,"PhysicalPortNumber":1,"LinkStatus":"Down","AssociatedNetworkAddresses":[{"address":"B4:05:5D:76:72:91"}],"Oem":{"Inspur":{"PortType":"OpticalPort"}}}`))
		case "/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard0/NetworkPorts/2":
			_, _ = w.Write([]byte(`{"Id":2,"Name":2,"PhysicalPortNumber":2,"LinkStatus":"Up","AssociatedNetworkAddresses":[{"address":"B4:05:5D:76:72:92"}],"Oem":{"Inspur":{"PortType":"OpticalPort"}}}`))
		case "/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard1":
			_, _ = w.Write([]byte(`{"Id":"outboardPCIeCard1","Model":"0x15B3","Oem":{"CardModel":"2*10GE","NetworkPorts":[{"@odata.id":"/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard1/NetworkPorts/1"}]}}`))
		case "/redfish/v1/Chassis/1/NetworkAdapters/outboardPCIeCard1/NetworkPorts/1":
			_, _ = w.Write([]byte(`{"Id":1,"Name":1,"PhysicalPortNumber":1,"LinkStatus":"Down","AssociatedNetworkAddresses":[{"address":"B8:59:9F:24:FF:18"}],"Oem":{"Inspur":{"PortType":"OpticalPort"}}}`))
		case "/redfish/v1/Managers":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Managers/1"}]}`))
		case "/redfish/v1/Managers/1":
			_, _ = w.Write([]byte(`{"EthernetInterfaces":{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces"}}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces/1"}]}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces/1":
			_, _ = w.Write([]byte(`{"MACAddress":"B4:05:5D:76:72:8F","SpeedMbps":1000,"LinkStatus":"Up"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	dbPath := filepath.Join(t.TempDir(), "inspur_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := repository.NewRepository(database, make([]byte, 32))
	rows, _ := repo.ListRoomRows()
	rack := rows[0].Racks[0]
	created, err := repo.CreateDevice(&model.Device{
		RackID:  rack.ID,
		StartU:  1,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "Inspur-M6",
		BmcIP:   u.Hostname(),
	}, &model.DeviceCredential{
		BmcProtocol:    "redfish",
		BmcPort:        port,
		BmcUser:         "admin",
		BmcPasswordMask: "secret",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	engine := NewEngine(repo, 300)
	res := engine.SyncDevicePorts([]int64{created.ID})
	if len(res) != 1 || res[0].Source != "redfish" || res[0].Synced != 3 || !res[0].BMCSynced {
		t.Fatalf("unexpected SyncDevicePorts result: %+v", res)
	}
	ports, err := repo.ListPortsByDevice(created.ID)
	if err != nil {
		t.Fatalf("ListPortsByDevice failed: %v", err)
	}
	if len(ports) != 4 {
		t.Fatalf("expected 4 ports (3 NIC + 1 BMC), got %d: %+v", len(ports), ports)
	}
	byName := map[string]model.DevicePort{}
	for _, p := range ports {
		byName[p.Name] = p
	}
	if p, ok := byName["NIC0-P1"]; !ok || p.Mac != "b4:05:5d:76:72:91" || p.Media != model.PortMediaFiber || p.SpeedMbps != 10000 {
		t.Fatalf("unexpected NIC0-P1: %+v", p)
	}
	if p, ok := byName["NIC1-P1"]; !ok || p.Mac != "b8:59:9f:24:ff:18" || p.Kind != model.PortKindSFPPlus {
		t.Fatalf("unexpected NIC1-P1: %+v", p)
	}
}

func TestMergeDualSPPortsAndResolveCreds(t *testing.T) {
	portsA := []model.DevicePort{
		{Name: "dcport0", Mac: "00:b3:42:01:00:01"},
		{Name: "eth_1_0_0", Mac: "00:b3:42:01:00:02"},
		{Name: "eth_1_2_1", Mac: "00:b3:42:01:00:03"},
		{Name: "inner0", Mac: "00:b3:42:01:00:04"},
	}
	portsB := []model.DevicePort{
		{Name: "dcport0", Mac: "00:b3:42:02:00:01"},
		{Name: "eth_1_0_0", Mac: "00:b3:42:02:00:02"},
		{Name: "eth_1_2_1", Mac: "00:b3:42:02:00:03"},
		{Name: "inner0", Mac: "00:b3:42:02:00:04"},
		// 与 SP-A 同 MAC 的镜像口应去重跳过
		{Name: "eth_1_0_0_dup", Mac: "00:b3:42:01:00:02"},
	}
	merged := mergeDualSPPorts(portsA, portsB)
	if len(merged) != 8 {
		t.Fatalf("expected 8 unique dual-SP ports, got %d: %+v", len(merged), merged)
	}
	names := map[string]bool{}
	for _, p := range merged {
		names[p.Name] = true
	}
	for _, want := range []string{"dcport0", "eth_1_0_0", "eth_1_2_1", "inner0", "sp2_dcport0", "eth_2_0_0", "eth_2_2_1", "sp2_inner0"} {
		if !names[want] {
			t.Fatalf("missing merged port %q in %v", want, names)
		}
	}

	cred := &model.DeviceCredential{TerminalProtocol: "ssh", SSHPort: 22, SSHUser: "root"}
	p2, u2, _, s2 := cred.ResolveSSHCreds("sp2", "spaPass", "")
	if p2 != 22 || u2 != "root" || s2 != "spaPass" {
		t.Fatalf("expected SP-B inheritance fallback, got port=%d user=%q sec=%q", p2, u2, s2)
	}
}
