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
	"github.com/LanceHE6/rackops/internal/collector"
	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

func setupTopologyTestServer(t *testing.T) (*http.ServeMux, *repository.Repository, string, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "api_topo_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })

	repo := repository.NewRepository(database, make([]byte, 32))
	jwtSecret := []byte("test-topo-jwt-secret")
	engine := collector.NewEngine(repo, 300)
	srv := NewServer(repo, audit.NewAuditor(repo), engine, nil, jwtSecret)

	mux := http.NewServeMux()
	srv.RegisterRoutes(mux)

	viewerUser, err := repo.CreateUser("viewer", "viewer123", model.RoleViewer)
	if err != nil {
		t.Fatalf("CreateUser viewer failed: %v", err)
	}
	adminTok, _ := auth.GenerateToken(&model.User{ID: 1, Username: "admin", Role: model.RoleAdmin}, jwtSecret, time.Hour)
	viewerTok, _ := auth.GenerateToken(viewerUser, jwtSecret, time.Hour)
	return mux, repo, adminTok, viewerTok
}

func TestNetworkTopologyAPIAuthValidationAndSubgraph(t *testing.T) {
	mux, _, _, viewerTok := setupTopologyTestServer(t)

	// 1. 未认证返回 401
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/v1/network-topology", nil)
	unauthRec := httptest.NewRecorder()
	mux.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated request, got %d", unauthRec.Code)
	}

	// 2. viewer 读取全量拓扑 200 OK，并校验空数组不为 null
	req := httptest.NewRequest(http.MethodGet, "/api/v1/network-topology", nil)
	req.Header.Set("Authorization", "Bearer "+viewerTok)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for viewer GET, got %d: %s", rec.Code, rec.Body.String())
	}

	var full model.NetworkTopologyResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &full); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}
	if full.Stats.DeviceNodes != 34 || full.Stats.ExternalNodes != 1 || full.Stats.TotalLinks == 0 {
		t.Fatalf("unexpected seeded stats: %+v", full.Stats)
	}

	// 3. 参数校验：非法参数返回 400
	badURLs := []string{
		"/api/v1/network-topology?row_id=abc",
		"/api/v1/network-topology?row_id=0",
		"/api/v1/network-topology?rack_id=-5",
		"/api/v1/network-topology?device_type=router",
		"/api/v1/network-topology?network_plane=wan",
		"/api/v1/network-topology?status=broken",
	}
	for _, u := range badURLs {
		bReq := httptest.NewRequest(http.MethodGet, u, nil)
		bReq.Header.Set("Authorization", "Bearer "+viewerTok)
		bRec := httptest.NewRecorder()
		mux.ServeHTTP(bRec, bReq)
		if bRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for %s, got %d: %s", u, bRec.Code, bRec.Body.String())
		}
	}

	// 4. 空结果筛选返回非 null 空数组 []
	emptyReq := httptest.NewRequest(http.MethodGet, "/api/v1/network-topology?q=no-such-device-xyz", nil)
	emptyReq.Header.Set("Authorization", "Bearer "+viewerTok)
	emptyRec := httptest.NewRecorder()
	mux.ServeHTTP(emptyRec, emptyReq)
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for empty filter, got %d", emptyRec.Code)
	}
	bodyStr := emptyRec.Body.String()
	if strings.Contains(bodyStr, `"nodes":null`) || strings.Contains(bodyStr, `"links":null`) {
		t.Fatalf("expected non-null empty arrays in JSON, got %s", bodyStr)
	}
	var emptyResp model.NetworkTopologyResponse
	if err := json.Unmarshal(emptyRec.Body.Bytes(), &emptyResp); err != nil {
		t.Fatalf("unmarshal empty response failed: %v", err)
	}
	if len(emptyResp.Nodes) != 0 || len(emptyResp.Links) != 0 || len(emptyResp.Facets.Rows) == 0 {
		t.Fatalf("expected empty subgraph with full facets, got stats=%+v facets_rows=%d", emptyResp.Stats, len(emptyResp.Facets.Rows))
	}

	// 5. device_type=switch 子图校验：外部节点随 Core-A 上联保留，无悬空链路
	swReq := httptest.NewRequest(http.MethodGet, "/api/v1/network-topology?device_type=switch", nil)
	swReq.Header.Set("Authorization", "Bearer "+viewerTok)
	swRec := httptest.NewRecorder()
	mux.ServeHTTP(swRec, swReq)
	if swRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", swRec.Code)
	}
	var swResp model.NetworkTopologyResponse
	_ = json.Unmarshal(swRec.Body.Bytes(), &swResp)
	nodeSet := map[string]bool{}
	for _, n := range swResp.Nodes {
		nodeSet[n.Key] = true
		if n.DeviceType != "switch" && n.DeviceType != "external" {
			t.Fatalf("unexpected non-switch node %+v", n)
		}
	}
	for _, l := range swResp.Links {
		if !nodeSet[l.SourceKey] || !nodeSet[l.TargetKey] {
			t.Fatalf("dangling link in switch subgraph: %+v", l)
		}
	}
}

func TestNetworkTopologyLayoutAPIPermissionsAndAudit(t *testing.T) {
	mux, repo, adminTok, viewerTok := setupTopologyTestServer(t)

	payload := `{"layout_mode":"tier","positions":[{"node_key":"dev:1","x":410,"y":180}]}`

	// viewer PUT/DELETE 返回 403
	vPut := httptest.NewRequest(http.MethodPut, "/api/v1/network-topology/layout", bytes.NewBufferString(payload))
	vPut.Header.Set("Authorization", "Bearer "+viewerTok)
	vPutRec := httptest.NewRecorder()
	mux.ServeHTTP(vPutRec, vPut)
	if vPutRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer PUT layout, got %d", vPutRec.Code)
	}

	vDel := httptest.NewRequest(http.MethodDelete, "/api/v1/network-topology/layout?layout_mode=tier", nil)
	vDel.Header.Set("Authorization", "Bearer "+viewerTok)
	vDelRec := httptest.NewRecorder()
	mux.ServeHTTP(vDelRec, vDel)
	if vDelRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer DELETE layout, got %d", vDelRec.Code)
	}

	// admin 非法参数返回 400
	badPut := httptest.NewRequest(http.MethodPut, "/api/v1/network-topology/layout", bytes.NewBufferString(`{"layout_mode":"bad","positions":[]}`))
	badPut.Header.Set("Authorization", "Bearer "+adminTok)
	badPutRec := httptest.NewRecorder()
	mux.ServeHTTP(badPutRec, badPut)
	if badPutRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for bad layout_mode, got %d", badPutRec.Code)
	}

	// admin 保存布局成功并写入审计日志
	aPut := httptest.NewRequest(http.MethodPut, "/api/v1/network-topology/layout", bytes.NewBufferString(payload))
	aPut.Header.Set("Authorization", "Bearer "+adminTok)
	aPutRec := httptest.NewRecorder()
	mux.ServeHTTP(aPutRec, aPut)
	if aPutRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin PUT layout, got %d: %s", aPutRec.Code, aPutRec.Body.String())
	}

	// 读取验证坐标已回填
	getReq := httptest.NewRequest(http.MethodGet, "/api/v1/network-topology", nil)
	getReq.Header.Set("Authorization", "Bearer "+viewerTok)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	var topo model.NetworkTopologyResponse
	_ = json.Unmarshal(getRec.Body.Bytes(), &topo)
	foundPos := false
	for _, n := range topo.Nodes {
		if n.Key == "dev:1" && n.Positions["tier"].X == 410 && n.Positions["tier"].Y == 180 {
			foundPos = true
			break
		}
	}
	if !foundPos {
		t.Fatalf("expected persisted tier position for dev:1")
	}

	// admin 重置布局
	badDel := httptest.NewRequest(http.MethodDelete, "/api/v1/network-topology/layout?layout_mode=unknown", nil)
	badDel.Header.Set("Authorization", "Bearer "+adminTok)
	badDelRec := httptest.NewRecorder()
	mux.ServeHTTP(badDelRec, badDel)
	if badDelRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid delete layout_mode, got %d", badDelRec.Code)
	}

	aDel := httptest.NewRequest(http.MethodDelete, "/api/v1/network-topology/layout?layout_mode=tier", nil)
	aDel.Header.Set("Authorization", "Bearer "+adminTok)
	aDelRec := httptest.NewRecorder()
	mux.ServeHTTP(aDelRec, aDel)
	if aDelRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin DELETE layout, got %d", aDelRec.Code)
	}

	saveLogs, _, _ := repo.ListAuditLogs(10, 0, repository.AuditLogFilter{Action: "network_topology_layout"})
	resetLogs, _, _ := repo.ListAuditLogs(10, 0, repository.AuditLogFilter{Action: "network_topology_layout_reset"})
	if len(saveLogs) == 0 || len(resetLogs) == 0 {
		t.Fatalf("expected audit logs for layout save & reset, got save=%d reset=%d", len(saveLogs), len(resetLogs))
	}
}

func TestLinksAPINetworkPlaneAndVLANBackwardCompat(t *testing.T) {
	mux, repo, adminTok, _ := setupTopologyTestServer(t)

	rows, _ := repo.ListRoomRows()
	rack, _ := repo.CreateRack(rows[0].ID, 42)
	sw, _ := repo.CreateDevice(&model.Device{RackID: rack.ID, StartU: 40, UHeight: 1, Type: model.DeviceTypeSwitch, Name: "API-SW"}, nil)
	srv, _ := repo.CreateDevice(&model.Device{RackID: rack.ID, StartU: 1, UHeight: 2, Type: model.DeviceTypeServer, Name: "API-SRV"}, nil)
	pSw, _ := repo.CreatePort(&model.DevicePort{DeviceID: sw.ID, Name: "SFP+1", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber})
	pSrv, _ := repo.CreatePort(&model.DevicePort{DeviceID: srv.ID, Name: "SFP+1", Kind: model.PortKindSFPPlus, SpeedMbps: 10000, Media: model.PortMediaFiber})

	// 1. 非法 network_plane 返回 400
	badPost := fmt.Sprintf(`{"a_port_id":%d,"b_port_id":%d,"network_plane":"invalid"}`, pSw.ID, pSrv.ID)
	badReq := httptest.NewRequest(http.MethodPost, "/api/v1/links", bytes.NewBufferString(badPost))
	badReq.Header.Set("Authorization", "Bearer "+adminTok)
	badRec := httptest.NewRecorder()
	mux.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid network_plane, got %d", badRec.Code)
	}

	// 2. 创建带 network_plane & vlan 的链路
	postBody := fmt.Sprintf(`{"a_port_id":%d,"b_port_id":%d,"cable_kind":"om4","status":"up","network_plane":"storage","vlan":"200"}`, pSw.ID, pSrv.ID)
	postReq := httptest.NewRequest(http.MethodPost, "/api/v1/links", bytes.NewBufferString(postBody))
	postReq.Header.Set("Authorization", "Bearer "+adminTok)
	postRec := httptest.NewRecorder()
	mux.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", postRec.Code, postRec.Body.String())
	}
	var created model.PortLink
	_ = json.Unmarshal(postRec.Body.Bytes(), &created)
	if created.NetworkPlane != "storage" || created.VLAN != "200" {
		t.Fatalf("unexpected created link fields: %+v", created)
	}

	// 3. 旧客户端 PUT 省略 network_plane & vlan 时保留原值
	legacyPut := fmt.Sprintf(`{"a_port_id":%d,"b_port_id":%d,"cable_kind":"om4","status":"up","note":"legacy edit"}`, pSw.ID, pSrv.ID)
	putReq := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/v1/links/%d", created.ID), bytes.NewBufferString(legacyPut))
	putReq.Header.Set("Authorization", "Bearer "+adminTok)
	putRec := httptest.NewRecorder()
	mux.ServeHTTP(putRec, putReq)
	if putRec.Code != http.StatusOK {
		t.Fatalf("legacy PUT failed: %d %s", putRec.Code, putRec.Body.String())
	}

	getReq := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/links/%d", created.ID), nil)
	getReq.Header.Set("Authorization", "Bearer "+adminTok)
	getRec := httptest.NewRecorder()
	mux.ServeHTTP(getRec, getReq)
	var afterLegacy model.PortLink
	_ = json.Unmarshal(getRec.Body.Bytes(), &afterLegacy)
	if afterLegacy.NetworkPlane != "storage" || afterLegacy.VLAN != "200" || afterLegacy.Note != "legacy edit" {
		t.Fatalf("legacy PUT overwrote network_plane/vlan: %+v", afterLegacy)
	}

	// 4. 显式传入 "" 时清空
	clearPut := fmt.Sprintf(`{"a_port_id":%d,"b_port_id":%d,"cable_kind":"om4","status":"up","network_plane":"","vlan":""}`, pSw.ID, pSrv.ID)
	clrReq := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/v1/links/%d", created.ID), bytes.NewBufferString(clearPut))
	clrReq.Header.Set("Authorization", "Bearer "+adminTok)
	clrRec := httptest.NewRecorder()
	mux.ServeHTTP(clrRec, clrReq)
	if clrRec.Code != http.StatusOK {
		t.Fatalf("clear PUT failed: %d %s", clrRec.Code, clrRec.Body.String())
	}

	getReq2 := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/links/%d", created.ID), nil)
	getReq2.Header.Set("Authorization", "Bearer "+adminTok)
	getRec2 := httptest.NewRecorder()
	mux.ServeHTTP(getRec2, getReq2)
	var afterClear model.PortLink
	_ = json.Unmarshal(getRec2.Body.Bytes(), &afterClear)
	if afterClear.NetworkPlane != "" || afterClear.VLAN != "" {
		t.Fatalf("expected cleared network_plane/vlan, got %+v", afterClear)
	}
}
