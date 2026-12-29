package collector

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"

	"github.com/LanceHE6/rackops/internal/model"
)

// parseFlexFloat 解析 Redfish 中可能以数字或字符串形式返回的非负浮点值（忽略 null / N/A / 负数）
func parseFlexFloat(raw json.RawMessage) *float64 {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return nil
	}
	var num float64
	if err := json.Unmarshal(raw, &num); err == nil {
		if math.IsNaN(num) || math.IsInf(num, 0) || num < 0 {
			return nil
		}
		v := num
		return &v
	}
	var str string
	if err := json.Unmarshal(raw, &str); err == nil {
		str = strings.TrimSpace(str)
		if str == "" {
			return nil
		}
		low := strings.ToLower(str)
		switch low {
		case "n/a", "na", "null", "none", "unknown", "-", "--":
			return nil
		}
		low = strings.TrimSpace(strings.TrimSuffix(strings.TrimSuffix(low, "watts"), "w"))
		if low == "" {
			return nil
		}
		if v, err := strconv.ParseFloat(low, 64); err == nil && !math.IsNaN(v) && !math.IsInf(v, 0) && v >= 0 {
			return &v
		}
	}
	return nil
}

// parseSensorReadingFloat 解析现代 Redfish Sensor 对象（{"Reading": 120.5}）或直接数值
func parseSensorReadingFloat(raw json.RawMessage) *float64 {
	if v := parseFlexFloat(raw); v != nil {
		return v
	}
	if len(raw) == 0 {
		return nil
	}
	var sensor struct {
		Reading json.RawMessage `json:"Reading"`
	}
	if err := json.Unmarshal(raw, &sensor); err == nil && len(sensor.Reading) > 0 {
		return parseFlexFloat(sensor.Reading)
	}
	return nil
}

func normalizePSUHealth(health, healthRollup string) string {
	h := strings.ToLower(strings.TrimSpace(health))
	if h == "" {
		h = strings.ToLower(strings.TrimSpace(healthRollup))
	}
	switch h {
	case "ok":
		return "ok"
	case "warning":
		return "warning"
	case "critical":
		return "critical"
	default:
		return "unknown"
	}
}

func normalizePSUState(state string) string {
	s := strings.ToLower(strings.TrimSpace(state))
	switch s {
	case "enabled", "enable":
		return "enabled"
	case "absent":
		return "absent"
	case "standbyoffline", "standbyspare", "standby":
		return "standby"
	case "disabled", "disable", "unavailableoffline", "quiesced":
		return "disabled"
	default:
		return "unknown"
	}
}

// orderedOEMValues 按主流国产/通用厂商优先顺序提取 Oem 对象，避免 map 遍历随机性
func orderedOEMValues(raw json.RawMessage) []json.RawMessage {
	if len(raw) == 0 {
		return nil
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil || len(m) == 0 {
		return nil
	}
	preferred := []string{"Huawei", "xFusion", "Inspur", "Public", "H3C", "Netrix", "Hygon"}
	seen := make(map[string]bool, len(m))
	out := make([]json.RawMessage, 0, len(m))
	for _, k := range preferred {
		if v, ok := m[k]; ok {
			out = append(out, v)
			seen[k] = true
		}
	}
	rest := make([]string, 0, len(m))
	for k := range m {
		if !seen[k] {
			rest = append(rest, k)
		}
	}
	sort.Strings(rest)
	for _, k := range rest {
		out = append(out, m[k])
	}
	return out
}

func firstFlexFloat(raws ...json.RawMessage) *float64 {
	var zeroVal *float64
	for _, r := range raws {
		if v := parseSensorReadingFloat(r); v != nil {
			if *v > 0 {
				return v
			}
			if zeroVal == nil {
				zeroVal = v
			}
		}
	}
	return zeroVal
}

func extractPowerControlOEM(oemRaw json.RawMessage) (consumed, capacity, avg, peak *float64) {
	if len(oemRaw) == 0 {
		return
	}
	type pcOEMObj struct {
		PowerConsumedWatts        json.RawMessage `json:"PowerConsumedWatts"`
		CurrentPowerWatts         json.RawMessage `json:"CurrentPowerWatts"`
		PowerWatts                json.RawMessage `json:"PowerWatts"`
		TotalInputPower           json.RawMessage `json:"TotalInputPower"`
		PowerCapacityWatts        json.RawMessage `json:"PowerCapacityWatts"`
		AverageConsumedWatts      json.RawMessage `json:"AverageConsumedWatts"`
		PowerAverageConsumedWatts json.RawMessage `json:"PowerAverageConsumedWatts"`
		MaxConsumedWatts          json.RawMessage `json:"MaxConsumedWatts"`
		PowerMaxConsumedWatts     json.RawMessage `json:"PowerMaxConsumedWatts"`
		PeakPowerWatts            json.RawMessage `json:"PeakPowerWatts"`
		PowerMetrics              struct {
			AverageConsumedWatts json.RawMessage `json:"AverageConsumedWatts"`
			MaxConsumedWatts     json.RawMessage `json:"MaxConsumedWatts"`
		} `json:"PowerMetrics"`
		LastDay struct {
			AverageConsumedWatts json.RawMessage `json:"AverageConsumedWatts"`
			MaxConsumedWatts     json.RawMessage `json:"MaxConsumedWatts"`
		} `json:"LastDay"`
		Power struct {
			TotalInputPower json.RawMessage `json:"TotalInputPower"`
		} `json:"Power"`
		PowerMeter struct {
			LastDay struct {
				AverageConsumedWatts json.RawMessage `json:"AverageConsumedWatts"`
				MaxConsumedWatts     json.RawMessage `json:"MaxConsumedWatts"`
			} `json:"LastDay"`
		} `json:"PowerMeter"`
	}

	apply := func(raw json.RawMessage) {
		var obj pcOEMObj
		if err := json.Unmarshal(raw, &obj); err != nil {
			return
		}
		if consumed == nil || *consumed == 0 {
			if v := firstFlexFloat(obj.PowerConsumedWatts, obj.CurrentPowerWatts, obj.PowerWatts, obj.TotalInputPower, obj.Power.TotalInputPower); v != nil && (consumed == nil || *v > 0) {
				consumed = v
			}
		}
		if capacity == nil || *capacity == 0 {
			if v := firstFlexFloat(obj.PowerCapacityWatts); v != nil && (capacity == nil || *v > 0) {
				capacity = v
			}
		}
		if avg == nil || *avg == 0 {
			if v := firstFlexFloat(obj.PowerMetrics.AverageConsumedWatts, obj.AverageConsumedWatts, obj.PowerAverageConsumedWatts, obj.LastDay.AverageConsumedWatts, obj.PowerMeter.LastDay.AverageConsumedWatts); v != nil && (avg == nil || *v > 0) {
				avg = v
			}
		}
		if peak == nil || *peak == 0 {
			if v := firstFlexFloat(obj.PowerMetrics.MaxConsumedWatts, obj.MaxConsumedWatts, obj.PowerMaxConsumedWatts, obj.PeakPowerWatts, obj.LastDay.MaxConsumedWatts, obj.PowerMeter.LastDay.MaxConsumedWatts); v != nil && (peak == nil || *v > 0) {
				peak = v
			}
		}
	}

	for _, sub := range orderedOEMValues(oemRaw) {
		apply(sub)
	}
	apply(oemRaw)
	return
}

func extractPSUOEM(oemRaw json.RawMessage) (input, output, capacity *float64, modelName, serial string) {
	if len(oemRaw) == 0 {
		return
	}
	type psuOEMObj struct {
		PowerInputWatts      json.RawMessage `json:"PowerInputWatts"`
		InputPowerWatts      json.RawMessage `json:"InputPowerWatts"`
		InputPower           json.RawMessage `json:"InputPower"`
		InputWatts           json.RawMessage `json:"InputWatts"`
		PowerOutputWatts     json.RawMessage `json:"PowerOutputWatts"`
		LastPowerOutputWatts json.RawMessage `json:"LastPowerOutputWatts"`
		OutputPowerWatts     json.RawMessage `json:"OutputPowerWatts"`
		OutputWatts          json.RawMessage `json:"OutputWatts"`
		PowerCapacityWatts   json.RawMessage `json:"PowerCapacityWatts"`
		CapacityWatts        json.RawMessage `json:"CapacityWatts"`
		Model                string          `json:"Model"`
		SerialNumber         string          `json:"SerialNumber"`
	}

	apply := func(raw json.RawMessage) {
		var obj psuOEMObj
		if err := json.Unmarshal(raw, &obj); err != nil {
			return
		}
		if input == nil || *input == 0 {
			if v := firstFlexFloat(obj.PowerInputWatts, obj.InputPowerWatts, obj.InputPower, obj.InputWatts); v != nil && (input == nil || *v > 0) {
				input = v
			}
		}
		if output == nil || *output == 0 {
			if v := firstFlexFloat(obj.PowerOutputWatts, obj.LastPowerOutputWatts, obj.OutputPowerWatts, obj.OutputWatts); v != nil && (output == nil || *v > 0) {
				output = v
			}
		}
		if capacity == nil || *capacity == 0 {
			if v := firstFlexFloat(obj.PowerCapacityWatts, obj.CapacityWatts); v != nil && (capacity == nil || *v > 0) {
				capacity = v
			}
		}
		if modelName == "" {
			modelName = strings.TrimSpace(obj.Model)
		}
		if serial == "" {
			serial = strings.TrimSpace(obj.SerialNumber)
		}
	}

	apply(oemRaw)
	for _, sub := range orderedOEMValues(oemRaw) {
		apply(sub)
	}
	return
}

func roundWatts(v float64) float64 {
	return math.Round(v*100) / 100
}

func applyPowerFallbacks(t *model.DeviceTelemetry) {
	if t == nil {
		return
	}
	if t.PowerWatts == nil || (*t.PowerWatts == 0 && !strings.EqualFold(t.PowerState, "off")) {
		var inputSum, outputSum float64
		var hasInput, hasOutput bool
		for _, ps := range t.PowerSupplies {
			if ps.State == "absent" {
				continue
			}
			if ps.InputWatts != nil && *ps.InputWatts > 0 {
				inputSum += *ps.InputWatts
				hasInput = true
			}
			if ps.OutputWatts != nil && *ps.OutputWatts > 0 {
				outputSum += *ps.OutputWatts
				hasOutput = true
			}
		}
		if hasInput {
			v := roundWatts(inputSum)
			t.PowerWatts = &v
		} else if hasOutput {
			v := roundWatts(outputSum)
			t.PowerWatts = &v
		}
	}

	if t.PowerCapacityWatts == nil || *t.PowerCapacityWatts == 0 {
		var capSum float64
		var hasCap bool
		for _, ps := range t.PowerSupplies {
			if ps.State == "absent" {
				continue
			}
			if ps.CapacityWatts != nil && *ps.CapacityWatts > 0 {
				capSum += *ps.CapacityWatts
				hasCap = true
			}
		}
		if hasCap {
			v := roundWatts(capSum)
			t.PowerCapacityWatts = &v
		}
	}
}

// parseRedfishPowerBody 解析标准及各厂商变体的 Redfish /Power JSON
func parseRedfishPowerBody(body []byte, t *model.DeviceTelemetry) bool {
	if len(body) == 0 || t == nil {
		return false
	}
	var payload struct {
		PowerControl []struct {
			PowerConsumedWatts        json.RawMessage `json:"PowerConsumedWatts"`
			PowerCapacityWatts        json.RawMessage `json:"PowerCapacityWatts"`
			PowerAverageConsumedWatts json.RawMessage `json:"PowerAverageConsumedWatts"`
			PowerMaxConsumedWatts     json.RawMessage `json:"PowerMaxConsumedWatts"`
			PowerMetrics              struct {
				AverageConsumedWatts json.RawMessage `json:"AverageConsumedWatts"`
				MaxConsumedWatts     json.RawMessage `json:"MaxConsumedWatts"`
			} `json:"PowerMetrics"`
			Oem json.RawMessage `json:"Oem"`
		} `json:"PowerControl"`
		PowerSupplies []struct {
			ID                   string          `json:"Id"`
			MemberID             string          `json:"MemberId"`
			Name                 string          `json:"Name"`
			Model                string          `json:"Model"`
			SerialNumber         string          `json:"SerialNumber"`
			PowerInputWatts      json.RawMessage `json:"PowerInputWatts"`
			InputPowerWatts      json.RawMessage `json:"InputPowerWatts"`
			PowerOutputWatts     json.RawMessage `json:"PowerOutputWatts"`
			LastPowerOutputWatts json.RawMessage `json:"LastPowerOutputWatts"`
			OutputPowerWatts     json.RawMessage `json:"OutputPowerWatts"`
			PowerCapacityWatts   json.RawMessage `json:"PowerCapacityWatts"`
			CapacityWatts        json.RawMessage `json:"CapacityWatts"`
			Status               struct {
				Health       string `json:"Health"`
				HealthRollup string `json:"HealthRollup"`
				State        string `json:"State"`
			} `json:"Status"`
			Oem json.RawMessage `json:"Oem"`
		} `json:"PowerSupplies"`
		Oem json.RawMessage `json:"Oem"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return false
	}

	pickMetric := func(dst **float64, candidate *float64) {
		if candidate == nil {
			return
		}
		if *dst == nil || (**dst == 0 && *candidate > 0) {
			v := *candidate
			*dst = &v
		}
	}

	for _, pc := range payload.PowerControl {
		consumed := parseSensorReadingFloat(pc.PowerConsumedWatts)
		capacity := parseSensorReadingFloat(pc.PowerCapacityWatts)
		avg := firstFlexFloat(pc.PowerMetrics.AverageConsumedWatts, pc.PowerAverageConsumedWatts)
		peak := firstFlexFloat(pc.PowerMetrics.MaxConsumedWatts, pc.PowerMaxConsumedWatts)

		oemConsumed, oemCap, oemAvg, oemPeak := extractPowerControlOEM(pc.Oem)
		if consumed == nil || *consumed == 0 {
			if oemConsumed != nil && (consumed == nil || *oemConsumed > 0) {
				consumed = oemConsumed
			}
		}
		if capacity == nil || *capacity == 0 {
			if oemCap != nil && (capacity == nil || *oemCap > 0) {
				capacity = oemCap
			}
		}
		if avg == nil || *avg == 0 {
			if oemAvg != nil && (avg == nil || *oemAvg > 0) {
				avg = oemAvg
			}
		}
		if peak == nil || *peak == 0 {
			if oemPeak != nil && (peak == nil || *oemPeak > 0) {
				peak = oemPeak
			}
		}

		pickMetric(&t.PowerWatts, consumed)
		pickMetric(&t.PowerCapacityWatts, capacity)
		pickMetric(&t.PowerAvgWatts, avg)
		pickMetric(&t.PowerPeakWatts, peak)
	}

	if len(payload.Oem) > 0 {
		oemConsumed, oemCap, oemAvg, oemPeak := extractPowerControlOEM(payload.Oem)
		pickMetric(&t.PowerWatts, oemConsumed)
		pickMetric(&t.PowerCapacityWatts, oemCap)
		pickMetric(&t.PowerAvgWatts, oemAvg)
		pickMetric(&t.PowerPeakWatts, oemPeak)
	}

	var supplies []model.PowerSupplyDetail
	for i, ps := range payload.PowerSupplies {
		name := strings.TrimSpace(ps.Name)
		if name == "" {
			name = strings.TrimSpace(ps.MemberID)
		}
		if name == "" {
			name = strings.TrimSpace(ps.ID)
		}
		if name == "" {
			name = fmt.Sprintf("PSU%d", i+1)
		}

		inW := firstFlexFloat(ps.PowerInputWatts, ps.InputPowerWatts)
		outW := firstFlexFloat(ps.PowerOutputWatts, ps.LastPowerOutputWatts, ps.OutputPowerWatts)
		capW := firstFlexFloat(ps.PowerCapacityWatts, ps.CapacityWatts)
		modelName := strings.TrimSpace(ps.Model)
		serial := strings.TrimSpace(ps.SerialNumber)

		oemIn, oemOut, oemCap, oemModel, oemSerial := extractPSUOEM(ps.Oem)
		if inW == nil || (*inW == 0 && oemIn != nil && *oemIn > 0) {
			if oemIn != nil {
				inW = oemIn
			}
		}
		if outW == nil || (*outW == 0 && oemOut != nil && *oemOut > 0) {
			if oemOut != nil {
				outW = oemOut
			}
		}
		if capW == nil || (*capW == 0 && oemCap != nil && *oemCap > 0) {
			if oemCap != nil {
				capW = oemCap
			}
		}
		if modelName == "" {
			modelName = oemModel
		}
		if serial == "" {
			serial = oemSerial
		}

		supplies = append(supplies, model.PowerSupplyDetail{
			Name:          name,
			Model:         modelName,
			Serial:        serial,
			InputWatts:    inW,
			OutputWatts:   outW,
			CapacityWatts: capW,
			Health:        normalizePSUHealth(ps.Status.Health, ps.Status.HealthRollup),
			State:         normalizePSUState(ps.Status.State),
		})
	}
	if len(supplies) > 0 {
		t.PowerSupplies = supplies
	}

	applyPowerFallbacks(t)

	return t.PowerWatts != nil || t.PowerAvgWatts != nil || t.PowerPeakWatts != nil ||
		t.PowerCapacityWatts != nil || len(t.PowerSupplies) > 0
}

// collectRedfishPowerSubsystem 采集现代 Redfish PowerSubsystem 与 PowerSubsystem/PowerSupplies
func collectRedfishPowerSubsystem(client *http.Client, baseURL, chassisURL, user, pass string, t *model.DeviceTelemetry) bool {
	subURL := strings.TrimRight(chassisURL, "/") + "/PowerSubsystem"
	subBody, ok := redfishGET(client, subURL, user, pass)
	if !ok {
		return false
	}

	var sub struct {
		CapacityWatts json.RawMessage `json:"CapacityWatts"`
		Allocation    struct {
			AllocatedWatts json.RawMessage `json:"AllocatedWatts"`
		} `json:"Allocation"`
		PowerSupplies struct {
			ODataID string `json:"@odata.id"`
		} `json:"PowerSupplies"`
		Metrics struct {
			ODataID string `json:"@odata.id"`
		} `json:"Metrics"`
		Oem json.RawMessage `json:"Oem"`
	}
	if err := json.Unmarshal(subBody, &sub); err != nil {
		return false
	}

	if capW := parseSensorReadingFloat(sub.CapacityWatts); capW != nil && *capW > 0 {
		t.PowerCapacityWatts = capW
	}
	if len(sub.Oem) > 0 {
		oemConsumed, oemCap, oemAvg, oemPeak := extractPowerControlOEM(sub.Oem)
		if t.PowerWatts == nil && oemConsumed != nil {
			t.PowerWatts = oemConsumed
		}
		if (t.PowerCapacityWatts == nil || *t.PowerCapacityWatts == 0) && oemCap != nil && *oemCap > 0 {
			t.PowerCapacityWatts = oemCap
		}
		if t.PowerAvgWatts == nil && oemAvg != nil {
			t.PowerAvgWatts = oemAvg
		}
		if t.PowerPeakWatts == nil && oemPeak != nil {
			t.PowerPeakWatts = oemPeak
		}
	}

	if sub.Metrics.ODataID != "" {
		if mBody, mOK := redfishGET(client, absURL(baseURL, sub.Metrics.ODataID), user, pass); mOK {
			var metrics struct {
				PowerWatts           json.RawMessage `json:"PowerWatts"`
				AverageConsumedWatts json.RawMessage `json:"AverageConsumedWatts"`
				MaxConsumedWatts     json.RawMessage `json:"MaxConsumedWatts"`
			}
			if json.Unmarshal(mBody, &metrics) == nil {
				if v := parseSensorReadingFloat(metrics.PowerWatts); v != nil && (t.PowerWatts == nil || *t.PowerWatts == 0) {
					t.PowerWatts = v
				}
				if v := parseSensorReadingFloat(metrics.AverageConsumedWatts); v != nil && t.PowerAvgWatts == nil {
					t.PowerAvgWatts = v
				}
				if v := parseSensorReadingFloat(metrics.MaxConsumedWatts); v != nil && t.PowerPeakWatts == nil {
					t.PowerPeakWatts = v
				}
			}
		}
	}

	psuCollURL := absURL(baseURL, sub.PowerSupplies.ODataID)
	if psuCollURL == "" {
		psuCollURL = subURL + "/PowerSupplies"
	}
	if collBody, collOK := redfishGET(client, psuCollURL, user, pass); collOK {
		refs := odataRefs(collBody)
		var supplies []model.PowerSupplyDetail
		for i, ref := range refs {
			pBody, pOK := redfishGET(client, absURL(baseURL, ref), user, pass)
			if !pOK {
				continue
			}
			var ps struct {
				ID                 string          `json:"Id"`
				MemberID           string          `json:"MemberId"`
				Name               string          `json:"Name"`
				Model              string          `json:"Model"`
				SerialNumber       string          `json:"SerialNumber"`
				CapacityWatts      json.RawMessage `json:"CapacityWatts"`
				PowerCapacityWatts json.RawMessage `json:"PowerCapacityWatts"`
				InputPowerWatts    json.RawMessage `json:"InputPowerWatts"`
				OutputPowerWatts   json.RawMessage `json:"OutputPowerWatts"`
				Metrics            struct {
					ODataID string `json:"@odata.id"`
				} `json:"Metrics"`
				Status struct {
					Health       string `json:"Health"`
					HealthRollup string `json:"HealthRollup"`
					State        string `json:"State"`
				} `json:"Status"`
				Oem json.RawMessage `json:"Oem"`
			}
			if json.Unmarshal(pBody, &ps) != nil {
				continue
			}
			name := strings.TrimSpace(ps.Name)
			if name == "" {
				name = strings.TrimSpace(ps.ID)
			}
			if name == "" {
				name = strings.TrimSpace(ps.MemberID)
			}
			if name == "" {
				name = fmt.Sprintf("PSU%d", i+1)
			}

			inW := parseSensorReadingFloat(ps.InputPowerWatts)
			outW := parseSensorReadingFloat(ps.OutputPowerWatts)
			capW := firstFlexFloat(ps.CapacityWatts, ps.PowerCapacityWatts)
			modelName := strings.TrimSpace(ps.Model)
			serial := strings.TrimSpace(ps.SerialNumber)

			if (inW == nil || *inW == 0 || outW == nil || *outW == 0) && ps.Metrics.ODataID != "" {
				if mBody, mOK := redfishGET(client, absURL(baseURL, ps.Metrics.ODataID), user, pass); mOK {
					var pm struct {
						InputPowerWatts  json.RawMessage `json:"InputPowerWatts"`
						OutputPowerWatts json.RawMessage `json:"OutputPowerWatts"`
					}
					if json.Unmarshal(mBody, &pm) == nil {
						if inW == nil || *inW == 0 {
							if v := parseSensorReadingFloat(pm.InputPowerWatts); v != nil && (inW == nil || *v > 0) {
								inW = v
							}
						}
						if outW == nil || *outW == 0 {
							if v := parseSensorReadingFloat(pm.OutputPowerWatts); v != nil && (outW == nil || *v > 0) {
								outW = v
							}
						}
					}
				}
			}

			oemIn, oemOut, oemCap, oemModel, oemSerial := extractPSUOEM(ps.Oem)
			if (inW == nil || *inW == 0) && oemIn != nil && (inW == nil || *oemIn > 0) {
				inW = oemIn
			}
			if (outW == nil || *outW == 0) && oemOut != nil && (outW == nil || *oemOut > 0) {
				outW = oemOut
			}
			if (capW == nil || *capW == 0) && oemCap != nil && (capW == nil || *oemCap > 0) {
				capW = oemCap
			}
			if modelName == "" {
				modelName = oemModel
			}
			if serial == "" {
				serial = oemSerial
			}

			supplies = append(supplies, model.PowerSupplyDetail{
				Name:          name,
				Model:         modelName,
				Serial:        serial,
				InputWatts:    inW,
				OutputWatts:   outW,
				CapacityWatts: capW,
				Health:        normalizePSUHealth(ps.Status.Health, ps.Status.HealthRollup),
				State:         normalizePSUState(ps.Status.State),
			})
		}
		if len(supplies) > 0 {
			t.PowerSupplies = supplies
		}
	}

	applyPowerFallbacks(t)

	return t.PowerWatts != nil || t.PowerAvgWatts != nil || t.PowerPeakWatts != nil ||
		t.PowerCapacityWatts != nil || len(t.PowerSupplies) > 0
}

// collectRedfishPower 从机箱 Redfish 接口采集功耗与电源模块信息（优先 Chassis/1/Power 与传入 chassisURL，兼容 PowerSubsystem）
func collectRedfishPower(client *http.Client, baseURL, chassisURL, user, pass string, t *model.DeviceTelemetry) {
	if client == nil || t == nil {
		return
	}
	cleanBase := strings.TrimRight(baseURL, "/")
	seen := map[string]bool{}
	var candidates []string
	addCand := func(u string) {
		u = strings.TrimRight(strings.TrimSpace(u), "/")
		if u == "" || seen[u] {
			return
		}
		seen[u] = true
		candidates = append(candidates, u)
	}

	if chassisURL != "" {
		addCand(absURL(cleanBase, chassisURL))
	}
	if cleanBase != "" {
		addCand(cleanBase + "/Chassis/1")
	}

	tryChassis := func(cu string) bool {
		if body, ok := redfishGET(client, cu+"/Power", user, pass); ok {
			if parseRedfishPowerBody(body, t) {
				return true
			}
		}
		return collectRedfishPowerSubsystem(client, cleanBase, cu, user, pass, t)
	}

	for _, cu := range candidates {
		if tryChassis(cu) {
			return
		}
	}

	// 若 Chassis/1 及传入路径均未返回功耗，从 /Chassis 集合发现第一个机箱并重试
	if cleanBase != "" {
		if body, ok := redfishGET(client, cleanBase+"/Chassis", user, pass); ok {
			for _, ref := range odataRefs(body) {
				cu := strings.TrimRight(absURL(cleanBase, ref), "/")
				if cu == "" || seen[cu] {
					continue
				}
				seen[cu] = true
				if tryChassis(cu) {
					return
				}
				break
			}
		}
	}
}
