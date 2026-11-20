package repository

import (
	"path/filepath"
	"testing"

	"github.com/LanceHE6/rackops/internal/db"
	"github.com/LanceHE6/rackops/internal/model"
)

func TestDeleteUserProtectsDefaultAdmin(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "user_test.db")
	database, err := db.InitDB(dbPath)
	if err != nil {
		t.Fatalf("InitDB failed: %v", err)
	}
	defer database.Close()

	repo := NewRepository(database, make([]byte, 32))

	defaultAdmin, err := repo.GetUserByUsername("admin")
	if err != nil {
		t.Fatalf("GetUserByUsername(admin) failed: %v", err)
	}

	// Create a second admin and a viewer
	otherAdmin, err := repo.CreateUser("admin2", "pass1234", model.RoleAdmin)
	if err != nil {
		t.Fatalf("CreateUser(admin2) failed: %v", err)
	}
	viewer, err := repo.CreateUser("viewer1", "pass1234", model.RoleViewer)
	if err != nil {
		t.Fatalf("CreateUser(viewer1) failed: %v", err)
	}

	// Default admin must NOT be deletable even when another admin exists
	if err := repo.DeleteUser(defaultAdmin.ID); err == nil {
		t.Fatal("expected error deleting default admin account, got nil")
	}

	// Other admin can be deleted when default admin remains
	if err := repo.DeleteUser(otherAdmin.ID); err != nil {
		t.Fatalf("expected deleting secondary admin to succeed, got: %v", err)
	}

	// Viewer can be deleted
	if err := repo.DeleteUser(viewer.ID); err != nil {
		t.Fatalf("expected deleting viewer to succeed, got: %v", err)
	}
}
