package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/LanceHE6/rackops/internal/audit"
	"github.com/LanceHE6/rackops/internal/auth"
	"github.com/LanceHE6/rackops/internal/collector"
	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

func TestDeviceEnvironmentAPI(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "api_env_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := repository.NewRepository(database, make([]byte, 32))
	auditor := audit.NewAuditor(repo)
	engine := collector.NewEngine(repo, 300)
	jwtSecret := []byte("test-jwt-secret")

	srv := NewServer(repo, auditor, engine, nil, jwtSecret)
	mux := http.NewServeMux()
	srv.RegisterRoutes(mux)

	rows, err := repo.ListRoomRows()
	if err != nil || len(rows) == 0 || len(rows[0].Racks) == 0 {
		t.Fatalf("ListRoomRows failed: %v", err)
	}
	rackID := rows[0].Racks[0].ID

	dev, err := repo.CreateDevice(&model.Device{
		RackID:  rackID,
		StartU:  1,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "Env-API-Server",
		MgmtIP:  "",
	}, nil)
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	// 普通 viewer 用户也可访问环境信息只读接口
	viewerUser, err := repo.CreateUser("viewer", "viewer123", model.RoleViewer)
	if err != nil {
		t.Fatalf("CreateUser viewer failed: %v", err)
	}
	token, err := auth.GenerateToken(viewerUser, jwtSecret, time.Hour)
	if err != nil {
		t.Fatalf("GenerateToken failed: %v", err)
	}

	// 1. 正常请求（无 SSH 凭据时全部降级为 N/A，HTTP 200）
	req := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/devices/%d/environment", dev.ID), nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("GET /environment status = %d, want 200, body = %s", rec.Code, rec.Body.String())
	}
	var got model.DeviceEnvironment
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}
	if got.DeviceID != dev.ID ||
		got.Architecture != collector.EnvNA ||
		got.OSVersion != collector.EnvNA ||
		got.DeployerVersion != collector.EnvNA ||
		got.MCloudVersion != collector.EnvNA ||
		got.MDBSVersion != collector.EnvNA {
		t.Errorf("unexpected env payload: %+v", got)
	}

	// 2. 不存在的设备返回 404
	req404 := httptest.NewRequest(http.MethodGet, "/api/v1/devices/999999/environment", nil)
	req404.Header.Set("Authorization", "Bearer "+token)
	rec404 := httptest.NewRecorder()
	mux.ServeHTTP(rec404, req404)
	if rec404.Code != http.StatusNotFound {
		t.Errorf("GET missing device status = %d, want 404", rec404.Code)
	}

	// 3. 非 GET 方法返回 405
	req405 := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/devices/%d/environment", dev.ID), nil)
	req405.Header.Set("Authorization", "Bearer "+token)
	rec405 := httptest.NewRecorder()
	mux.ServeHTTP(rec405, req405)
	if rec405.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST /environment status = %d, want 405", rec405.Code)
	}

	// 4. /devices/verify-connection 仅管理员可调用
	verifyBody := []byte(`{"target":"ssh","ip":""}`)
	reqViewer := httptest.NewRequest(http.MethodPost, "/api/v1/devices/verify-connection", bytes.NewReader(verifyBody))
	reqViewer.Header.Set("Authorization", "Bearer "+token)
	recViewer := httptest.NewRecorder()
	mux.ServeHTTP(recViewer, reqViewer)
	if recViewer.Code != http.StatusForbidden {
		t.Errorf("viewer POST /verify-connection status = %d, want 403", recViewer.Code)
	}

	adminToken, err := auth.GenerateToken(&model.User{
		ID:       1,
		Username: "admin",
		Role:     model.RoleAdmin,
		Enabled:  true,
	}, jwtSecret, time.Hour)
	if err != nil {
		t.Fatalf("GenerateToken admin failed: %v", err)
	}
	reqAdmin := httptest.NewRequest(http.MethodPost, "/api/v1/devices/verify-connection", bytes.NewReader(verifyBody))
	reqAdmin.Header.Set("Authorization", "Bearer "+adminToken)
	recAdmin := httptest.NewRecorder()
	mux.ServeHTTP(recAdmin, reqAdmin)
	if recAdmin.Code != http.StatusOK {
		t.Fatalf("admin POST /verify-connection status = %d, want 200", recAdmin.Code)
	}
	var verifyRes collector.VerifyConnectionResult
	if err := json.Unmarshal(recAdmin.Body.Bytes(), &verifyRes); err != nil {
		t.Fatalf("unmarshal verifyRes: %v", err)
	}
	if verifyRes.OK {
		t.Errorf("expected ok=false for empty IP, got: %+v", verifyRes)
	}
}
