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

func TestDeviceCredentialGetUpdateAndRedactAudit(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "cred_api_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := repository.NewRepository(database, make([]byte, 32))
	jwtSecret := []byte("test-jwt-secret")
	engine := collector.NewEngine(repo, 300)
	srv := NewServer(repo, audit.NewAuditor(repo), engine, nil, jwtSecret)

	mux := http.NewServeMux()
	srv.RegisterRoutes(mux)

	rows, _ := repo.ListRoomRows()
	rack := rows[0].Racks[0]
	dev, err := repo.CreateDevice(&model.Device{
		RackID:  rack.ID,
		StartU:  1,
		UHeight: 2,
		Type:    model.DeviceTypeServer,
		Name:    "Cred-Test-01",
		Notes:   "[demo]",
	}, &model.DeviceCredential{
		BmcProtocol:     "redfish",
		BmcPort:         443,
		BmcUser:         "admin",
		BmcPasswordMask: "BmcInit!1",
		TerminalProtocol: "ssh",
		SSHPort:         22,
		SSHUser:         "root",
		SSHAuthType:     "password",
		SSHSecretMask:   "SshInit!1",
	})
	if err != nil {
		t.Fatalf("CreateDevice failed: %v", err)
	}

	viewerUser, err := repo.CreateUser("viewer", "viewer123", model.RoleViewer)
	if err != nil {
		t.Fatalf("CreateUser viewer failed: %v", err)
	}
	adminTok, _ := auth.GenerateToken(&model.User{ID: 1, Username: "admin", Role: model.RoleAdmin}, jwtSecret, time.Hour)
	viewerTok, _ := auth.GenerateToken(viewerUser, jwtSecret, time.Hour)

	// 1. viewer 不可读取明文凭据
	vReq := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/devices/%d/credential", dev.ID), nil)
	vReq.Header.Set("Authorization", "Bearer "+viewerTok)
	vRec := httptest.NewRecorder()
	mux.ServeHTTP(vRec, vReq)
	if vRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer, got %d", vRec.Code)
	}

	// 2. admin 读取明文凭据用于弹窗回显
	aReq := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/devices/%d/credential", dev.ID), nil)
	aReq.Header.Set("Authorization", "Bearer "+adminTok)
	aRec := httptest.NewRecorder()
	mux.ServeHTTP(aRec, aReq)
	if aRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for admin, got %d: %s", aRec.Code, aRec.Body.String())
	}
	var got struct {
		BmcPassword string `json:"bmc_password"`
		SSHSecret   string `json:"ssh_secret"`
	}
	if err := json.Unmarshal(aRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal cred failed: %v", err)
	}
	if got.BmcPassword != "BmcInit!1" || got.SSHSecret != "SshInit!1" {
		t.Fatalf("unexpected decrypted cred: %+v", got)
	}

	// 3. 在原密码上修改 BMC 密码并清空 SSH 密码，同时校验审计日志不记录明文
	putBody := `{
		"rack_id": ` + fmt.Sprintf("%d", rack.ID) + `,
		"start_u": 1,
		"u_height": 2,
		"type": "server",
		"name": "Cred-Test-01",
		"notes": "[demo]",
		"credential": {
			"bmc_protocol": "redfish",
			"bmc_port": 443,
			"bmc_user": "admin",
			"bmc_password": "BmcInit!1_edited",
			"terminal_protocol": "ssh",
			"ssh_port": 22,
			"ssh_user": "root",
			"ssh_auth_type": "password",
			"ssh_secret": "",
			"clear_ssh_secret": true
		}
	}`
	pReq := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/v1/devices/%d", dev.ID), bytes.NewBufferString(putBody))
	pReq.Header.Set("Authorization", "Bearer "+adminTok)
	pReq.Header.Set("Content-Type", "application/json")
	pRec := httptest.NewRecorder()
	mux.ServeHTTP(pRec, pReq)
	if pRec.Code != http.StatusOK {
		t.Fatalf("PUT device failed: %d %s", pRec.Code, pRec.Body.String())
	}

	_, bmcAfter, sshAfter, err := repo.GetDecryptedDeviceCredential(dev.ID)
	if err != nil {
		t.Fatalf("GetDecryptedDeviceCredential failed: %v", err)
	}
	if bmcAfter != "BmcInit!1_edited" || sshAfter != "" {
		t.Fatalf("expected updated bmc and cleared ssh, got bmc=%q ssh=%q", bmcAfter, sshAfter)
	}

	logs, _, err := repo.ListAuditLogs(10, 0, repository.AuditLogFilter{Action: "device_update"})
	if err != nil || len(logs) == 0 {
		t.Fatalf("ListAuditLogs failed: len=%d err=%v", len(logs), err)
	}
	if strings.Contains(logs[0].DetailJSON, "BmcInit!1_edited") {
		t.Fatalf("audit log leaked plaintext password: %s", logs[0].DetailJSON)
	}

	// 验证 SAN 双 SP IP 与 SP-B 独立/复用 SSH 凭据读写及审计脱敏
	sanDev, err := repo.CreateDevice(&model.Device{
		RackID:  rack.ID,
		StartU:  10,
		UHeight: 2,
		Type:    model.DeviceTypeStorage,
		Name:    "SAN-DualSP-01",
		MgmtIP:  "172.20.10.53",
		SpBIP:   "172.20.10.54",
		Notes:   "[demo]",
	}, &model.DeviceCredential{
		TerminalProtocol: "ssh",
		SSHPort:          22,
		SSHUser:          "root",
		SSHSecretMask:    "SpASecret!1",
		SpBSSHPort:       2222,
		SpBSSHUser:       "spb_admin",
		SpBSSHSecretMask: "SpBSecret!2",
	})
	if err != nil {
		t.Fatalf("Create SAN device failed: %v", err)
	}

	gotSan, err := repo.GetDeviceByID(sanDev.ID)
	if err != nil || gotSan.SpBIP != "172.20.10.54" {
		t.Fatalf("expected sp_b_ip=172.20.10.54, got %+v err=%v", gotSan, err)
	}
	portB, userB, _, secB := gotSan.Credential.ResolveSSHCreds("sp2", "SpASecret!1", "SpBSecret!2")
	if portB != 2222 || userB != "spb_admin" || secB != "SpBSecret!2" {
		t.Fatalf("unexpected SP-B resolved creds: port=%d user=%q sec=%q", portB, userB, secB)
	}

	sanCredReq := httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/v1/devices/%d/credential", sanDev.ID), nil)
	sanCredReq.Header.Set("Authorization", "Bearer "+adminTok)
	sanCredRec := httptest.NewRecorder()
	mux.ServeHTTP(sanCredRec, sanCredReq)
	if sanCredRec.Code != http.StatusOK {
		t.Fatalf("SAN credential GET failed: %d %s", sanCredRec.Code, sanCredRec.Body.String())
	}
	var sanSec map[string]string
	_ = json.Unmarshal(sanCredRec.Body.Bytes(), &sanSec)
	if sanSec["ssh_secret"] != "SpASecret!1" || sanSec["sp_b_ssh_secret"] != "SpBSecret!2" {
		t.Fatalf("unexpected SAN secrets payload: %+v", sanSec)
	}
}
