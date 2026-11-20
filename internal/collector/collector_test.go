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
	if len(ports) != 1 {
		t.Fatalf("expected 1 port, got %d", len(ports))
	}
	p := ports[0]
	if p.ID != manualPort.ID || p.LinkStatus != "up" || p.SpeedMbps != 1000 || p.Kind != model.PortKindRJ45 || p.Mac != "11:22:33:44:55:66" {
		t.Fatalf("manual port was unexpectedly modified: %+v", fmt.Sprintf("%+v", p))
	}
}
