package collector

import (
	"crypto/tls"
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

func TestParseRedfishPowerBodyInspur(t *testing.T) {
	body := []byte(`{
		"PowerControl": [
			{
				"MemberId": "0",
				"Name": "System Power Control",
				"PowerConsumedWatts": "312.5",
				"PowerCapacityWatts": 1600,
				"PowerMetrics": {
					"AverageConsumedWatts": "298",
					"MaxConsumedWatts": 410
				}
			}
		],
		"PowerSupplies": [
			{
				"MemberId": "0",
				"Name": "PSU1",
				"Model": "PS-2801-12L",
				"SerialNumber": "SN0001",
				"PowerInputWatts": "165",
				"LastPowerOutputWatts": 150,
				"PowerCapacityWatts": 800,
				"Status": {"Health": "OK", "State": "Enabled"}
			},
			{
				"MemberId": "1",
				"Name": "PSU2",
				"Model": "PS-2801-12L",
				"SerialNumber": "SN0002",
				"PowerInputWatts": 147.5,
				"PowerOutputWatts": "138",
				"PowerCapacityWatts": "800W",
				"Status": {"Health": "Warning", "State": "StandbySpare"}
			}
		]
	}`)

	tel := &model.DeviceTelemetry{}
	if !parseRedfishPowerBody(body, tel) {
		t.Fatalf("expected parseRedfishPowerBody to succeed")
	}
	if tel.PowerWatts == nil || *tel.PowerWatts != 312.5 {
		t.Fatalf("expected PowerWatts=312.5, got %v", tel.PowerWatts)
	}
	if tel.PowerAvgWatts == nil || *tel.PowerAvgWatts != 298 {
		t.Fatalf("expected PowerAvgWatts=298, got %v", tel.PowerAvgWatts)
	}
	if tel.PowerPeakWatts == nil || *tel.PowerPeakWatts != 410 {
		t.Fatalf("expected PowerPeakWatts=410, got %v", tel.PowerPeakWatts)
	}
	if tel.PowerCapacityWatts == nil || *tel.PowerCapacityWatts != 1600 {
		t.Fatalf("expected PowerCapacityWatts=1600, got %v", tel.PowerCapacityWatts)
	}
	if len(tel.PowerSupplies) != 2 {
		t.Fatalf("expected 2 PSUs, got %d", len(tel.PowerSupplies))
	}
	ps0, ps1 := tel.PowerSupplies[0], tel.PowerSupplies[1]
	if ps0.Name != "PSU1" || ps0.Model != "PS-2801-12L" || ps0.Serial != "SN0001" ||
		ps0.InputWatts == nil || *ps0.InputWatts != 165 ||
		ps0.OutputWatts == nil || *ps0.OutputWatts != 150 ||
		ps0.CapacityWatts == nil || *ps0.CapacityWatts != 800 ||
		ps0.Health != "ok" || ps0.State != "enabled" {
		t.Fatalf("unexpected PSU[0]: %+v", ps0)
	}
	if ps1.Health != "warning" || ps1.State != "standby" || ps1.CapacityWatts == nil || *ps1.CapacityWatts != 800 {
		t.Fatalf("unexpected PSU[1]: %+v", ps1)
	}
}

func TestParseRedfishPowerBodyXFusionHuaweiOEM(t *testing.T) {
	body := []byte(`{
		"PowerControl": [
			{
				"MemberId": "0",
				"PowerConsumedWatts": null,
				"PowerMetrics": {
					"AverageConsumedWatts": 220,
					"MaxConsumedWatts": 350
				},
				"Oem": {
					"Huawei": {
						"PowerConsumedWatts": 245,
						"PowerCapacityWatts": 2000
					}
				}
			}
		],
		"PowerSupplies": [
			{
				"MemberId": "0",
				"Model": "PAC1000S12-BG",
				"SerialNumber": "HW-PSU-1",
				"PowerInputWatts": null,
				"Oem": {
					"Huawei": {
						"PowerInputWatts": 125
					}
				},
				"PowerCapacityWatts": 1000,
				"Status": {"HealthRollup": "OK", "State": "Enabled"}
			}
		]
	}`)

	tel := &model.DeviceTelemetry{}
	if !parseRedfishPowerBody(body, tel) {
		t.Fatalf("expected parseRedfishPowerBody to succeed")
	}
	if tel.PowerWatts == nil || *tel.PowerWatts != 245 {
		t.Fatalf("expected OEM Huawei PowerWatts=245, got %v", tel.PowerWatts)
	}
	if tel.PowerCapacityWatts == nil || *tel.PowerCapacityWatts != 2000 {
		t.Fatalf("expected PowerCapacityWatts=2000, got %v", tel.PowerCapacityWatts)
	}
	if len(tel.PowerSupplies) != 1 || tel.PowerSupplies[0].InputWatts == nil || *tel.PowerSupplies[0].InputWatts != 125 || tel.PowerSupplies[0].Health != "ok" {
		t.Fatalf("unexpected Huawei PSU: %+v", tel.PowerSupplies)
	}
}

func TestParseRedfishPowerBodyH3CNetrixHygonFallbacksAndAbsentFilter(t *testing.T) {
	// PowerConsumedWatts 为 0 / N/A / 负数时，回退累加非 Absent PSU 的 InputWatts；Absent PSU 被排除
	bodyInputFallback := []byte(`{
		"PowerControl": [
			{
				"PowerConsumedWatts": 0,
				"PowerCapacityWatts": "N/A",
				"PowerMetrics": {
					"AverageConsumedWatts": -10,
					"MaxConsumedWatts": "N/A"
				}
			}
		],
		"PowerSupplies": [
			{
				"Id": "PS1",
				"PowerInputWatts": 140.5,
				"PowerOutputWatts": 130,
				"PowerCapacityWatts": 750,
				"Status": {"Health": "OK", "State": "Enabled"}
			},
			{
				"Id": "PS2",
				"PowerInputWatts": 139.5,
				"PowerOutputWatts": 128,
				"PowerCapacityWatts": 750,
				"Status": {"Health": "OK", "State": "Enabled"}
			},
			{
				"Id": "PS3",
				"PowerInputWatts": 999,
				"PowerCapacityWatts": 750,
				"Status": {"Health": "Critical", "State": "Absent"}
			}
		]
	}`)

	tel1 := &model.DeviceTelemetry{}
	if !parseRedfishPowerBody(bodyInputFallback, tel1) {
		t.Fatalf("expected input fallback parse success")
	}
	if tel1.PowerWatts == nil || *tel1.PowerWatts != 280 {
		t.Fatalf("expected PowerWatts=280 (absent PSU ignored), got %v", tel1.PowerWatts)
	}
	if tel1.PowerCapacityWatts == nil || *tel1.PowerCapacityWatts != 1500 {
		t.Fatalf("expected PowerCapacityWatts=1500 (absent PSU ignored), got %v", tel1.PowerCapacityWatts)
	}
	if tel1.PowerAvgWatts != nil || tel1.PowerPeakWatts != nil {
		t.Fatalf("expected negative/N/A metrics ignored, got avg=%v peak=%v", tel1.PowerAvgWatts, tel1.PowerPeakWatts)
	}

	// InputWatts 缺失时回退累加非 Absent PSU 的 OutputWatts
	bodyOutputFallback := []byte(`{
		"PowerSupplies": [
			{
				"Name": "PowerSupply1",
				"LastPowerOutputWatts": 115,
				"PowerCapacityWatts": 550,
				"Status": {"Health": "OK", "State": "Enabled"}
			},
			{
				"Name": "PowerSupply2",
				"LastPowerOutputWatts": 110,
				"PowerCapacityWatts": 550,
				"Status": {"Health": "OK", "State": "Enabled"}
			},
			{
				"Name": "PowerSupply3",
				"LastPowerOutputWatts": 500,
				"Status": {"Health": "OK", "State": "Absent"}
			}
		]
	}`)
	tel2 := &model.DeviceTelemetry{}
	if !parseRedfishPowerBody(bodyOutputFallback, tel2) {
		t.Fatalf("expected output fallback parse success")
	}
	if tel2.PowerWatts == nil || *tel2.PowerWatts != 225 {
		t.Fatalf("expected PowerWatts=225 from OutputWatts sum, got %v", tel2.PowerWatts)
	}
	if tel2.PowerCapacityWatts == nil || *tel2.PowerCapacityWatts != 1100 {
		t.Fatalf("expected PowerCapacityWatts=1100, got %v", tel2.PowerCapacityWatts)
	}

	// Oem.Public 厂商兜底
	bodyPublicOEM := []byte(`{
		"PowerControl": [
			{
				"Oem": {
					"Public": {
						"PowerConsumedWatts": 188
					}
				}
			}
		]
	}`)
	tel3 := &model.DeviceTelemetry{}
	if !parseRedfishPowerBody(bodyPublicOEM, tel3) || tel3.PowerWatts == nil || *tel3.PowerWatts != 188 {
		t.Fatalf("expected Oem.Public PowerWatts=188, got %+v", tel3)
	}
}

func TestCollectRedfishPowerSubsystemAndFallbackChassis(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/redfish/v1/Chassis":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Chassis/Self"}]}`))
		case "/redfish/v1/Chassis/Self/PowerSubsystem":
			_, _ = w.Write([]byte(`{
				"CapacityWatts": 2400,
				"PowerSupplies": {"@odata.id": "/redfish/v1/Chassis/Self/PowerSubsystem/PowerSupplies"}
			}`))
		case "/redfish/v1/Chassis/Self/PowerSubsystem/PowerSupplies":
			_, _ = w.Write([]byte(`{
				"Members": [
					{"@odata.id": "/redfish/v1/Chassis/Self/PowerSubsystem/PowerSupplies/PSU1"},
					{"@odata.id": "/redfish/v1/Chassis/Self/PowerSubsystem/PowerSupplies/PSU2"}
				]
			}`))
		case "/redfish/v1/Chassis/Self/PowerSubsystem/PowerSupplies/PSU1":
			_, _ = w.Write([]byte(`{
				"Id": "PSU1",
				"Name": "Power Supply 1",
				"Model": "G1200W",
				"SerialNumber": "SUB-001",
				"CapacityWatts": 1200,
				"InputPowerWatts": {"Reading": 210.5},
				"OutputPowerWatts": {"Reading": 195.0},
				"Status": {"Health": "OK", "State": "Enabled"}
			}`))
		case "/redfish/v1/Chassis/Self/PowerSubsystem/PowerSupplies/PSU2":
			_, _ = w.Write([]byte(`{
				"Id": "PSU2",
				"Name": "Power Supply 2",
				"Model": "G1200W",
				"SerialNumber": "SUB-002",
				"CapacityWatts": 1200,
				"InputPowerWatts": {"Reading": 205.5},
				"OutputPowerWatts": {"Reading": 190.0},
				"Status": {"Health": "OK", "State": "Enabled"}
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := &http.Client{
		Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},
	}
	baseURL := srv.URL + "/redfish/v1"
	tel := &model.DeviceTelemetry{}
	collectRedfishPower(client, baseURL, "", "admin", "pass", tel)

	if tel.PowerWatts == nil || *tel.PowerWatts != 416 {
		t.Fatalf("expected PowerWatts=416 from PowerSubsystem PSU input sum, got %v", tel.PowerWatts)
	}
	if tel.PowerCapacityWatts == nil || *tel.PowerCapacityWatts != 2400 {
		t.Fatalf("expected PowerCapacityWatts=2400, got %v", tel.PowerCapacityWatts)
	}
	if len(tel.PowerSupplies) != 2 {
		t.Fatalf("expected 2 PowerSubsystem PSUs, got %d", len(tel.PowerSupplies))
	}
	if tel.PowerSupplies[0].Serial != "SUB-001" || tel.PowerSupplies[0].OutputWatts == nil || *tel.PowerSupplies[0].OutputWatts != 195 {
		t.Fatalf("unexpected PowerSubsystem PSU[0]: %+v", tel.PowerSupplies[0])
	}
}

func TestReadRedfishBMCMACExtractsIPv4AndStaticFallback(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/redfish/v1/Managers":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Managers/1"}]}`))
		case "/redfish/v1/Managers/1":
			_, _ = w.Write([]byte(`{"EthernetInterfaces":{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces"}}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces":
			_, _ = w.Write([]byte(`{"Members":[
				{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces/1"},
				{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces/2"}
			]}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces/1":
			_, _ = w.Write([]byte(`{
				"MACAddress": "11:22:33:44:55:66",
				"SpeedMbps": 1000,
				"LinkStatus": "LinkDown",
				"IPv4Addresses": [{"Address": "10.0.0.50", "SubnetMask": "255.255.255.0"}]
			}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces/2":
			_, _ = w.Write([]byte(`{
				"MACAddress": "",
				"SpeedMbps": 1000,
				"LinkStatus": "LinkUp",
				"IPv4Addresses": [],
				"IPv4StaticAddresses": [{"Address": "172.20.3.15", "SubnetMask": "255.255.255.0"}]
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := &http.Client{
		Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},
	}
	baseURL := srv.URL + "/redfish/v1"

	// 命中第二个接口（无 MAC 但有 IPv4StaticAddresses）
	infoNoMAC := readRedfishBMCMAC(client, baseURL, "172.20.3.15", "admin", "pass")
	if infoNoMAC.Mac != "" || infoNoMAC.LinkStatus != "up" {
		t.Fatalf("unexpected infoNoMAC: %+v", infoNoMAC)
	}
	if len(infoNoMAC.IPAddresses) != 1 ||
		infoNoMAC.IPAddresses[0].IP != "172.20.3.15" ||
		infoNoMAC.IPAddresses[0].Prefix != 24 ||
		infoNoMAC.IPAddresses[0].Source != "bmc" {
		t.Fatalf("unexpected BMC IPAddresses: %+v", infoNoMAC.IPAddresses)
	}

	// 命中第一个接口（有 MAC 与 IPv4Addresses）
	infoWithMAC := readRedfishBMCMAC(client, baseURL, "10.0.0.50", "admin", "pass")
	if infoWithMAC.Mac != "11:22:33:44:55:66" || len(infoWithMAC.IPAddresses) != 1 || infoWithMAC.IPAddresses[0].IP != "10.0.0.50" || infoWithMAC.IPAddresses[0].Prefix != 24 {
		t.Fatalf("unexpected infoWithMAC: %+v", infoWithMAC)
	}
}

func TestCollectDeviceRedfishPowerAndSkipUnmounted(t *testing.T) {
	var hitCount int
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hitCount++
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/redfish/v1/Systems":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Systems/1"}]}`))
		case "/redfish/v1/Systems/1":
			_, _ = w.Write([]byte(`{"PowerState":"On","Status":{"Health":"OK"}}`))
		case "/redfish/v1/Chassis/1/Power":
			_, _ = w.Write([]byte(`{
				"PowerControl": [{"PowerConsumedWatts": 275, "PowerCapacityWatts": 1600, "PowerMetrics": {"AverageConsumedWatts": 260, "MaxConsumedWatts": 320}}],
				"PowerSupplies": [{"Name": "PSU1", "Model": "P800", "SerialNumber": "S1", "PowerInputWatts": 140, "PowerOutputWatts": 132, "PowerCapacityWatts": 800, "Status": {"Health": "OK", "State": "Enabled"}}]
			}`))
		case "/redfish/v1/Managers":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Managers/1"}]}`))
		case "/redfish/v1/Managers/1":
			_, _ = w.Write([]byte(`{"EthernetInterfaces":{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces"}}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces":
			_, _ = w.Write([]byte(`{"Members":[{"@odata.id":"/redfish/v1/Managers/1/EthernetInterfaces/1"}]}`))
		case "/redfish/v1/Managers/1/EthernetInterfaces/1":
			_, _ = w.Write([]byte(`{
				"MACAddress": "AA:BB:CC:DD:EE:11",
				"SpeedMbps": 1000,
				"LinkStatus": "Up",
				"IPv4Addresses": [{"Address": "172.20.3.21", "SubnetMask": "255.255.255.0"}]
			}`))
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

	dbPath := filepath.Join(t.TempDir(), "power_unmounted_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB: %v", err)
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
		Name:    "Power-Srv-01",
		BmcIP:   u.Hostname(),
	}, &model.DeviceCredential{
		BmcProtocol:     "redfish",
		BmcPort:         port,
		BmcUser:         "admin",
		BmcPasswordMask: "secret",
	})
	if err != nil {
		t.Fatalf("CreateDevice: %v", err)
	}

	engine := NewEngine(repo, 300)
	if err := engine.CollectDevice(created.ID); err != nil {
		t.Fatalf("CollectDevice: %v", err)
	}
	got, err := repo.GetDeviceByID(created.ID)
	if err != nil {
		t.Fatalf("GetDeviceByID: %v", err)
	}
	if got.Telemetry == nil || got.Telemetry.PowerWatts == nil || *got.Telemetry.PowerWatts != 275 ||
		got.Telemetry.PowerAvgWatts == nil || *got.Telemetry.PowerAvgWatts != 260 ||
		got.Telemetry.PowerPeakWatts == nil || *got.Telemetry.PowerPeakWatts != 320 ||
		got.Telemetry.PowerCapacityWatts == nil || *got.Telemetry.PowerCapacityWatts != 1600 ||
		len(got.Telemetry.PowerSupplies) != 1 {
		t.Fatalf("unexpected persisted power telemetry: %+v", got.Telemetry)
	}
	ports, err := repo.ListPortsByDevice(created.ID)
	if err != nil || len(ports) == 0 {
		t.Fatalf("ListPortsByDevice: err=%v ports=%+v", err, ports)
	}
	if !hasPortIP(ports[0].IPAddresses, "172.20.3.21", 24, "bmc", "") {
		t.Fatalf("expected BMC IP persisted on BMC port, got %+v", ports[0].IPAddresses)
	}

	// 下架后应跳过 CollectDevice 与 SyncDevicePorts（不再访问 Redfish）
	if _, err := repo.UnmountDevice(created.ID, "测试下架", true); err != nil {
		t.Fatalf("UnmountDevice: %v", err)
	}
	hitsBefore := hitCount
	if err := engine.CollectDevice(created.ID); err != nil {
		t.Fatalf("CollectDevice on unmounted device should return nil, got %v", err)
	}
	if hitCount != hitsBefore {
		t.Fatalf("expected CollectDevice to skip unmounted device, hits %d -> %d", hitsBefore, hitCount)
	}

	syncRes := engine.SyncDevicePorts([]int64{created.ID})
	if len(syncRes) != 1 || syncRes[0].Error != "设备已下架，跳过端口同步" {
		t.Fatalf("expected unmounted SyncDevicePorts skip error, got %+v", syncRes)
	}
	if hitCount != hitsBefore {
		t.Fatalf("expected SyncDevicePorts to skip unmounted device, hits %d -> %d", hitsBefore, hitCount)
	}
}

func TestApplyPowerFallbacksKeepsZeroWhenPoweredOffAndSubsystemZeroFallsThrough(t *testing.T) {
	// 关机状态 PowerConsumedWatts=0 不应被待机电源读数覆盖
	offBody := []byte(`{
		"PowerControl": [{"PowerConsumedWatts": 0}],
		"PowerSupplies": [
			{"Name": "PSU1", "PowerInputWatts": 18, "PowerCapacityWatts": 800, "Status": {"Health": "OK", "State": "StandbySpare"}}
		]
	}`)
	telOff := &model.DeviceTelemetry{PowerState: "off"}
	if !parseRedfishPowerBody(offBody, telOff) {
		t.Fatalf("expected parseRedfishPowerBody to succeed for off host")
	}
	if telOff.PowerWatts == nil || *telOff.PowerWatts != 0 {
		t.Fatalf("expected PowerWatts=0 preserved when PowerState=off, got %v", telOff.PowerWatts)
	}

	// PowerSubsystem 中 InputPowerWatts.Reading=0 应继续回退至 Metrics / Oem
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/redfish/v1/Chassis/1/PowerSubsystem":
			_, _ = w.Write([]byte(`{
				"CapacityWatts": 1600,
				"PowerSupplies": {"@odata.id": "/redfish/v1/Chassis/1/PowerSubsystem/PowerSupplies"}
			}`))
		case "/redfish/v1/Chassis/1/PowerSubsystem/PowerSupplies":
			_, _ = w.Write([]byte(`{
				"Members": [{"@odata.id": "/redfish/v1/Chassis/1/PowerSubsystem/PowerSupplies/PSU1"}]
			}`))
		case "/redfish/v1/Chassis/1/PowerSubsystem/PowerSupplies/PSU1":
			_, _ = w.Write([]byte(`{
				"Id": "PSU1",
				"CapacityWatts": 800,
				"InputPowerWatts": {"Reading": 0},
				"Metrics": {"@odata.id": "/redfish/v1/Chassis/1/PowerSubsystem/PowerSupplies/PSU1/Metrics"},
				"Status": {"Health": "OK", "State": "Enabled"}
			}`))
		case "/redfish/v1/Chassis/1/PowerSubsystem/PowerSupplies/PSU1/Metrics":
			_, _ = w.Write([]byte(`{
				"InputPowerWatts": {"Reading": 185},
				"OutputPowerWatts": {"Reading": 170}
			}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := &http.Client{
		Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}},
	}
	tel := &model.DeviceTelemetry{PowerState: "on"}
	collectRedfishPower(client, srv.URL+"/redfish/v1", srv.URL+"/redfish/v1/Chassis/1", "admin", "pass", tel)
	if tel.PowerWatts == nil || *tel.PowerWatts != 185 {
		t.Fatalf("expected PowerSubsystem 0W reading to fall through to Metrics=185, got %v", tel.PowerWatts)
	}
	if len(tel.PowerSupplies) != 1 || tel.PowerSupplies[0].OutputWatts == nil || *tel.PowerSupplies[0].OutputWatts != 170 {
		t.Fatalf("expected PSU OutputWatts=170 from Metrics, got %+v", tel.PowerSupplies)
	}
}

func TestParseRedfishPowerBodyRealInspurM5M6AndChassis1Variants(t *testing.T) {
	// 1. 实机浪潮 M5/M6：PowerControl 扁平字段 PowerAverageConsumedWatts / PowerMaxConsumedWatts，
	//    PSU Oem.InputPower 直接挂在 Oem 下，Status.State 为 ENABLE / DISABLE
	m5m6Body := []byte(`{
		"PowerControl": [
			{
				"PowerConsumedWatts": 390,
				"PowerCapacityWatts": 1600,
				"PowerAverageConsumedWatts": 401,
				"PowerMaxConsumedWatts": 1059
			}
		],
		"PowerSupplies": [
			{
				"Name": "PSU0",
				"LastPowerOutputWatts": 355,
				"Oem": { "InputPower": 390 },
				"PowerCapacityWatts": 800,
				"Status": { "Health": "OK", "State": "ENABLE" }
			},
			{
				"Name": "PSU1",
				"LastPowerOutputWatts": 0,
				"Oem": { "PowerInputWatts": 0 },
				"PowerCapacityWatts": 800,
				"Status": { "Health": "OK", "State": "DISABLE" }
			}
		]
	}`)

	tel1 := &model.DeviceTelemetry{}
	if !parseRedfishPowerBody(m5m6Body, tel1) {
		t.Fatalf("expected Inspur M5/M6 body parse success")
	}
	if tel1.PowerWatts == nil || *tel1.PowerWatts != 390 {
		t.Fatalf("expected PowerWatts=390, got %v", tel1.PowerWatts)
	}
	if tel1.PowerCapacityWatts == nil || *tel1.PowerCapacityWatts != 1600 {
		t.Fatalf("expected PowerCapacityWatts=1600, got %v", tel1.PowerCapacityWatts)
	}
	if tel1.PowerAvgWatts == nil || *tel1.PowerAvgWatts != 401 {
		t.Fatalf("expected PowerAvgWatts=401 from flat PowerAverageConsumedWatts, got %v", tel1.PowerAvgWatts)
	}
	if tel1.PowerPeakWatts == nil || *tel1.PowerPeakWatts != 1059 {
		t.Fatalf("expected PowerPeakWatts=1059 from flat PowerMaxConsumedWatts, got %v", tel1.PowerPeakWatts)
	}
	if len(tel1.PowerSupplies) != 2 {
		t.Fatalf("expected 2 PSUs, got %d", len(tel1.PowerSupplies))
	}
	if tel1.PowerSupplies[0].InputWatts == nil || *tel1.PowerSupplies[0].InputWatts != 390 ||
		tel1.PowerSupplies[0].State != "enabled" {
		t.Fatalf("unexpected PSU0: %+v", tel1.PowerSupplies[0])
	}
	if tel1.PowerSupplies[1].State != "disabled" {
		t.Fatalf("expected PSU1 State=disabled for DISABLE, got %+v", tel1.PowerSupplies[1])
	}

	// 2. 老固件浪潮 M6 Chassis1：完全无 PowerControl，走顶层 Oem.Power.TotalInputPower 与 Oem.PowerMeter.LastDay
	chassis1Body := []byte(`{
		"Oem": {
			"Power": { "TotalInputPower": 372 },
			"PowerMeter": {
				"LastDay": { "AverageConsumedWatts": 402, "MaxConsumedWatts": 424 }
			}
		},
		"PowerSupplies": [
			{
				"Name": "PSU0",
				"LastPowerOutputWatts": 800,
				"Oem": { "InputPower": 177 },
				"PowerCapacityWatts": 800,
				"Status": { "Health": "OK", "State": "ENABLE" }
			},
			{
				"Name": "PSU1",
				"LastPowerOutputWatts": 800,
				"Oem": { "InputPower": 195 },
				"PowerCapacityWatts": 800,
				"Status": { "Health": "OK", "State": "ENABLE" }
			}
		]
	}`)

	tel2 := &model.DeviceTelemetry{}
	if !parseRedfishPowerBody(chassis1Body, tel2) {
		t.Fatalf("expected Inspur Chassis1 body parse success")
	}
	if tel2.PowerWatts == nil || *tel2.PowerWatts != 372 {
		t.Fatalf("expected PowerWatts=372 from Oem.Power.TotalInputPower, got %v", tel2.PowerWatts)
	}
	if tel2.PowerAvgWatts == nil || *tel2.PowerAvgWatts != 402 {
		t.Fatalf("expected PowerAvgWatts=402 from Oem.PowerMeter.LastDay, got %v", tel2.PowerAvgWatts)
	}
	if tel2.PowerPeakWatts == nil || *tel2.PowerPeakWatts != 424 {
		t.Fatalf("expected PowerPeakWatts=424 from Oem.PowerMeter.LastDay, got %v", tel2.PowerPeakWatts)
	}
	if tel2.PowerCapacityWatts == nil || *tel2.PowerCapacityWatts != 1600 {
		t.Fatalf("expected PowerCapacityWatts=1600 from PSU capacity sum, got %v", tel2.PowerCapacityWatts)
	}
	if len(tel2.PowerSupplies) != 2 ||
		tel2.PowerSupplies[0].InputWatts == nil || *tel2.PowerSupplies[0].InputWatts != 177 ||
		tel2.PowerSupplies[1].InputWatts == nil || *tel2.PowerSupplies[1].InputWatts != 195 {
		t.Fatalf("expected PSU InputWatts=177/195 from Oem.InputPower, got %+v", tel2.PowerSupplies)
	}

	// 3. 无 PowerControl 且无顶层 Oem.Power 时，依赖 PSU Oem.InputPower 求和（372W），不误用 LastPowerOutputWatts(800+800)
	psuOnlyBody := []byte(`{
		"PowerSupplies": [
			{
				"Name": "PSU0",
				"LastPowerOutputWatts": 800,
				"Oem": { "InputPower": 177 },
				"PowerCapacityWatts": 800,
				"Status": { "Health": "OK", "State": "ENABLE" }
			},
			{
				"Name": "PSU1",
				"LastPowerOutputWatts": 800,
				"Oem": { "PowerInputWatts": 195 },
				"PowerCapacityWatts": 800,
				"Status": { "Health": "OK", "State": "ENABLE" }
			}
		]
	}`)
	tel3 := &model.DeviceTelemetry{}
	if !parseRedfishPowerBody(psuOnlyBody, tel3) {
		t.Fatalf("expected PSU-only Inspur body parse success")
	}
	if tel3.PowerWatts == nil || *tel3.PowerWatts != 372 {
		t.Fatalf("expected PowerWatts=372 from Oem.InputPower/PowerInputWatts sum (not 1600 from bogus LastPowerOutputWatts), got %v", tel3.PowerWatts)
	}
}
