package api

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LanceHE6/rackops/internal/audit"
	"github.com/LanceHE6/rackops/internal/auth"
	"github.com/LanceHE6/rackops/internal/collector"
	"github.com/LanceHE6/rackops/internal/console"
	"github.com/LanceHE6/rackops/internal/crypto"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

type undoEntry struct {
	kind    string // rack / row
	rack    *model.RackSnapshot
	row     *model.RowSnapshot
	expires time.Time
}

type Server struct {
	repo         *repository.Repository
	auditor      *audit.Auditor
	engine       *collector.Engine
	console      *console.ConsoleService
	jwtSecret    []byte
	loginLimiter *auth.LoginRateLimiter

	undoMu    sync.Mutex
	undoStore map[string]undoEntry
}

func NewServer(repo *repository.Repository, auditor *audit.Auditor, engine *collector.Engine, cs *console.ConsoleService, jwtSecret []byte) *Server {
	return &Server{
		repo:         repo,
		auditor:      auditor,
		engine:       engine,
		console:      cs,
		jwtSecret:    jwtSecret,
		loginLimiter: auth.NewLoginRateLimiter(5, 15*time.Minute, 5*time.Minute),
		undoStore:    make(map[string]undoEntry),
	}
}

// storeUndo 将删除快照暂存在服务端（10 分钟有效），返回撤销令牌。
// 快照含凭据密文，不下发到浏览器，撤销时凭令牌取回。
func (s *Server) storeUndo(kind string, rack *model.RackSnapshot, row *model.RowSnapshot) string {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	token := hex.EncodeToString(buf)

	s.undoMu.Lock()
	defer s.undoMu.Unlock()
	now := time.Now()
	for k, e := range s.undoStore {
		if now.After(e.expires) {
			delete(s.undoStore, k)
		}
	}
	s.undoStore[token] = undoEntry{kind: kind, rack: rack, row: row, expires: now.Add(10 * time.Minute)}
	return token
}

func (s *Server) takeUndo(token, kind string) (undoEntry, bool) {
	s.undoMu.Lock()
	defer s.undoMu.Unlock()
	e, ok := s.undoStore[token]
	if !ok || e.kind != kind || time.Now().After(e.expires) {
		return undoEntry{}, false
	}
	delete(s.undoStore, token)
	return e, true
}

func (s *Server) requirePerm(w http.ResponseWriter, r *http.Request, perm model.Permission) bool {
	claims := auth.GetUserClaims(r)
	if claims == nil || !claims.HasPermission(perm) {
		writeError(w, http.StatusForbidden, "权限不足：需要 "+string(perm)+" 权限")
		return false
	}
	return true
}

func (s *Server) requireAdmin(w http.ResponseWriter, r *http.Request) bool {
	return s.requirePerm(w, r, model.PermUserManage)
}

func (s *Server) RegisterRoutes(mux *http.ServeMux) {
	// 公开路由
	mux.HandleFunc("/api/v1/auth/login", s.handleLogin)
	mux.HandleFunc("/api/v1/auth/logout", s.handleLogout)

	// 需要鉴权的路由包裹（绑定 UserLoader 实时校验启用状态、会话版本与最新权限）
	authWrapper := auth.AuthMiddleware(s.jwtSecret, s.repo.GetUserByID)

	mux.Handle("/api/v1/auth/me", authWrapper(http.HandlerFunc(s.handleMe)))
	mux.Handle("/api/v1/auth/change-password", authWrapper(http.HandlerFunc(s.handleChangePassword)))
	mux.Handle("/api/v1/rbac/meta", authWrapper(http.HandlerFunc(s.handleRBACMeta)))

	// 拓扑相关
	mux.Handle("/api/v1/topology/rows", authWrapper(http.HandlerFunc(s.handleRows)))
	mux.Handle("/api/v1/topology/rows/", authWrapper(http.HandlerFunc(s.handleRowDetail)))
	mux.Handle("/api/v1/topology/racks/", authWrapper(http.HandlerFunc(s.handleRackDetail)))
	mux.Handle("/api/v1/topology/layout/apply", authWrapper(http.HandlerFunc(s.handleLayoutApply)))

	// 网络拓扑图
	mux.Handle("/api/v1/network-topology", authWrapper(http.HandlerFunc(s.handleNetworkTopology)))
	mux.Handle("/api/v1/network-topology/layout", authWrapper(http.HandlerFunc(s.handleNetworkTopologyLayout)))

	// 网口与接线
	mux.Handle("/api/v1/ports/summary", authWrapper(http.HandlerFunc(s.handlePortSummaries)))
	mux.Handle("/api/v1/ports/all", authWrapper(http.HandlerFunc(s.handleAllPorts)))
	mux.Handle("/api/v1/ports/sync", authWrapper(http.HandlerFunc(s.handleSyncPorts)))
	mux.Handle("/api/v1/ports/", authWrapper(http.HandlerFunc(s.handlePortDetail)))
	mux.Handle("/api/v1/port-templates", authWrapper(http.HandlerFunc(s.handlePortTemplates)))
	mux.Handle("/api/v1/links/discover", authWrapper(http.HandlerFunc(s.handleDiscoverLinks)))
	mux.Handle("/api/v1/links/apply-discovered", authWrapper(http.HandlerFunc(s.handleApplyDiscoveredLinks)))
	mux.Handle("/api/v1/links", authWrapper(http.HandlerFunc(s.handleLinks)))
	mux.Handle("/api/v1/links/", authWrapper(http.HandlerFunc(s.handleLinkDetail)))

	// 设备管理
	mux.Handle("/api/v1/devices", authWrapper(http.HandlerFunc(s.handleDevices)))
	mux.Handle("/api/v1/devices/", authWrapper(http.HandlerFunc(s.handleDeviceDetail)))
	mux.Handle("/api/v1/devices/search", authWrapper(http.HandlerFunc(s.handleSearchDevices)))
	mux.Handle("/api/v1/devices/collect", authWrapper(http.HandlerFunc(s.handleTriggerCollect)))
	mux.Handle("/api/v1/devices/verify-connection", authWrapper(http.HandlerFunc(s.handleVerifyDeviceConnection)))

	// 控制台 WebSocket（WebSSH）
	mux.Handle("/api/v1/console/webssh", authWrapper(http.HandlerFunc(s.console.HandleWebSSH)))

	// 标签列表（所有登录用户可读）
	mux.Handle("/api/v1/tags", authWrapper(http.HandlerFunc(s.handleTags)))

	mux.Handle("/api/v1/alerts/ignored", authWrapper(http.HandlerFunc(s.handleListIgnoredAlerts)))
	mux.Handle("/api/v1/alerts/resolved", authWrapper(http.HandlerFunc(s.handleListResolvedAlerts)))

	// 审计日志（需要 audit:read）
	mux.Handle("/api/v1/audit-logs", authWrapper(auth.RequirePermission(model.PermAuditRead)(http.HandlerFunc(s.handleListAuditLogs))))

	// 用户与权限管理、标签与告警处置（细粒度权限校验）
	userManageWrapper := auth.RequirePermission(model.PermUserManage)
	tagWriteWrapper := auth.RequirePermission(model.PermTagWrite)
	alertManageWrapper := auth.RequirePermission(model.PermAlertManage)
	mux.Handle("/api/v1/users", authWrapper(userManageWrapper(http.HandlerFunc(s.handleUsers))))
	mux.Handle("/api/v1/users/", authWrapper(userManageWrapper(http.HandlerFunc(s.handleUserDetail))))
	mux.Handle("/api/v1/tags/", authWrapper(tagWriteWrapper(http.HandlerFunc(s.handleTagDetail))))
	mux.Handle("/api/v1/alerts/ignore", authWrapper(alertManageWrapper(http.HandlerFunc(s.handleIgnoreAlert))))
	mux.Handle("/api/v1/alerts/ignore/", authWrapper(alertManageWrapper(http.HandlerFunc(s.handleRestoreAlert))))
	mux.Handle("/api/v1/alerts/resolve", authWrapper(alertManageWrapper(http.HandlerFunc(s.handleResolveAlert))))
	mux.Handle("/api/v1/alerts/resolve/", authWrapper(alertManageWrapper(http.HandlerFunc(s.handleUnresolveAlert))))
}

// 统一 JSON 返回工具
func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func extractClientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		if idx := strings.Index(xff, ","); idx > 0 {
			return strings.TrimSpace(xff[:idx])
		}
		return xff
	}
	if idx := strings.LastIndex(r.RemoteAddr, ":"); idx > 0 {
		return r.RemoteAddr[:idx]
	}
	return r.RemoteAddr
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     "rackops_token",
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
	writeJSON(w, http.StatusOK, map[string]string{"message": "logged out"})
}

func (s *Server) handleRBACMeta(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"roles":       model.AllRolesMeta(),
		"permissions": model.AllPermissionsMeta(),
	})
}

// Auth Handlers
func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	username := strings.TrimSpace(req.Username)
	limitKey := extractClientIP(r) + ":" + strings.ToLower(username)
	if s.loginLimiter != nil {
		if allowed, retryAfter := s.loginLimiter.Check(limitKey); !allowed {
			secs := int(retryAfter.Seconds()) + 1
			writeError(w, http.StatusTooManyRequests, fmt.Sprintf("登录失败次数过多，请 %d 秒后重试", secs))
			return
		}
	}

	user, err := s.repo.GetUserByUsername(username)
	if err != nil || !crypto.CheckPassword(req.Password, user.PasswordHash) {
		if s.loginLimiter != nil {
			s.loginLimiter.RecordFailure(limitKey)
		}
		s.auditor.Log(r, "login", "user", 0, username, map[string]string{"reason": "wrong credentials"}, "failure")
		writeError(w, http.StatusUnauthorized, "用户名或密码错误")
		return
	}
	if !user.Enabled {
		s.auditor.Log(r, "login", "user", user.ID, user.Username, map[string]string{"reason": "account disabled"}, "failure")
		writeError(w, http.StatusForbidden, "账号已被禁用")
		return
	}

	if s.loginLimiter != nil {
		s.loginLimiter.Reset(limitKey)
	}
	_ = s.repo.TouchUserLastLogin(user.ID)
	now := time.Now()
	user.LastLoginAt = &now
	user.HydratePermissions()

	token, err := auth.GenerateToken(user, s.jwtSecret, 24*time.Hour)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to generate token")
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     "rackops_token",
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   86400,
	})

	s.auditor.Log(r, "login", "user", user.ID, user.Username, nil, "success")
	writeJSON(w, http.StatusOK, map[string]any{
		"token": token,
		"user":  user,
	})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	claims := auth.GetUserClaims(r)
	if claims == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	user, err := s.repo.GetUserByID(claims.UserID)
	if err != nil {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	writeJSON(w, http.StatusOK, user)
}

func (s *Server) handleChangePassword(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	claims := auth.GetUserClaims(r)
	var req struct {
		OldPassword string `json:"old_password"`
		NewPassword string `json:"new_password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body")
		return
	}
	user, err := s.repo.GetUserByID(claims.UserID)
	if err != nil {
		writeError(w, http.StatusNotFound, "用户不存在")
		return
	}
	if !crypto.CheckPassword(req.OldPassword, user.PasswordHash) {
		writeError(w, http.StatusBadRequest, "旧密码错误")
		return
	}
	if len(req.NewPassword) < 6 {
		writeError(w, http.StatusBadRequest, "新密码长度不能少于 6 位")
		return
	}
	if req.OldPassword == req.NewPassword {
		writeError(w, http.StatusBadRequest, "新密码不能与旧密码相同")
		return
	}
	updated, err := s.repo.ChangeUserPassword(user.ID, req.NewPassword)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// 改密后递增了 token_version，为当前端签发新 Token 实现无缝续期，其他设备旧会话自动失效
	newToken, err := auth.GenerateToken(updated, s.jwtSecret, 24*time.Hour)
	if err == nil {
		http.SetCookie(w, &http.Cookie{
			Name:     "rackops_token",
			Value:    newToken,
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   86400,
		})
	}
	s.auditor.Log(r, "change_password", "user", user.ID, user.Username, nil, "success")
	writeJSON(w, http.StatusOK, map[string]any{
		"message": "密码修改成功",
		"token":   newToken,
		"user":    updated,
	})
}

// Topology Handlers
func (s *Server) handleRows(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		rows, err := s.repo.ListRoomRows()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, rows)
	case http.MethodPost:
		if !s.requirePerm(w, r, model.PermTopologyWrite) {
			return
		}
		var req struct {
			Name           string `json:"name"`
			SortOrder      int    `json:"sort_order"`
			RackCount      int    `json:"rack_count"`
			DefaultUHeight int    `json:"default_u_height"`
			AisleDirection string `json:"aisle_direction"`
			FrontDir       string `json:"front_dir"`
			ViewSide       string `json:"view_side"`
			Prefix         string `json:"prefix"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body")
			return
		}
		if req.FrontDir == "" {
			req.FrontDir = "up"
		}
		if req.ViewSide == "" {
			req.ViewSide = "back"
		}
		row, err := s.repo.CreateRoomRow(req.Name, req.SortOrder, req.RackCount, req.DefaultUHeight, req.AisleDirection, req.FrontDir, req.ViewSide, req.Prefix)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.auditor.Log(r, "row_create", "row", row.ID, row.Name, req, "success")
		writeJSON(w, http.StatusCreated, row)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleLayoutApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermTopologyWrite) {
		return
	}
	var req repository.LayoutApply
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	if req.IsEmpty() {
		writeJSON(w, http.StatusOK, map[string]string{"message": "nothing to apply"})
		return
	}
	if err := s.repo.ApplyLayout(req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "layout_apply", "topology", 0, "room", req, "success")
	rows, err := s.repo.ListRoomRows()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": "布局已保存", "rows": rows})
}

func (s *Server) handleRowDetail(w http.ResponseWriter, r *http.Request) {
	path := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/topology/rows/"), "/")
	parts := strings.Split(path, "/")
	if len(parts) == 0 || parts[0] == "" {
		writeError(w, http.StatusBadRequest, "invalid row path")
		return
	}
	if parts[0] == "restore" {
		s.handleRowRestore(w, r)
		return
	}
	rowID, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid row id")
		return
	}

	if len(parts) > 1 {
		switch parts[1] {
		case "position":
			s.handleRowPosition(w, r, rowID)
		case "racks":
			s.handleRowRacks(w, r, rowID)
		default:
			writeError(w, http.StatusNotFound, "unknown row subpath")
		}
		return
	}

	switch r.Method {
	case http.MethodGet:
		row, err := s.repo.GetRowDetail(rowID)
		if err != nil {
			writeError(w, http.StatusNotFound, "机排不存在")
			return
		}
		writeJSON(w, http.StatusOK, row)
	case http.MethodPut:
		if !s.requirePerm(w, r, model.PermTopologyWrite) {
			return
		}
		var req struct {
			Name           string `json:"name"`
			SortOrder      int    `json:"sort_order"`
			AisleDirection string `json:"aisle_direction"`
			FrontDir       string `json:"front_dir"`
			ViewSide       string `json:"view_side"`
			Prefix         string `json:"prefix"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body")
			return
		}
		if req.FrontDir == "" {
			req.FrontDir = "up"
		}
		if req.ViewSide == "" {
			req.ViewSide = "back"
		}
		if err := s.repo.UpdateRoomRow(rowID, req.Name, req.SortOrder, req.AisleDirection, req.FrontDir, req.ViewSide, req.Prefix); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.auditor.Log(r, "row_update", "row", rowID, req.Name, req, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "updated"})
	case http.MethodDelete:
		if !s.requirePerm(w, r, model.PermTopologyWrite) {
			return
		}
		snap, err := s.repo.SnapshotRow(rowID)
		if err != nil {
			writeError(w, http.StatusNotFound, "机排不存在")
			return
		}
		if err := s.repo.DeleteRoomRow(rowID); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		token := s.storeUndo("row", nil, snap)
		s.auditor.Log(r, "row_delete", "row", rowID, snap.Row.Name, nil, "success")
		writeJSON(w, http.StatusOK, map[string]any{
			"message":    "deleted",
			"undo_token": token,
			"label":      snap.Row.Name,
		})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleRowPosition(w http.ResponseWriter, r *http.Request, rowID int64) {
	if r.Method != http.MethodPut {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermTopologyWrite) {
		return
	}
	var req struct {
		PosX float64 `json:"pos_x"`
		PosY float64 `json:"pos_y"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body")
		return
	}
	if err := s.repo.UpdateRowPosition(rowID, req.PosX, req.PosY); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.auditor.Log(r, "row_position", "row", rowID, "", req, "success")
	writeJSON(w, http.StatusOK, map[string]string{"message": "position updated"})
}

func (s *Server) handleRowRacks(w http.ResponseWriter, r *http.Request, rowID int64) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermTopologyWrite) {
		return
	}
	var req struct {
		TotalU int `json:"total_u"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	rack, err := s.repo.CreateRack(rowID, req.TotalU)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "rack_create", "rack", rack.ID, rack.Code, req, "success")
	writeJSON(w, http.StatusCreated, rack)
}

func (s *Server) handleRowRestore(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermTopologyWrite) {
		return
	}
	var req struct {
		UndoToken string `json:"undo_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body")
		return
	}
	entry, ok := s.takeUndo(req.UndoToken, "row")
	if !ok {
		writeError(w, http.StatusGone, "撤销已过期或无效")
		return
	}
	row, err := s.repo.RestoreRow(entry.row)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "row_restore", "row", row.ID, row.Name, nil, "success")
	writeJSON(w, http.StatusOK, row)
}

func (s *Server) handleRackDetail(w http.ResponseWriter, r *http.Request) {
	path := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/topology/racks/"), "/")
	parts := strings.Split(path, "/")
	if len(parts) == 0 || parts[0] == "" {
		writeError(w, http.StatusBadRequest, "invalid rack path")
		return
	}
	if parts[0] == "restore" {
		s.handleRackRestore(w, r)
		return
	}
	rackID, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid rack id")
		return
	}

	if len(parts) > 1 && parts[1] == "position" {
		s.handleRackPosition(w, r, rackID)
		return
	}

	switch r.Method {
	case http.MethodGet:
		rack, err := s.repo.GetRackByID(rackID)
		if err != nil {
			writeError(w, http.StatusNotFound, "rack not found")
			return
		}
		writeJSON(w, http.StatusOK, rack)
	case http.MethodPut:
		if !s.requirePerm(w, r, model.PermTopologyWrite) {
			return
		}
		var req struct {
			Name        string `json:"name"`
			TotalU      int    `json:"total_u"`
			Description string `json:"description"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body")
			return
		}
		if err := s.repo.UpdateRack(rackID, req.Name, req.TotalU, req.Description); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "rack_update", "rack", rackID, req.Name, req, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "updated"})
	case http.MethodDelete:
		if !s.requirePerm(w, r, model.PermTopologyWrite) {
			return
		}
		snap, err := s.repo.SnapshotRack(rackID)
		if err != nil {
			writeError(w, http.StatusNotFound, "机柜不存在")
			return
		}
		if err := s.repo.DeleteRack(rackID); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		token := s.storeUndo("rack", snap, nil)
		s.auditor.Log(r, "rack_delete", "rack", rackID, snap.Rack.Code, nil, "success")
		writeJSON(w, http.StatusOK, map[string]any{
			"message":    "deleted",
			"undo_token": token,
			"label":      snap.Rack.Code,
		})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleRackPosition(w http.ResponseWriter, r *http.Request, rackID int64) {
	if r.Method != http.MethodPut {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermTopologyWrite) {
		return
	}
	var req struct {
		RelX float64 `json:"rel_x"`
		RelY float64 `json:"rel_y"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body")
		return
	}
	if err := s.repo.UpdateRackPosition(rackID, req.RelX, req.RelY); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.auditor.Log(r, "rack_position", "rack", rackID, "", req, "success")
	writeJSON(w, http.StatusOK, map[string]string{"message": "position updated"})
}

func (s *Server) handleRackRestore(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermTopologyWrite) {
		return
	}
	var req struct {
		UndoToken string `json:"undo_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body")
		return
	}
	entry, ok := s.takeUndo(req.UndoToken, "rack")
	if !ok {
		writeError(w, http.StatusGone, "撤销已过期或无效")
		return
	}
	rack, err := s.repo.RestoreRack(entry.rack)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "rack_restore", "rack", rack.ID, rack.Code, nil, "success")
	writeJSON(w, http.StatusOK, rack)
}

func parseMountStatusQuery(r *http.Request) (string, error) {
	ms := strings.TrimSpace(r.URL.Query().Get("mount_status"))
	if ms == "" {
		return model.MountStatusMounted, nil
	}
	switch ms {
	case model.MountStatusMounted, model.MountStatusUnmounted, "all":
		return ms, nil
	default:
		return "", fmt.Errorf("无效的 mount_status 参数，允许值: mounted/unmounted/all")
	}
}

// Device Handlers
func (s *Server) handleDevices(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		ms, err := parseMountStatusQuery(r)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		devices, err := s.repo.ListAllDevices(ms)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, devices)
	case http.MethodPost:
		if !s.requirePerm(w, r, model.PermDeviceWrite) {
			return
		}
		var req struct {
			RackID              int64            `json:"rack_id"`
			StartU              int              `json:"start_u"`
			UHeight             int              `json:"u_height"`
			Type                model.DeviceType `json:"type"`
			SubBrand            string           `json:"sub_brand"`
			RearLayout          string           `json:"rear_layout"`
			Name                string           `json:"name"`
			Hostname            string           `json:"hostname"`
			AssetTag            string           `json:"asset_tag"`
			Vendor              string           `json:"vendor"`
			Model               string           `json:"model"`
			SerialNumber        string           `json:"serial_number"`
			MgmtIP              string           `json:"mgmt_ip"`
			SpBIP               string           `json:"sp_b_ip"`
			BmcIP               string           `json:"bmc_ip"`
			Notes               string           `json:"notes"`
			Owner               string           `json:"owner"`
			EstimatedPowerWatts *float64         `json:"estimated_power_watts"`
			PowerDisplayMode    string           `json:"power_display_mode"`
			TagIDs              *[]int64         `json:"tag_ids"`
			Credential          *struct {
				BmcProtocol       string `json:"bmc_protocol"`
				BmcPort           int    `json:"bmc_port"`
				BmcUser           string `json:"bmc_user"`
				BmcPassword       string `json:"bmc_password"`
				ClearBmcPassword  bool   `json:"clear_bmc_password"`
				TerminalProtocol  string `json:"terminal_protocol"`
				SSHPort           int    `json:"ssh_port"`
				SSHUser           string `json:"ssh_user"`
				SSHAuthType       string `json:"ssh_auth_type"`
				SSHSecret         string `json:"ssh_secret"`
				ClearSSHSecret    bool   `json:"clear_ssh_secret"`
				SpBSSHPort        int    `json:"sp_b_ssh_port"`
				SpBSSHUser        string `json:"sp_b_ssh_user"`
				SpBSSHSecret      string `json:"sp_b_ssh_secret"`
				ClearSpBSSHSecret bool   `json:"clear_sp_b_ssh_secret"`
			} `json:"credential"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		if req.UHeight <= 0 {
			req.UHeight = 1
		}
		dev := &model.Device{
			RackID:              req.RackID,
			StartU:              req.StartU,
			UHeight:             req.UHeight,
			Type:                req.Type,
			SubBrand:            req.SubBrand,
			RearLayout:          req.RearLayout,
			Name:                req.Name,
			Hostname:            req.Hostname,
			AssetTag:            req.AssetTag,
			Vendor:              req.Vendor,
			Model:               req.Model,
			SerialNumber:        req.SerialNumber,
			MgmtIP:              req.MgmtIP,
			SpBIP:               req.SpBIP,
			BmcIP:               req.BmcIP,
			Notes:               req.Notes,
			Owner:               req.Owner,
			EstimatedPowerWatts: req.EstimatedPowerWatts,
			PowerDisplayMode:    req.PowerDisplayMode,
		}
		var cred *model.DeviceCredential
		if req.Credential != nil {
			cred = &model.DeviceCredential{
				BmcProtocol:       req.Credential.BmcProtocol,
				BmcPort:           req.Credential.BmcPort,
				BmcUser:           req.Credential.BmcUser,
				BmcPasswordMask:   req.Credential.BmcPassword,
				TerminalProtocol:  req.Credential.TerminalProtocol,
				SSHPort:           req.Credential.SSHPort,
				SSHUser:           req.Credential.SSHUser,
				SSHAuthType:       req.Credential.SSHAuthType,
				SSHSecretMask:     req.Credential.SSHSecret,
				SpBSSHPort:        req.Credential.SpBSSHPort,
				SpBSSHUser:        req.Credential.SpBSSHUser,
				SpBSSHSecretMask:  req.Credential.SpBSSHSecret,
				ClearSpBSSHSecret: req.Credential.ClearSpBSSHSecret,
			}
		}

		created, err := s.repo.CreateDevice(dev, cred)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if req.TagIDs != nil {
			if err := s.repo.SetDeviceTags(created.ID, *req.TagIDs); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
		}

		if req.Credential != nil {
			if req.Credential.BmcPassword != "" {
				req.Credential.BmcPassword = "******"
			}
			if req.Credential.SSHSecret != "" {
				req.Credential.SSHSecret = "******"
			}
			if req.Credential.SpBSSHSecret != "" {
				req.Credential.SpBSSHSecret = "******"
			}
		}
		s.auditor.Log(r, "device_create", "device", created.ID, created.Name, req, "success")
		// 异步触发一次即时探测
		if s.engine != nil {
			go func(id int64) {
				_ = s.engine.CollectDevice(id)
			}(created.ID)
		}

		writeJSON(w, http.StatusCreated, created)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleTags(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		tags, err := s.repo.ListTags()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, tags)
	case http.MethodPost:
		if !s.requirePerm(w, r, model.PermTagWrite) {
			return
		}
		var req struct {
			Name  string `json:"name"`
			Color string `json:"color"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		tag, err := s.repo.CreateTag(req.Name, req.Color)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "tag_create", "tag", tag.ID, tag.Name, req, "success")
		writeJSON(w, http.StatusCreated, tag)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleTagDetail(w http.ResponseWriter, r *http.Request) {
	idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/tags/"), "/")
	tagID, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid tag id")
		return
	}
	switch r.Method {
	case http.MethodPut:
		var req struct {
			Name  string `json:"name"`
			Color string `json:"color"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		if err := s.repo.UpdateTag(tagID, req.Name, req.Color); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "tag_update", "tag", tagID, req.Name, req, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "标签已更新"})
	case http.MethodDelete:
		if err := s.repo.DeleteTag(tagID); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "tag_delete", "tag", tagID, "", nil, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "标签已删除"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleDeviceDetail(w http.ResponseWriter, r *http.Request) {
	rest := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/devices/"), "/")
	parts := strings.Split(rest, "/")
	deviceID, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid device id")
		return
	}
	// /devices/{id}/ports
	if len(parts) > 1 && parts[1] == "ports" {
		s.handleDevicePorts(w, r, deviceID)
		return
	}
	// /devices/{id}/bonds
	if len(parts) > 1 && parts[1] == "bonds" {
		s.handleDeviceBonds(w, r, deviceID)
		return
	}
	// /devices/{id}/unmount
	if len(parts) > 1 && parts[1] == "unmount" {
		s.handleDeviceUnmount(w, r, deviceID)
		return
	}
	// /devices/{id}/mount
	if len(parts) > 1 && parts[1] == "mount" {
		s.handleDeviceMount(w, r, deviceID)
		return
	}
	// /devices/{id}/environment (服务器环境信息按需探测)
	if len(parts) > 1 && parts[1] == "environment" {
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		if s.engine == nil {
			if _, err := s.repo.GetDeviceByID(deviceID); err != nil {
				writeError(w, http.StatusNotFound, "device not found")
				return
			}
			writeJSON(w, http.StatusOK, &model.DeviceEnvironment{
				DeviceID:        deviceID,
				Architecture:    collector.EnvNA,
				OSVersion:       collector.EnvNA,
				DeployerVersion: collector.EnvNA,
				MCloudVersion:   collector.EnvNA,
				MDBSVersion:     collector.EnvNA,
			})
			return
		}
		env, err := s.engine.ProbeDeviceEnvironment(r.Context(), deviceID)
		if err != nil {
			writeError(w, http.StatusNotFound, "device not found")
			return
		}
		writeJSON(w, http.StatusOK, env)
		return
	}
	// /devices/{id}/move
	if len(parts) > 1 && parts[1] == "move" {
		s.handleDeviceMove(w, r, deviceID)
		return
	}
	// /devices/{id}/credential (限 admin 读取明文凭据，用于编辑弹窗回显与原密码修改)
	if len(parts) > 1 && parts[1] == "credential" {
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		if !s.requirePerm(w, r, model.PermDeviceCredential) {
			return
		}
		if _, err := s.repo.GetDeviceByID(deviceID); err != nil {
			writeError(w, http.StatusNotFound, "device not found")
			return
		}
		_, bmcPass, sshSecret, spBSSHSecret, err := s.repo.GetDecryptedDeviceCredentialFull(deviceID)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				writeJSON(w, http.StatusOK, map[string]string{
					"bmc_password":    "",
					"ssh_secret":      "",
					"sp_b_ssh_secret": "",
				})
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{
			"bmc_password":    bmcPass,
			"ssh_secret":      sshSecret,
			"sp_b_ssh_secret": spBSSHSecret,
		})
		return
	}

	switch r.Method {
	case http.MethodGet:
		dev, err := s.repo.GetDeviceByID(deviceID)
		if err != nil {
			writeError(w, http.StatusNotFound, "device not found")
			return
		}
		writeJSON(w, http.StatusOK, dev)
	case http.MethodPut:
		if !s.requirePerm(w, r, model.PermDeviceWrite) {
			return
		}
		var req struct {
			RackID              int64            `json:"rack_id"`
			StartU              int              `json:"start_u"`
			UHeight             int              `json:"u_height"`
			Type                model.DeviceType `json:"type"`
			SubBrand            string           `json:"sub_brand"`
			RearLayout          string           `json:"rear_layout"`
			Name                string           `json:"name"`
			Hostname            string           `json:"hostname"`
			AssetTag            string           `json:"asset_tag"`
			Vendor              string           `json:"vendor"`
			Model               string           `json:"model"`
			SerialNumber        string           `json:"serial_number"`
			MgmtIP              string           `json:"mgmt_ip"`
			SpBIP               string           `json:"sp_b_ip"`
			BmcIP               string           `json:"bmc_ip"`
			Notes               string           `json:"notes"`
			Owner               string           `json:"owner"`
			EstimatedPowerWatts *float64         `json:"estimated_power_watts"`
			PowerDisplayMode    string           `json:"power_display_mode"`
			TagIDs              *[]int64         `json:"tag_ids"`
			Credential          *struct {
				BmcProtocol       string `json:"bmc_protocol"`
				BmcPort           int    `json:"bmc_port"`
				BmcUser           string `json:"bmc_user"`
				BmcPassword       string `json:"bmc_password"`
				ClearBmcPassword  bool   `json:"clear_bmc_password"`
				TerminalProtocol  string `json:"terminal_protocol"`
				SSHPort           int    `json:"ssh_port"`
				SSHUser           string `json:"ssh_user"`
				SSHAuthType       string `json:"ssh_auth_type"`
				SSHSecret         string `json:"ssh_secret"`
				ClearSSHSecret    bool   `json:"clear_ssh_secret"`
				SpBSSHPort        int    `json:"sp_b_ssh_port"`
				SpBSSHUser        string `json:"sp_b_ssh_user"`
				SpBSSHSecret      string `json:"sp_b_ssh_secret"`
				ClearSpBSSHSecret bool   `json:"clear_sp_b_ssh_secret"`
			} `json:"credential"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		dev := &model.Device{
			ID:                  deviceID,
			RackID:              req.RackID,
			StartU:              req.StartU,
			UHeight:             req.UHeight,
			Type:                req.Type,
			SubBrand:            req.SubBrand,
			RearLayout:          req.RearLayout,
			Name:                req.Name,
			Hostname:            req.Hostname,
			AssetTag:            req.AssetTag,
			Vendor:              req.Vendor,
			Model:               req.Model,
			SerialNumber:        req.SerialNumber,
			MgmtIP:              req.MgmtIP,
			SpBIP:               req.SpBIP,
			BmcIP:               req.BmcIP,
			Notes:               req.Notes,
			Owner:               req.Owner,
			EstimatedPowerWatts: req.EstimatedPowerWatts,
			PowerDisplayMode:    req.PowerDisplayMode,
		}
		var cred *model.DeviceCredential
		if req.Credential != nil {
			cred = &model.DeviceCredential{
				BmcProtocol:       req.Credential.BmcProtocol,
				BmcPort:           req.Credential.BmcPort,
				BmcUser:           req.Credential.BmcUser,
				BmcPasswordMask:   req.Credential.BmcPassword,
				ClearBmcPassword:  req.Credential.ClearBmcPassword,
				TerminalProtocol:  req.Credential.TerminalProtocol,
				SSHPort:           req.Credential.SSHPort,
				SSHUser:           req.Credential.SSHUser,
				SSHAuthType:       req.Credential.SSHAuthType,
				SSHSecretMask:     req.Credential.SSHSecret,
				ClearSSHSecret:    req.Credential.ClearSSHSecret,
				SpBSSHPort:        req.Credential.SpBSSHPort,
				SpBSSHUser:        req.Credential.SpBSSHUser,
				SpBSSHSecretMask:  req.Credential.SpBSSHSecret,
				ClearSpBSSHSecret: req.Credential.ClearSpBSSHSecret,
			}
		}
		if err := s.repo.UpdateDevice(dev, cred); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if req.TagIDs != nil {
			if err := s.repo.SetDeviceTags(deviceID, *req.TagIDs); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
		if req.Credential != nil {
			if req.Credential.BmcPassword != "" {
				req.Credential.BmcPassword = "******"
			}
			if req.Credential.SSHSecret != "" {
				req.Credential.SSHSecret = "******"
			}
			if req.Credential.SpBSSHSecret != "" {
				req.Credential.SpBSSHSecret = "******"
			}
		}
		s.auditor.Log(r, "device_update", "device", deviceID, dev.Name, req, "success")
		if s.engine != nil && dev.MountStatus == model.MountStatusMounted {
			go func(id int64) {
				_ = s.engine.CollectDevice(id)
			}(deviceID)
		}
		writeJSON(w, http.StatusOK, map[string]string{"message": "updated"})
	case http.MethodDelete:
		if !s.requirePerm(w, r, model.PermDeviceWrite) {
			return
		}
		dev, _ := s.repo.GetDeviceByID(deviceID)
		devName := ""
		if dev != nil {
			devName = dev.Name
		}
		if err := s.repo.DeleteDevice(deviceID); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		s.auditor.Log(r, "device_delete", "device", deviceID, devName, nil, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "deleted"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleDeviceMove(w http.ResponseWriter, r *http.Request, deviceID int64) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermDeviceWrite) {
		return
	}
	var req struct {
		TargetRackID int64  `json:"target_rack_id"`
		TargetStartU int    `json:"target_start_u"`
		LinkAction   string `json:"link_action"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	if req.TargetRackID <= 0 {
		writeError(w, http.StatusBadRequest, "target_rack_id required")
		return
	}
	if req.TargetStartU < 1 {
		writeError(w, http.StatusBadRequest, "target_start_u must be at least 1")
		return
	}
	res, err := s.repo.MoveDevice(deviceID, req.TargetRackID, req.TargetStartU, req.LinkAction)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "device_move", "device", deviceID, res.DeviceName, res, "success")
	writeJSON(w, http.StatusOK, map[string]any{
		"message": "moved",
		"result":  res,
	})
}

func (s *Server) handleDeviceUnmount(w http.ResponseWriter, r *http.Request, deviceID int64) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermDeviceWrite) {
		return
	}
	var req struct {
		Note      string `json:"note"`
		UnlinkAll *bool  `json:"unlink_all"`
	}
	if r.Body != nil {
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
	}
	unlinkAll := true
	if req.UnlinkAll != nil {
		unlinkAll = *req.UnlinkAll
	}
	res, err := s.repo.UnmountDevice(deviceID, req.Note, unlinkAll)
	if err != nil {
		if err.Error() == "device not found" {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "device_unmount", "device", deviceID, res.DeviceName, res, "success")
	writeJSON(w, http.StatusOK, map[string]any{
		"message": "unmounted",
		"result":  res,
	})
}

func (s *Server) handleDeviceMount(w http.ResponseWriter, r *http.Request, deviceID int64) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermDeviceWrite) {
		return
	}
	var req struct {
		TargetRackID int64 `json:"target_rack_id"`
		TargetStartU int   `json:"target_start_u"`
		UHeight      int   `json:"u_height"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	if req.TargetRackID <= 0 {
		writeError(w, http.StatusBadRequest, "target_rack_id required")
		return
	}
	if req.TargetStartU < 1 {
		writeError(w, http.StatusBadRequest, "target_start_u must be at least 1")
		return
	}
	res, err := s.repo.MountDevice(deviceID, req.TargetRackID, req.TargetStartU, req.UHeight)
	if err != nil {
		if err.Error() == "device not found" {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "device_mount", "device", deviceID, res.DeviceName, res, "success")
	if s.engine != nil {
		go func(id int64) {
			_ = s.engine.CollectDevice(id)
		}(deviceID)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"message": "mounted",
		"result":  res,
	})
}

func (s *Server) handleSearchDevices(w http.ResponseWriter, r *http.Request) {
	ms, err := parseMountStatusQuery(r)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, []*model.Device{})
		return
	}
	devices, err := s.repo.SearchDevices(q, ms)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, devices)
}

func (s *Server) handleTriggerCollect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermDeviceWrite) {
		return
	}

	deviceIDStr := r.URL.Query().Get("device_id")
	if deviceIDStr != "" {
		id, err := strconv.ParseInt(deviceIDStr, 10, 64)
		if err == nil {
			if dev, getErr := s.repo.GetDeviceByID(id); getErr == nil && dev != nil && dev.MountStatus == model.MountStatusUnmounted {
				writeError(w, http.StatusBadRequest, "设备已下架，不支持采集")
				return
			}
			if s.engine != nil {
				go func(dID int64) {
					_ = s.engine.CollectDevice(dID)
				}(id)
			}
			s.auditor.Log(r, "collect_refresh", "device", id, "", nil, "success")
			writeJSON(w, http.StatusOK, map[string]string{"message": "single device collect triggered"})
			return
		}
	}

	if s.engine != nil {
		go s.engine.CollectAll()
	}
	s.auditor.Log(r, "collect_refresh", "system", 0, "all_devices", nil, "success")
	writeJSON(w, http.StatusOK, map[string]string{"message": "full room collect triggered"})
}

func (s *Server) handleVerifyDeviceConnection(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.requirePerm(w, r, model.PermDeviceWrite) {
		return
	}
	var req collector.VerifyConnectionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	if s.engine == nil {
		writeJSON(w, http.StatusOK, collector.VerifyConnectionResult{OK: false, Message: "采集引擎未初始化"})
		return
	}
	res := s.engine.VerifyConnection(r.Context(), req)
	writeJSON(w, http.StatusOK, res)
}

// Audit Log Handlers
func parseAuditTimeParam(raw string, isEnd bool) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.In(time.Local).Format("2006-01-02 15:04:05"), nil
		}
	}
	for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02 15:04:05"} {
		if t, err := time.ParseInLocation(layout, s, time.Local); err == nil {
			return t.Format("2006-01-02 15:04:05"), nil
		}
	}
	for _, layout := range []string{"2006-01-02T15:04", "2006-01-02 15:04"} {
		if t, err := time.ParseInLocation(layout, s, time.Local); err == nil {
			if isEnd {
				t = t.Add(59 * time.Second)
			}
			return t.Format("2006-01-02 15:04:05"), nil
		}
	}
	if t, err := time.ParseInLocation("2006-01-02", s, time.Local); err == nil {
		if isEnd {
			t = t.Add(23*time.Hour + 59*time.Minute + 59*time.Second)
		}
		return t.Format("2006-01-02 15:04:05"), nil
	}
	return "", http.ErrNotSupported
}

func (s *Server) handleListAuditLogs(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 50
	offset := 0
	if lStr := q.Get("limit"); lStr != "" {
		if l, err := strconv.Atoi(lStr); err == nil && l > 0 {
			limit = l
		}
	}
	if oStr := q.Get("offset"); oStr != "" {
		if o, err := strconv.Atoi(oStr); err == nil && o >= 0 {
			offset = o
		}
	}

	startTime, err := parseAuditTimeParam(q.Get("start_time"), false)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid start_time format")
		return
	}
	endTime, err := parseAuditTimeParam(q.Get("end_time"), true)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid end_time format")
		return
	}

	filter := repository.AuditLogFilter{
		Keyword:    q.Get("q"),
		Action:     q.Get("action"),
		TargetType: q.Get("target_type"),
		Status:     q.Get("status"),
		StartTime:  startTime,
		EndTime:    endTime,
	}
	logs, total, err := s.repo.ListAuditLogs(limit, offset, filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	actions, targetTypes, err := s.repo.ListAuditLogFacets()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"items":        logs,
		"total":        total,
		"limit":        limit,
		"offset":       offset,
		"actions":      actions,
		"target_types": targetTypes,
	})
}

// User Handlers
func (s *Server) handleUsers(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		users, err := s.repo.ListUsers()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, users)
	case http.MethodPost:
		var req struct {
			Username          string             `json:"username"`
			DisplayName       string             `json:"display_name"`
			Department        string             `json:"department"`
			Password          string             `json:"password"`
			Role              model.Role         `json:"role"`
			CustomPermissions []model.Permission `json:"custom_permissions"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body")
			return
		}
		user, err := s.repo.CreateUserWithOptions(repository.UserCreateOptions{
			Username:          req.Username,
			DisplayName:       req.DisplayName,
			Department:        req.Department,
			Password:          req.Password,
			Role:              req.Role,
			CustomPermissions: req.CustomPermissions,
		})
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "user_create", "user", user.ID, user.Username, map[string]any{
			"role":                  user.Role,
			"display_name":          user.DisplayName,
			"department":            user.Department,
			"has_custom_permissions": user.HasCustomPermissions,
			"permissions":           user.Permissions,
		}, "success")
		writeJSON(w, http.StatusCreated, user)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleUserDetail(w http.ResponseWriter, r *http.Request) {
	rest := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/users/"), "/")
	parts := strings.Split(rest, "/")
	if len(parts) == 0 || parts[0] == "" {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	userID, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid user id")
		return
	}
	claims := auth.GetUserClaims(r)

	// POST /api/v1/users/{id}/force-logout
	if len(parts) == 2 && parts[1] == "force-logout" {
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		updated, err := s.repo.ForceLogoutUser(userID)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "user_force_logout", "user", updated.ID, updated.Username, nil, "success")
		writeJSON(w, http.StatusOK, map[string]any{
			"message": "已强制该账号下线",
			"user":    updated,
		})
		return
	}

	if len(parts) != 1 {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	switch r.Method {
	case http.MethodPut:
		var req struct {
			DisplayName             *string            `json:"display_name"`
			Department              *string            `json:"department"`
			Role                    model.Role         `json:"role"`
			Enabled                 bool               `json:"enabled"`
			NewPassword             string             `json:"new_password"`
			UpdateCustomPermissions bool               `json:"update_custom_permissions"`
			CustomPermissions       []model.Permission `json:"custom_permissions"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body")
			return
		}
		operatorID := int64(0)
		if claims != nil {
			operatorID = claims.UserID
		}
		updated, err := s.repo.UpdateUserWithOptions(userID, repository.UserUpdateOptions{
			DisplayName:       req.DisplayName,
			Department:        req.Department,
			Role:              req.Role,
			Enabled:           req.Enabled,
			NewPassword:       req.NewPassword,
			UpdateCustomPerms: req.UpdateCustomPermissions,
			CustomPermissions: req.CustomPermissions,
			OperatorUserID:    operatorID,
		})
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		// 审计脱敏：绝不记录明文密码
		s.auditor.Log(r, "user_update", "user", updated.ID, updated.Username, map[string]any{
			"display_name":           updated.DisplayName,
			"department":             updated.Department,
			"role":                   updated.Role,
			"enabled":                updated.Enabled,
			"has_custom_permissions": updated.HasCustomPermissions,
			"permissions":            updated.Permissions,
			"password_changed":       req.NewPassword != "",
		}, "success")
		writeJSON(w, http.StatusOK, map[string]any{
			"message": "updated",
			"user":    updated,
		})
	case http.MethodDelete:
		if claims != nil && claims.UserID == userID {
			writeError(w, http.StatusBadRequest, "不能删除当前登录账号")
			return
		}
		targetName := ""
		if existing, err := s.repo.GetUserByID(userID); err == nil && existing != nil {
			targetName = existing.Username
		}
		if err := s.repo.DeleteUser(userID); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "user_delete", "user", userID, targetName, nil, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "deleted"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (s *Server) handleListIgnoredAlerts(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	items, err := s.repo.ListIgnoredAlerts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleIgnoreAlert(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		AlertKey string `json:"alert_key"`
		Severity string `json:"severity"`
		Title    string `json:"title"`
		Reason   string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	claims := auth.GetUserClaims(r)
	item := model.IgnoredAlert{
		AlertKey:  req.AlertKey,
		Severity:  req.Severity,
		Title:     req.Title,
		Reason:    req.Reason,
		IgnoredBy: claims.Username,
	}
	if err := s.repo.IgnoreAlert(item); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "alert_ignore", "system", 0, req.AlertKey, item, "success")
	writeJSON(w, http.StatusOK, map[string]string{"message": "已忽略一般告警"})
}

func (s *Server) handleRestoreAlert(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	key := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/alerts/ignore/"), "/")
	if key == "" {
		writeError(w, http.StatusBadRequest, "missing alert_key")
		return
	}
	if err := s.repo.RestoreIgnoredAlert(key); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "alert_restore", "system", 0, key, nil, "success")
	writeJSON(w, http.StatusOK, map[string]string{"message": "已恢复告警"})
}

func (s *Server) handleListResolvedAlerts(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	items, err := s.repo.ListResolvedAlerts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) handleResolveAlert(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req struct {
		AlertKey    string `json:"alert_key"`
		Fingerprint string `json:"fingerprint"`
		Severity    string `json:"severity"`
		Title       string `json:"title"`
		Reason      string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
		return
	}
	claims := auth.GetUserClaims(r)
	item := model.ResolvedAlert{
		AlertKey:    req.AlertKey,
		Fingerprint: req.Fingerprint,
		Severity:    req.Severity,
		Title:       req.Title,
		Reason:      req.Reason,
		ResolvedBy:  claims.Username,
	}
	if err := s.repo.ResolveAlert(item); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "alert_resolve", "system", 0, req.AlertKey, item, "success")
	writeJSON(w, http.StatusOK, map[string]string{"message": "已标记恢复，相同告警将不再报警"})
}

func (s *Server) handleUnresolveAlert(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	key := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/alerts/resolve/"), "/")
	if key == "" {
		writeError(w, http.StatusBadRequest, "missing alert_key")
		return
	}
	if err := s.repo.UnresolveAlert(key); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.auditor.Log(r, "alert_unresolve", "system", 0, key, nil, "success")
	writeJSON(w, http.StatusOK, map[string]string{"message": "已重新激活告警"})
}
