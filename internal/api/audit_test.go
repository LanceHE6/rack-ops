package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/LanceHE6/rackops/internal/audit"
	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

func TestParseAuditTimeParam(t *testing.T) {
	got, err := parseAuditTimeParam("2026-11-19T14:05", true)
	if err != nil || got != "2026-11-19 14:05:59" {
		t.Fatalf("expected 2026-11-19 14:05:59, got %q err=%v", got, err)
	}

	got, err = parseAuditTimeParam("2026-11-19T14:05", false)
	if err != nil || got != "2026-11-19 14:05:00" {
		t.Fatalf("expected 2026-11-19 14:05:00, got %q err=%v", got, err)
	}

	utc := time.Date(2026, 11, 19, 6, 30, 0, 0, time.UTC)
	got, err = parseAuditTimeParam(utc.Format(time.RFC3339), false)
	want := utc.In(time.Local).Format("2006-01-02 15:04:05")
	if err != nil || got != want {
		t.Fatalf("RFC3339 conversion mismatch: got %q want %q err=%v", got, want, err)
	}

	if _, err := parseAuditTimeParam("not-a-time", false); err == nil {
		t.Fatal("expected error for invalid timestamp")
	}
}

func TestHandleListAuditLogsFilters(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "api_audit_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := repository.NewRepository(database, make([]byte, 32))
	srv := NewServer(repo, audit.NewAuditor(repo), nil, nil, []byte("test-secret"))

	_ = repo.InsertAuditLog(&model.AuditLog{
		UserID: 1, Username: "admin", Role: model.RoleAdmin,
		Action: "rack_create", TargetType: "rack", TargetID: 1, TargetName: "R01",
		DetailJSON: `{"u":42}`, ClientIP: "127.0.0.1", Status: "success",
	})
	_ = repo.InsertAuditLog(&model.AuditLog{
		UserID: 0, Username: "guest", Role: model.RoleViewer,
		Action: "login", TargetType: "user", TargetID: 0, TargetName: "guest",
		DetailJSON: `{"reason":"bad"}`, ClientIP: "10.1.1.2", Status: "failure",
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/audit-logs?q=10.1.1.2&status=failure&action=login", nil)
	rec := httptest.NewRecorder()
	srv.handleListAuditLogs(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}

	var resp struct {
		Items       []model.AuditLog `json:"items"`
		Total       int              `json:"total"`
		Actions     []string         `json:"actions"`
		TargetTypes []string         `json:"target_types"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response failed: %v", err)
	}
	if resp.Total != 1 || len(resp.Items) != 1 || resp.Items[0].Username != "guest" {
		t.Fatalf("unexpected response items: total=%d items=%+v", resp.Total, resp.Items)
	}
	if len(resp.Actions) != 2 || len(resp.TargetTypes) != 2 {
		t.Fatalf("unexpected facets: actions=%v target_types=%v", resp.Actions, resp.TargetTypes)
	}

	badReq := httptest.NewRequest(http.MethodGet, "/api/v1/audit-logs?start_time=invalid", nil)
	badRec := httptest.NewRecorder()
	srv.handleListAuditLogs(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid start_time, got %d", badRec.Code)
	}
}
