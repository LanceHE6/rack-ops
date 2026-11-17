package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/LanceHE6/rackops/internal/auth"
	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

// handleDevicePorts GET /devices/{id}/ports, POST /devices/{id}/ports
func (s *Server) handleDevicePorts(w http.ResponseWriter, r *http.Request, deviceID int64) {
	switch r.Method {
	case http.MethodGet:
		ports, err := s.repo.ListPortsByDevice(deviceID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, ports)
	case http.MethodPost:
		if !s.requireAdmin(w, r) {
			return
		}
		var req struct {
			Generate  bool                     `json:"generate"`
			Card      *repository.PortCardSpec `json:"card"`
			Name      string                   `json:"name"`
			Kind      string                   `json:"kind"`
			SpeedMbps int                      `json:"speed_mbps"`
			Media     string                   `json:"media"`
			Seq       int                      `json:"seq"`
			Note      string                   `json:"note"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		if req.Card != nil {
			names, err := s.repo.CreatePortCard(deviceID, *req.Card)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			s.auditor.Log(r, "card_create", "device", deviceID, req.Card.Name, req.Card, "success")
			writeJSON(w, http.StatusCreated, map[string]any{"created": len(names), "ports": names})
			return
		}
		if req.Generate {
			n, err := s.repo.GeneratePortsFromTemplate(deviceID)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			s.auditor.Log(r, "ports_generate", "device", deviceID, "", map[string]int{"created": n}, "success")
			writeJSON(w, http.StatusOK, map[string]any{"created": n})
			return
		}
		p := &model.DevicePort{
			DeviceID:  deviceID,
			Name:      strings.TrimSpace(req.Name),
			Kind:      req.Kind,
			SpeedMbps: req.SpeedMbps,
			Media:     req.Media,
			Seq:       req.Seq,
			Source:    model.PortSrcManual,
			Note:      req.Note,
		}
		created, err := s.repo.CreatePort(p)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "port_create", "port", created.ID, created.Name, req, "success")
		writeJSON(w, http.StatusCreated, created)
	case http.MethodDelete:
		// 删除整张网卡（按端口 id 批量）
		if !s.requireAdmin(w, r) {
			return
		}
		var req struct {
			PortIDs []int64 `json:"port_ids"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		n, err := s.repo.DeletePortsByIDs(deviceID, req.PortIDs)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "card_delete", "device", deviceID, "", map[string]int{"deleted": n}, "success")
		writeJSON(w, http.StatusOK, map[string]any{"deleted": n})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// handlePortDetail PUT/DELETE /ports/{id}
func (s *Server) handlePortDetail(w http.ResponseWriter, r *http.Request) {
	idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/ports/"), "/")
	portID, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid port id")
		return
	}
	switch r.Method {
	case http.MethodPut:
		if !s.requireAdmin(w, r) {
			return
		}
		var req struct {
			Name       string `json:"name"`
			Kind       string `json:"kind"`
			SpeedMbps  int    `json:"speed_mbps"`
			Media      string `json:"media"`
			Seq        int    `json:"seq"`
			Note       string `json:"note"`
			LinkStatus string `json:"link_status"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		if err := s.repo.UpdatePort(portID, &model.DevicePort{
			Name: strings.TrimSpace(req.Name), Kind: req.Kind, SpeedMbps: req.SpeedMbps,
			Media: req.Media, Seq: req.Seq, Note: req.Note, LinkStatus: req.LinkStatus,
		}); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "port_update", "port", portID, req.Name, req, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "端口已更新"})
	case http.MethodDelete:
		if !s.requireAdmin(w, r) {
			return
		}
		if err := s.repo.DeletePort(portID); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "port_delete", "port", portID, "", nil, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "端口已删除"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// handlePortSummaries GET /ports/summary → {deviceID: {total, used}}
func (s *Server) handlePortSummaries(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	sum, err := s.repo.PortSummaries()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	out := map[string]model.PortSummary{}
	for k, v := range sum {
		out[strconv.FormatInt(k, 10)] = v
	}
	writeJSON(w, http.StatusOK, out)
}

// handleAllPorts GET /ports/all → 全部端口 + 设备/机柜几何（3D 视图按网卡建模端口）
func (s *Server) handleAllPorts(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	rows, err := s.repo.ListAllPorts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

// handlePortTemplates GET /port-templates
func (s *Server) handlePortTemplates(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	tpls, err := s.repo.ListPortTemplates()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, tpls)
}

type linkReq struct {
	APortID    int64    `json:"a_port_id"`
	BPortID    *int64   `json:"b_port_id"`
	BExternal  string   `json:"b_external"`
	CableKind  string   `json:"cable_kind"`
	CableLabel string   `json:"cable_label"`
	LengthM    *float64 `json:"length_m"`
	Status     string   `json:"status"`
	Note       string   `json:"note"`
}

func (req linkReq) toModel() *model.PortLink {
	return &model.PortLink{
		APortID:    req.APortID,
		BPortID:    req.BPortID,
		BExternal:  req.BExternal,
		CableKind:  req.CableKind,
		CableLabel: req.CableLabel,
		LengthM:    req.LengthM,
		Status:     req.Status,
		Note:       req.Note,
	}
}

// handleLinks GET /links, POST /links
func (s *Server) handleLinks(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		q := r.URL.Query()
		f := repository.LinkFilter{}
		if v, err := strconv.ParseInt(q.Get("row_id"), 10, 64); err == nil {
			f.RowID = v
		}
		if v, err := strconv.ParseInt(q.Get("rack_id"), 10, 64); err == nil {
			f.RackID = v
		}
		if v, err := strconv.ParseInt(q.Get("device_id"), 10, 64); err == nil {
			f.DeviceID = v
		}
		f.OnlyExternal = q.Get("only_external") == "1"
		f.Status = q.Get("status")
		links, err := s.repo.ListLinks(f)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, links)
	case http.MethodPost:
		if !s.requireAdmin(w, r) {
			return
		}
		var req linkReq
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		link, err := s.repo.CreateLink(req.toModel())
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "link_create", "link", link.ID, "", req, "success")
		writeJSON(w, http.StatusCreated, link)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// handleLinkDetail PUT/DELETE /links/{id}
func (s *Server) handleLinkDetail(w http.ResponseWriter, r *http.Request) {
	idStr := strings.Trim(strings.TrimPrefix(r.URL.Path, "/api/v1/links/"), "/")
	linkID, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid link id")
		return
	}
	switch r.Method {
	case http.MethodGet:
		link, err := s.repo.GetLink(linkID)
		if err != nil {
			writeError(w, http.StatusNotFound, "link not found")
			return
		}
		writeJSON(w, http.StatusOK, link)
	case http.MethodPut:
		if !s.requireAdmin(w, r) {
			return
		}
		var req linkReq
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		if err := s.repo.UpdateLink(linkID, req.toModel()); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "link_update", "link", linkID, "", req, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "链路已更新"})
	case http.MethodDelete:
		if !s.requireAdmin(w, r) {
			return
		}
		if err := s.repo.DeleteLink(linkID); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "link_delete", "link", linkID, "", nil, "success")
		writeJSON(w, http.StatusOK, map[string]string{"message": "链路已断开"})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// 供其它模块使用的辅助：确保 auth 包被引用（claims 校验已在 requireAdmin 内）
var _ = auth.GetUserClaims
