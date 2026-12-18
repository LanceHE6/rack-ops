package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/LanceHE6/rackops/internal/model"
	"github.com/LanceHE6/rackops/internal/repository"
)

func isValidTopologyDeviceType(t string) bool {
	switch t {
	case string(model.DeviceTypeServer),
		string(model.DeviceTypeSwitch),
		string(model.DeviceTypeStorage),
		string(model.DeviceTypeOther),
		"external":
		return true
	default:
		return false
	}
}

// handleNetworkTopology GET /api/v1/network-topology
func (s *Server) handleNetworkTopology(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	q := r.URL.Query()
	var filter repository.NetworkTopologyFilter

	if rawRow := strings.TrimSpace(q.Get("row_id")); rawRow != "" {
		v, err := strconv.ParseInt(rawRow, 10, 64)
		if err != nil || v <= 0 {
			writeError(w, http.StatusBadRequest, "invalid row_id")
			return
		}
		filter.RowID = v
	}

	if rawRack := strings.TrimSpace(q.Get("rack_id")); rawRack != "" {
		v, err := strconv.ParseInt(rawRack, 10, 64)
		if err != nil || v <= 0 {
			writeError(w, http.StatusBadRequest, "invalid rack_id")
			return
		}
		filter.RackID = v
	}

	if devType := strings.TrimSpace(q.Get("device_type")); devType != "" {
		if !isValidTopologyDeviceType(devType) {
			writeError(w, http.StatusBadRequest, "invalid device_type")
			return
		}
		filter.DeviceType = devType
	}

	if plane := strings.TrimSpace(q.Get("network_plane")); plane != "" {
		if !model.IsValidNetworkPlane(plane) {
			writeError(w, http.StatusBadRequest, "invalid network_plane")
			return
		}
		filter.NetworkPlane = plane
	}

	if status := strings.TrimSpace(q.Get("status")); status != "" {
		if !model.IsValidLinkStatus(status) {
			writeError(w, http.StatusBadRequest, "invalid status")
			return
		}
		filter.Status = status
	}

	filter.Subnet = strings.TrimSpace(q.Get("subnet"))
	filter.Query = strings.TrimSpace(q.Get("q"))

	resp, err := s.repo.GetNetworkTopology(filter)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// handleNetworkTopologyLayout PUT/DELETE /api/v1/network-topology/layout
func (s *Server) handleNetworkTopologyLayout(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodPut:
		if !s.requirePerm(w, r, model.PermTopologyWrite) {
			return
		}
		var req model.NetworkTopologyLayoutSaveRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid body: "+err.Error())
			return
		}
		saved, err := s.repo.SaveNetworkTopologyLayout(strings.TrimSpace(req.LayoutMode), req.Positions)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "network_topology_layout", "network_topology", 0, req.LayoutMode, map[string]any{
			"layout_mode": req.LayoutMode,
			"saved":       saved,
		}, "success")
		writeJSON(w, http.StatusOK, map[string]any{
			"message": "布局已保存",
			"saved":   saved,
		})
	case http.MethodDelete:
		if !s.requirePerm(w, r, model.PermTopologyWrite) {
			return
		}
		layoutMode := strings.TrimSpace(r.URL.Query().Get("layout_mode"))
		if err := s.repo.ResetNetworkTopologyLayout(layoutMode); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		s.auditor.Log(r, "network_topology_layout_reset", "network_topology", 0, layoutMode, map[string]any{
			"layout_mode": layoutMode,
		}, "success")
		writeJSON(w, http.StatusOK, map[string]string{
			"message": "已重置为自动布局",
		})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}
