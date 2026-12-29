package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LanceHE6/rackops/internal/audit"
	"github.com/LanceHE6/rackops/internal/auth"
	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

func setupMountPowerBondAPIServer(t *testing.T) (*http.ServeMux, *repository.Repository, string, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "api_mount_power_bond_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })

	repo := repository.NewRepository(database, make([]byte, 32))
	jwtSecret := []byte("test-mpb-jwt-secret")
	// 传 nil engine 以避免后台真实网络采集
	srv := NewServer(repo, audit.NewAuditor(repo), nil, nil, jwtSecret)

	mux := http.NewServeMux()
	srv.RegisterRoutes(mux)

	adminUser, err := repo.GetUserByUsername("admin")
	if err != nil {
		t.Fatalf("get admin failed: %v", err)
	}
	viewerUser, err := repo.CreateUser("mpb_viewer", "viewer123", model.RoleViewer)
	if err != nil {
		t.Fatalf("create viewer failed: %v", err)
	}
	adminTok, _ := auth.GenerateToken(adminUser, jwtSecret, time.Hour)
	viewerTok, _ := auth.GenerateToken(viewerUser, jwtSecret, time.Hour)
	return mux, repo, adminTok, viewerTok
}

func TestMountUnmountPowerAndBondsAPI(t *testing.T) {
	mux, repo, adminTok, viewerTok := setupMountPowerBondAPIServer(t)

	row, err := repo.CreateRoomRow("APIRow", 90, 2, 42, "cold", "up", "back", "AR")
	if err != nil {
		t.Fatalf("CreateRoomRow failed: %v", err)
	}
	racks, err := repo.ListRacksByRowID(row.ID)
	if err != nil || len(racks) < 2 {
		t.Fatalf("ListRacksByRowID failed: %v", err)
	}
	rack1, rack2 := racks[0], racks[1]

	// 1. POST /api/v1/devices 带功耗字段创建设备
	createBody := fmt.Sprintf(`{
		"rack_id": %d,
		"start_u": 10,
		"u_height": 2,
		"type": "server",
		"name": "API-Srv-01",
		"mgmt_ip": "10.77.1.10",
		"estimated_power_watts": 350,
		"power_display_mode": "manual"
	}`, rack1.ID)
	cReq := httptest.NewRequest(http.MethodPost, "/api/v1/devices", bytes.NewBufferString(createBody))
	cReq.Header.Set("Authorization", "Bearer "+adminTok)
	cRec := httptest.NewRecorder()
	mux.ServeHTTP(cRec, cReq)
	if cRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/v1/devices status=%d body=%s", cRec.Code, cRec.Body.String())
	}
	var created model.Device
	if err := json.Unmarshal(cRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal created device: %v", err)
	}
	if created.EstimatedPowerWatts == nil || *created.EstimatedPowerWatts != 350 ||
		created.PowerDisplayMode != model.PowerDisplayManual ||
		created.EffectivePowerWatts == nil || *created.EffectivePowerWatts != 350 {
		t.Fatalf("unexpected created device power: %+v", created)
	}

	// 创建对端交换机与连线 + 在 rack2 放一个阻挡设备
	sw, err := repo.CreateDevice(&model.Device{
		RackID: rack2.ID, StartU: 40, UHeight: 1, Type: model.DeviceTypeSwitch, Name: "API-SW-01",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice sw: %v", err)
	}
	if _, err := repo.CreateDevice(&model.Device{
		RackID: rack2.ID, StartU: 5, UHeight: 2, Type: model.DeviceTypeServer, Name: "API-Blocker",
	}, nil); err != nil {
		t.Fatalf("CreateDevice blocker: %v", err)
	}
	pSrv, _ := repo.CreatePort(&model.DevicePort{DeviceID: created.ID, Name: "eth0", Kind: model.PortKindSFPPlus})
	pSw, _ := repo.CreatePort(&model.DevicePort{DeviceID: sw.ID, Name: "SFP+1", Kind: model.PortKindSFPPlus})
	if _, err := repo.CreateLink(&model.PortLink{APortID: pSrv.ID, BPortID: &pSw.ID}); err != nil {
		t.Fatalf("CreateLink: %v", err)
	}

	// 2. GET /api/v1/devices/{id}/bonds 无数据时返回 []
	bEmptyReq := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/devices/%d/bonds", created.ID), nil)
	bEmptyReq.Header.Set("Authorization", "Bearer "+viewerTok)
	bEmptyRec := httptest.NewRecorder()
	mux.ServeHTTP(bEmptyRec, bEmptyReq)
	if bEmptyRec.Code != http.StatusOK || strings.TrimSpace(bEmptyRec.Body.String()) != "[]" {
		t.Fatalf("expected 200 [] for empty bonds, got %d %s", bEmptyRec.Code, bEmptyRec.Body.String())
	}

	// 写入聚合组后再查询 GET /api/v1/devices/{id}/bonds
	if err := repo.UpsertDeviceBonds(created.ID, []model.DeviceBondGroup{
		{
			Name:        "bond0",
			Kind:        "bond",
			Mode:        "802.3ad",
			LinkStatus:  "up",
			SpeedMbps:   20000,
			Members:     []string{"eth0"},
			IPAddresses: []model.PortIPAddress{{IP: "10.77.10.10", Prefix: 24, Source: "direct"}},
		},
	}); err != nil {
		t.Fatalf("UpsertDeviceBonds: %v", err)
	}
	bReq := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/devices/%d/bonds", created.ID), nil)
	bReq.Header.Set("Authorization", "Bearer "+viewerTok)
	bRec := httptest.NewRecorder()
	mux.ServeHTTP(bRec, bReq)
	if bRec.Code != http.StatusOK {
		t.Fatalf("GET bonds status=%d body=%s", bRec.Code, bRec.Body.String())
	}
	var bonds []model.DeviceBondGroup
	if err := json.Unmarshal(bRec.Body.Bytes(), &bonds); err != nil || len(bonds) != 1 || bonds[0].Name != "bond0" {
		t.Fatalf("unexpected bonds response: %+v err=%v", bonds, err)
	}

	// 3. POST /api/v1/devices/{id}/unmount: viewer 返回 403
	vUnmReq := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/devices/%d/unmount", created.ID), bytes.NewBufferString(`{"note":"viewer attempt"}`))
	vUnmReq.Header.Set("Authorization", "Bearer "+viewerTok)
	vUnmRec := httptest.NewRecorder()
	mux.ServeHTTP(vUnmRec, vUnmReq)
	if vUnmRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer unmount, got %d: %s", vUnmRec.Code, vUnmRec.Body.String())
	}

	// 4. POST /api/v1/devices/{id}/unmount: admin 成功，默认 unlink_all=true 断开连线，写审计日志 device_unmount
	unmReq := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/devices/%d/unmount", created.ID), bytes.NewBufferString(`{"note":"更换主板下架"}`))
	unmReq.Header.Set("Authorization", "Bearer "+adminTok)
	unmRec := httptest.NewRecorder()
	mux.ServeHTTP(unmRec, unmReq)
	if unmRec.Code != http.StatusOK {
		t.Fatalf("POST unmount status=%d body=%s", unmRec.Code, unmRec.Body.String())
	}
	var unmResp struct {
		Message string                    `json:"message"`
		Result  model.UnmountDeviceResult `json:"result"`
	}
	if err := json.Unmarshal(unmRec.Body.Bytes(), &unmResp); err != nil {
		t.Fatalf("unmarshal unmount resp: %v", err)
	}
	if unmResp.Message != "unmounted" || unmResp.Result.UnlinkedCount != 1 || unmResp.Result.UnmountNote != "更换主板下架" {
		t.Fatalf("unexpected unmount resp: %+v", unmResp)
	}

	unmLogs, _, err := repo.ListAuditLogs(10, 0, repository.AuditLogFilter{Action: "device_unmount"})
	if err != nil || len(unmLogs) != 1 || unmLogs[0].TargetID != created.ID {
		t.Fatalf("expected device_unmount audit log, got len=%d err=%v", len(unmLogs), err)
	}

	// 5. GET /api/v1/devices?mount_status=... 与非法参数校验
	for _, tc := range []struct {
		url        string
		wantCode   int
		wantFound  bool
	}{
		{"/api/v1/devices", http.StatusOK, false},
		{"/api/v1/devices?mount_status=mounted", http.StatusOK, false},
		{"/api/v1/devices?mount_status=unmounted", http.StatusOK, true},
		{"/api/v1/devices?mount_status=all", http.StatusOK, true},
		{"/api/v1/devices?mount_status=bad", http.StatusBadRequest, false},
	} {
		req := httptest.NewRequest(http.MethodGet, tc.url, nil)
		req.Header.Set("Authorization", "Bearer "+viewerTok)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.wantCode {
			t.Fatalf("GET %s status=%d want=%d body=%s", tc.url, rec.Code, tc.wantCode, rec.Body.String())
		}
		if tc.wantCode == http.StatusOK {
			var devs []model.Device
			if err := json.Unmarshal(rec.Body.Bytes(), &devs); err != nil {
				t.Fatalf("unmarshal %s: %v", tc.url, err)
			}
			found := false
			for _, d := range devs {
				if d.ID == created.ID {
					found = true
				}
			}
			if found != tc.wantFound {
				t.Fatalf("GET %s found=%v want=%v", tc.url, found, tc.wantFound)
			}
		}
	}

	// 6. GET /api/v1/devices/search?q=...&mount_status=...
	sMountedReq := httptest.NewRequest(http.MethodGet, "/api/v1/devices/search?q=API-Srv-01", nil)
	sMountedReq.Header.Set("Authorization", "Bearer "+viewerTok)
	sMountedRec := httptest.NewRecorder()
	mux.ServeHTTP(sMountedRec, sMountedReq)
	if sMountedRec.Code != http.StatusOK {
		t.Fatalf("search mounted status=%d", sMountedRec.Code)
	}
	var sMounted []model.Device
	_ = json.Unmarshal(sMountedRec.Body.Bytes(), &sMounted)
	if len(sMounted) != 0 {
		t.Fatalf("expected 0 mounted search results for unmounted device, got %d", len(sMounted))
	}

	sUnmReq := httptest.NewRequest(http.MethodGet, "/api/v1/devices/search?q=更换主板&mount_status=unmounted", nil)
	sUnmReq.Header.Set("Authorization", "Bearer "+viewerTok)
	sUnmRec := httptest.NewRecorder()
	mux.ServeHTTP(sUnmRec, sUnmReq)
	if sUnmRec.Code != http.StatusOK {
		t.Fatalf("search unmounted status=%d body=%s", sUnmRec.Code, sUnmRec.Body.String())
	}
	var sUnm []model.Device
	_ = json.Unmarshal(sUnmRec.Body.Bytes(), &sUnm)
	if len(sUnm) != 1 || sUnm[0].ID != created.ID {
		t.Fatalf("expected 1 unmounted search result, got %+v", sUnm)
	}

	// 7. POST /api/v1/devices/collect?device_id={id} 拒绝下架设备
	colReq := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/devices/collect?device_id=%d", created.ID), nil)
	colReq.Header.Set("Authorization", "Bearer "+adminTok)
	colRec := httptest.NewRecorder()
	mux.ServeHTTP(colRec, colReq)
	if colRec.Code != http.StatusBadRequest || !strings.Contains(colRec.Body.String(), "设备已下架，不支持采集") {
		t.Fatalf("expected 400 rejecting collect on unmounted device, got %d %s", colRec.Code, colRec.Body.String())
	}

	// 8. PUT /api/v1/devices/{id} 更新下架设备的功耗字段与名称
	putBody := `{
		"u_height": 2,
		"type": "server",
		"name": "API-Srv-01-Updated",
		"estimated_power_watts": 420,
		"power_display_mode": "auto"
	}`
	putReq := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/v1/devices/%d", created.ID), bytes.NewBufferString(putBody))
	putReq.Header.Set("Authorization", "Bearer "+adminTok)
	putRec := httptest.NewRecorder()
	mux.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT unmounted device status=%d body=%s", putRec.Code, putRec.Body.String())
	}
	updatedDev, err := repo.GetDeviceByID(created.ID)
	if err != nil || updatedDev.Name != "API-Srv-01-Updated" || updatedDev.EstimatedPowerWatts == nil || *updatedDev.EstimatedPowerWatts != 420 || updatedDev.PowerDisplayMode != model.PowerDisplayAuto || updatedDev.MountStatus != model.MountStatusUnmounted {
		t.Fatalf("unexpected updated unmounted device: %+v err=%v", updatedDev, err)
	}

	// 9. POST /api/v1/devices/{id}/mount: viewer 返回 403
	vMountBody := fmt.Sprintf(`{"target_rack_id": %d, "target_start_u": 20, "u_height": 2}`, rack2.ID)
	vmReq := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/devices/%d/mount", created.ID), bytes.NewBufferString(vMountBody))
	vmReq.Header.Set("Authorization", "Bearer "+viewerTok)
	vmRec := httptest.NewRecorder()
	mux.ServeHTTP(vmRec, vmReq)
	if vmRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer mount, got %d body=%s", vmRec.Code, vmRec.Body.String())
	}

	// 10. POST /api/v1/devices/{id}/mount: U 冲突返回 400
	conflictMountBody := fmt.Sprintf(`{"target_rack_id": %d, "target_start_u": 5, "u_height": 2}`, rack2.ID)
	cmReq := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/devices/%d/mount", created.ID), bytes.NewBufferString(conflictMountBody))
	cmReq.Header.Set("Authorization", "Bearer "+adminTok)
	cmRec := httptest.NewRecorder()
	mux.ServeHTTP(cmRec, cmReq)
	if cmRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on mount U conflict, got %d body=%s", cmRec.Code, cmRec.Body.String())
	}

	// 11. POST /api/v1/devices/{id}/mount: 空闲 U 成功返回 200 并写 device_mount 审计日志
	okMountBody := fmt.Sprintf(`{"target_rack_id": %d, "target_start_u": 20, "u_height": 2}`, rack2.ID)
	mReq := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/devices/%d/mount", created.ID), bytes.NewBufferString(okMountBody))
	mReq.Header.Set("Authorization", "Bearer "+adminTok)
	mRec := httptest.NewRecorder()
	mux.ServeHTTP(mRec, mReq)
	if mRec.Code != http.StatusOK {
		t.Fatalf("POST mount status=%d body=%s", mRec.Code, mRec.Body.String())
	}
	var mResp struct {
		Message string                  `json:"message"`
		Result  model.MountDeviceResult `json:"result"`
	}
	if err := json.Unmarshal(mRec.Body.Bytes(), &mResp); err != nil {
		t.Fatalf("unmarshal mount resp: %v", err)
	}
	if mResp.Message != "mounted" || mResp.Result.RackID != rack2.ID || mResp.Result.StartU != 20 {
		t.Fatalf("unexpected mount resp: %+v", mResp)
	}

	mLogs, _, err := repo.ListAuditLogs(10, 0, repository.AuditLogFilter{Action: "device_mount"})
	if err != nil || len(mLogs) != 1 || mLogs[0].TargetID != created.ID {
		t.Fatalf("expected device_mount audit log, got len=%d err=%v", len(mLogs), err)
	}
}
