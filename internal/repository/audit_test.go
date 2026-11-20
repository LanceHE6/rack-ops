package repository

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
)

func TestAuditLogSearchAndTimeFilters(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "audit_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))

	base := time.Date(2026, 11, 19, 10, 0, 0, 0, time.Local)
	rows := []struct {
		log *model.AuditLog
		ts  time.Time
	}{
		{
			log: &model.AuditLog{
				UserID: 1, Username: "alice", Role: model.RoleAdmin,
				Action: "device_create", TargetType: "device", TargetID: 10, TargetName: "Core-SW-01",
				DetailJSON: `{"mgmt_ip":"10.0.0.1"}`, ClientIP: "192.168.1.50", Status: "success",
			},
			ts: base,
		},
		{
			log: &model.AuditLog{
				UserID: 2, Username: "bob", Role: model.RoleViewer,
				Action: "login", TargetType: "user", TargetID: 2, TargetName: "bob",
				DetailJSON: `{"reason":"wrong credentials"}`, ClientIP: "172.16.5.99", Status: "failure",
			},
			ts: base.Add(30 * time.Minute),
		},
		{
			log: &model.AuditLog{
				UserID: 1, Username: "alice", Role: model.RoleAdmin,
				Action: "link_create", TargetType: "link", TargetID: 7, TargetName: "100%_link",
				DetailJSON: `{"note":"uplink_core"}`, ClientIP: "192.168.1.50", Status: "success",
			},
			ts: base.Add(2 * time.Hour),
		},
	}

	for _, item := range rows {
		_, err := database.Exec(`
			INSERT INTO audit_logs (user_id, username, role, action, target_type, target_id, target_name, detail_json, client_ip, status, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			item.log.UserID, item.log.Username, item.log.Role, item.log.Action, item.log.TargetType,
			item.log.TargetID, item.log.TargetName, item.log.DetailJSON, item.log.ClientIP, item.log.Status, item.ts)
		if err != nil {
			t.Fatalf("insert audit log failed: %v", err)
		}
	}

	// Keyword matching detail_json case-insensitively
	got, total, err := repo.ListAuditLogs(20, 0, AuditLogFilter{Keyword: "CORE-SW"})
	if err != nil || total != 1 || len(got) != 1 || got[0].TargetName != "Core-SW-01" {
		t.Fatalf("keyword target_name search failed: total=%d len=%d err=%v", total, len(got), err)
	}

	// Keyword matching client_ip
	got, total, err = repo.ListAuditLogs(20, 0, AuditLogFilter{Keyword: "172.16.5"})
	if err != nil || total != 1 || got[0].Username != "bob" {
		t.Fatalf("keyword client_ip search failed: total=%d err=%v", total, err)
	}

	// Literal % in LIKE should not match everything
	got, total, err = repo.ListAuditLogs(20, 0, AuditLogFilter{Keyword: "100%"})
	if err != nil || total != 1 || got[0].Action != "link_create" {
		t.Fatalf("escaped percent keyword search failed: total=%d err=%v", total, err)
	}

	// Structured filters
	got, total, err = repo.ListAuditLogs(20, 0, AuditLogFilter{Status: "failure", TargetType: "user"})
	if err != nil || total != 1 || got[0].Action != "login" {
		t.Fatalf("status+target_type filter failed: total=%d err=%v", total, err)
	}

	// Time range filter (10:15 ~ 11:00 should include only 10:30)
	got, total, err = repo.ListAuditLogs(20, 0, AuditLogFilter{
		StartTime: "2026-11-19 10:15:00",
		EndTime:   "2026-11-19 11:00:59",
	})
	if err != nil || total != 1 || got[0].Username != "bob" {
		t.Fatalf("time range filter failed: total=%d err=%v", total, err)
	}

	// Facets
	actions, targetTypes, err := repo.ListAuditLogFacets()
	if err != nil || len(actions) != 3 || len(targetTypes) != 3 {
		t.Fatalf("ListAuditLogFacets unexpected: actions=%v targetTypes=%v err=%v", actions, targetTypes, err)
	}
}
