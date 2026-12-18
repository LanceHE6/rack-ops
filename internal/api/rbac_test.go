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

func setupRBACTestServer(t *testing.T) (*http.ServeMux, *repository.Repository, []byte) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "rbac_test.db")
	sqlDB, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	secretKey := []byte("0123456789abcdef0123456789abcdef")
	jwtSecret := []byte("test-rbac-jwt-secret")
	repo := repository.NewRepository(sqlDB, secretKey)
	auditor := audit.NewAuditor(repo)
	engine := collector.NewEngine(repo, 0)
	srv := NewServer(repo, auditor, engine, nil, jwtSecret)

	mux := http.NewServeMux()
	srv.RegisterRoutes(mux)
	return mux, repo, jwtSecret
}

func TestRBACRolesCustomPermsAndSessionRevocation(t *testing.T) {
	mux, repo, jwtSecret := setupRBACTestServer(t)

	adminUser, err := repo.GetUserByUsername("admin")
	if err != nil {
		t.Fatalf("get admin failed: %v", err)
	}
	adminTok, _ := auth.GenerateToken(adminUser, jwtSecret, time.Hour)

	// 1. 创建 operator 与 viewer 账号
	opUser, err := repo.CreateUserWithOptions(repository.UserCreateOptions{
		Username:    "ops1",
		DisplayName: "运维小王",
		Department:  "基础架构",
		Password:    "ops123456",
		Role:        model.RoleOperator,
	})
	if err != nil {
		t.Fatalf("create operator failed: %v", err)
	}
	opTok, _ := auth.GenerateToken(opUser, jwtSecret, time.Hour)

	viewerUser, err := repo.CreateUserWithOptions(repository.UserCreateOptions{
		Username: "view1",
		Password: "view123456",
		Role:     model.RoleViewer,
	})
	if err != nil {
		t.Fatalf("create viewer failed: %v", err)
	}
	viewerTok, _ := auth.GenerateToken(viewerUser, jwtSecret, time.Hour)

	// 2. operator 不可管理用户、不可看审计日志（403），但可以新建标签（201）
	for _, tc := range []struct {
		method string
		path   string
		body   string
		tok    string
		want   int
	}{
		{http.MethodGet, "/api/v1/users", "", opTok, http.StatusForbidden},
		{http.MethodGet, "/api/v1/audit-logs", "", opTok, http.StatusForbidden},
		{http.MethodGet, "/api/v1/audit-logs", "", viewerTok, http.StatusForbidden},
		{http.MethodGet, "/api/v1/audit-logs", "", adminTok, http.StatusOK},
		{http.MethodPost, "/api/v1/tags", `{"name":"ops-tag","color":"#38bdf8"}`, opTok, http.StatusCreated},
		{http.MethodPost, "/api/v1/tags", `{"name":"viewer-tag","color":"#38bdf8"}`, viewerTok, http.StatusForbidden},
	} {
		req := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(tc.body))
		req.Header.Set("Authorization", "Bearer "+tc.tok)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Fatalf("%s %s status = %d, want %d, body=%s", tc.method, tc.path, rec.Code, tc.want, rec.Body.String())
		}
	}

	// 3. 给 viewer 自定义授予 audit:read 权限 -> 旧 Token 失效（因为权限变更递增了 token_version），重新签发后可读审计日志
	updateBody := `{"role":"viewer","enabled":true,"update_custom_permissions":true,"custom_permissions":["audit:read"]}`
	uReq := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/v1/users/%d", viewerUser.ID), bytes.NewBufferString(updateBody))
	uReq.Header.Set("Authorization", "Bearer "+adminTok)
	uRec := httptest.NewRecorder()
	mux.ServeHTTP(uRec, uReq)
	if uRec.Code != http.StatusOK {
		t.Fatalf("update viewer perms failed: %d %s", uRec.Code, uRec.Body.String())
	}

	// 旧 viewer Token 应立即失效（401）
	oldReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	oldReq.Header.Set("Authorization", "Bearer "+viewerTok)
	oldRec := httptest.NewRecorder()
	mux.ServeHTTP(oldRec, oldReq)
	if oldRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected old viewer token 401 after perm change, got %d", oldRec.Code)
	}

	// 重新签发新 Token 后可访问 audit-logs（200）
	refreshedViewer, _ := repo.GetUserByID(viewerUser.ID)
	newViewerTok, _ := auth.GenerateToken(refreshedViewer, jwtSecret, time.Hour)
	auditReq := httptest.NewRequest(http.MethodGet, "/api/v1/audit-logs", nil)
	auditReq.Header.Set("Authorization", "Bearer "+newViewerTok)
	auditRec := httptest.NewRecorder()
	mux.ServeHTTP(auditRec, auditReq)
	if auditRec.Code != http.StatusOK {
		t.Fatalf("expected custom audit:read viewer 200, got %d: %s", auditRec.Code, auditRec.Body.String())
	}

	// 4. 管理员重置密码 -> 审计日志绝不包含明文新密码，且旧 Token 立即失效
	secretPwd := "SuperSecretReset999!"
	resetBody := fmt.Sprintf(`{"role":"operator","enabled":true,"new_password":%q}`, secretPwd)
	rReq := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/v1/users/%d", opUser.ID), bytes.NewBufferString(resetBody))
	rReq.Header.Set("Authorization", "Bearer "+adminTok)
	rRec := httptest.NewRecorder()
	mux.ServeHTTP(rRec, rReq)
	if rRec.Code != http.StatusOK {
		t.Fatalf("reset password failed: %d %s", rRec.Code, rRec.Body.String())
	}

	// 检查审计日志脱敏
	logs, _, err := repo.ListAuditLogs(20, 0, repository.AuditLogFilter{Action: "user_update"})
	if err != nil || len(logs) == 0 {
		t.Fatalf("expected user_update audit logs, err=%v len=%d", err, len(logs))
	}
	for _, lg := range logs {
		if strings.Contains(lg.DetailJSON, secretPwd) {
			t.Fatalf("audit log leaked plaintext password: %s", lg.DetailJSON)
		}
	}

	// operator 旧 Token 应立即失效
	opOldReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	opOldReq.Header.Set("Authorization", "Bearer "+opTok)
	opOldRec := httptest.NewRecorder()
	mux.ServeHTTP(opOldRec, opOldReq)
	if opOldRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected operator old token 401 after password reset, got %d", opOldRec.Code)
	}

	// 5. 强制下线接口使当前会话立即失效
	refreshedOp, _ := repo.GetUserByID(opUser.ID)
	opTok2, _ := auth.GenerateToken(refreshedOp, jwtSecret, time.Hour)
	flReq := httptest.NewRequest(http.MethodPost, fmt.Sprintf("/api/v1/users/%d/force-logout", opUser.ID), nil)
	flReq.Header.Set("Authorization", "Bearer "+adminTok)
	flRec := httptest.NewRecorder()
	mux.ServeHTTP(flRec, flReq)
	if flRec.Code != http.StatusOK {
		t.Fatalf("force-logout failed: %d %s", flRec.Code, flRec.Body.String())
	}
	opAfterFL := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	opAfterFL.Header.Set("Authorization", "Bearer "+opTok2)
	opAfterFLRec := httptest.NewRecorder()
	mux.ServeHTTP(opAfterFLRec, opAfterFL)
	if opAfterFLRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after force-logout, got %d", opAfterFLRec.Code)
	}

	// 6. 保护规则：禁止禁用默认 admin
	disAdminReq := httptest.NewRequest(http.MethodPut, fmt.Sprintf("/api/v1/users/%d", adminUser.ID), bytes.NewBufferString(`{"role":"admin","enabled":false}`))
	disAdminReq.Header.Set("Authorization", "Bearer "+adminTok)
	disAdminRec := httptest.NewRecorder()
	mux.ServeHTTP(disAdminRec, disAdminReq)
	if disAdminRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when disabling default admin, got %d", disAdminRec.Code)
	}
}

func TestLoginRateLimitAndSelfChangePassword(t *testing.T) {
	mux, repo, _ := setupRBACTestServer(t)

	_, err := repo.CreateUser("bob", "bob123456", model.RoleViewer)
	if err != nil {
		t.Fatalf("CreateUser bob failed: %v", err)
	}

	// 连续 5 次错误密码
	for i := 0; i < 5; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewBufferString(`{"username":"bob","password":"wrong"}`))
		req.RemoteAddr = "10.0.0.5:12345"
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d: got %d, want 401", i+1, rec.Code)
		}
	}

	// 第 6 次触发 429 限流
	req6 := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewBufferString(`{"username":"bob","password":"bob123456"}`))
	req6.RemoteAddr = "10.0.0.5:12345"
	rec6 := httptest.NewRecorder()
	mux.ServeHTTP(rec6, req6)
	if rec6.Code != http.StatusTooManyRequests {
		t.Fatalf("attempt 6: got %d, want 429, body=%s", rec6.Code, rec6.Body.String())
	}

	// 从另一 IP 正常登录并自助修改密码
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewBufferString(`{"username":"bob","password":"bob123456"}`))
	loginReq.RemoteAddr = "10.0.0.9:22222"
	loginRec := httptest.NewRecorder()
	mux.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login from clean IP failed: %d %s", loginRec.Code, loginRec.Body.String())
	}
	var loginResp struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(loginRec.Body.Bytes(), &loginResp)

	cpReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/change-password", bytes.NewBufferString(`{"old_password":"bob123456","new_password":"bobNew999"}`))
	cpReq.Header.Set("Authorization", "Bearer "+loginResp.Token)
	cpRec := httptest.NewRecorder()
	mux.ServeHTTP(cpRec, cpReq)
	if cpRec.Code != http.StatusOK {
		t.Fatalf("change-password failed: %d %s", cpRec.Code, cpRec.Body.String())
	}
	var cpResp struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(cpRec.Body.Bytes(), &cpResp)
	if cpResp.Token == "" {
		t.Fatalf("expected refreshed token on change-password")
	}

	// 旧 Token 失效，新 Token 正常
	oldMe := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	oldMe.Header.Set("Authorization", "Bearer "+loginResp.Token)
	oldMeRec := httptest.NewRecorder()
	mux.ServeHTTP(oldMeRec, oldMe)
	if oldMeRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected old token 401 after change-password, got %d", oldMeRec.Code)
	}

	newMe := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	newMe.Header.Set("Authorization", "Bearer "+cpResp.Token)
	newMeRec := httptest.NewRecorder()
	mux.ServeHTTP(newMeRec, newMe)
	if newMeRec.Code != http.StatusOK {
		t.Fatalf("expected new token 200 after change-password, got %d", newMeRec.Code)
	}
}
