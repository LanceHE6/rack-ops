package model

import (
	"math"
	"testing"
)

func ptrFloat(v float64) *float64 {
	return &v
}

func TestValidationHelpers(t *testing.T) {
	if !IsValidMountStatus(MountStatusMounted) {
		t.Fatalf("expected mounted to be valid")
	}
	if !IsValidMountStatus(MountStatusUnmounted) {
		t.Fatalf("expected unmounted to be valid")
	}
	for _, invalid := range []string{"", "online", "MOUNTED", "rack"} {
		if IsValidMountStatus(invalid) {
			t.Fatalf("expected %q to be invalid mount status", invalid)
		}
	}

	if !IsValidPowerDisplayMode(PowerDisplayAuto) {
		t.Fatalf("expected auto to be valid")
	}
	if !IsValidPowerDisplayMode(PowerDisplayManual) {
		t.Fatalf("expected manual to be valid")
	}
	for _, invalid := range []string{"", "redfish", "AUTO", "none"} {
		if IsValidPowerDisplayMode(invalid) {
			t.Fatalf("expected %q to be invalid power display mode", invalid)
		}
	}
}

func TestComputeEffectivePower(t *testing.T) {
	cases := []struct {
		name       string
		dev        *Device
		wantWatts  *float64
		wantSource string
	}{
		{
			name:       "nil device",
			dev:        nil,
			wantWatts:  nil,
			wantSource: PowerSourceNone,
		},
		{
			name: "unmounted device returns nil/none even with redfish and manual",
			dev: &Device{
				MountStatus:         MountStatusUnmounted,
				PowerDisplayMode:    PowerDisplayManual,
				EstimatedPowerWatts: ptrFloat(350),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "on",
					PowerWatts:   ptrFloat(280),
				},
			},
			wantWatts:  nil,
			wantSource: PowerSourceNone,
		},
		{
			name: "auto mode with redfish prefers redfish",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayAuto,
				EstimatedPowerWatts: ptrFloat(400),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "on",
					PowerWatts:   ptrFloat(265.5),
				},
			},
			wantWatts:  ptrFloat(265.5),
			wantSource: PowerSourceRedfish,
		},
		{
			name: "empty mode defaults to auto with redfish",
			dev: &Device{
				MountStatus: MountStatusMounted,
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "on",
					PowerWatts:   ptrFloat(180),
				},
			},
			wantWatts:  ptrFloat(180),
			wantSource: PowerSourceRedfish,
		},
		{
			name: "auto mode falls back to manual when telemetry is nil",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayAuto,
				EstimatedPowerWatts: ptrFloat(300),
			},
			wantWatts:  ptrFloat(300),
			wantSource: PowerSourceManual,
		},
		{
			name: "auto mode with unknown online_status uses manual fallback",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayAuto,
				EstimatedPowerWatts: ptrFloat(220),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "unknown",
					PowerState:   "unknown",
				},
			},
			wantWatts:  ptrFloat(220),
			wantSource: PowerSourceManual,
		},
		{
			name: "auto mode offline with redfish returns 0W redfish",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayAuto,
				EstimatedPowerWatts: ptrFloat(400),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "offline",
					PowerState:   "unknown",
					PowerWatts:   ptrFloat(250),
				},
			},
			wantWatts:  ptrFloat(0.0),
			wantSource: PowerSourceRedfish,
		},
		{
			name: "auto mode power off (case-insensitive) with redfish returns 0W redfish",
			dev: &Device{
				MountStatus:      MountStatusMounted,
				PowerDisplayMode: PowerDisplayAuto,
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "OFF",
					PowerWatts:   ptrFloat(250),
				},
			},
			wantWatts:  ptrFloat(0.0),
			wantSource: PowerSourceRedfish,
		},
		{
			name: "auto mode offline without redfish falls back to 0W manual",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayAuto,
				EstimatedPowerWatts: ptrFloat(350),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "OFFLINE",
					PowerState:   "unknown",
				},
			},
			wantWatts:  ptrFloat(0.0),
			wantSource: PowerSourceManual,
		},
		{
			name: "auto mode power off without any power source returns nil/none",
			dev: &Device{
				MountStatus:      MountStatusMounted,
				PowerDisplayMode: PowerDisplayAuto,
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "offline",
					PowerState:   "off",
				},
			},
			wantWatts:  nil,
			wantSource: PowerSourceNone,
		},
		{
			name: "manual mode overrides redfish when estimated watts set",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayManual,
				EstimatedPowerWatts: ptrFloat(500),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "on",
					PowerWatts:   ptrFloat(310),
				},
			},
			wantWatts:  ptrFloat(500),
			wantSource: PowerSourceManual,
		},
		{
			name: "manual mode offline returns 0W manual",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayManual,
				EstimatedPowerWatts: ptrFloat(500),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "offline",
					PowerState:   "unknown",
					PowerWatts:   ptrFloat(310),
				},
			},
			wantWatts:  ptrFloat(0.0),
			wantSource: PowerSourceManual,
		},
		{
			name: "manual mode power off returns 0W manual",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayManual,
				EstimatedPowerWatts: ptrFloat(500),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "off",
				},
			},
			wantWatts:  ptrFloat(0.0),
			wantSource: PowerSourceManual,
		},
		{
			name: "manual mode without estimated watts falls back to redfish",
			dev: &Device{
				MountStatus:      MountStatusMounted,
				PowerDisplayMode: PowerDisplayManual,
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "on",
					PowerWatts:   ptrFloat(195),
				},
			},
			wantWatts:  ptrFloat(195),
			wantSource: PowerSourceRedfish,
		},
		{
			name: "manual mode without estimated watts and no redfish returns nil/none",
			dev: &Device{
				MountStatus:      MountStatusMounted,
				PowerDisplayMode: PowerDisplayManual,
			},
			wantWatts:  nil,
			wantSource: PowerSourceNone,
		},
		{
			name: "negative estimated watts ignored and falls back to redfish",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayManual,
				EstimatedPowerWatts: ptrFloat(-10),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "on",
					PowerWatts:   ptrFloat(120),
				},
			},
			wantWatts:  ptrFloat(120),
			wantSource: PowerSourceRedfish,
		},
		{
			name: "zero redfish watts is valid",
			dev: &Device{
				MountStatus:      MountStatusMounted,
				PowerDisplayMode: PowerDisplayAuto,
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "on",
					PowerWatts:   ptrFloat(0),
				},
			},
			wantWatts:  ptrFloat(0),
			wantSource: PowerSourceRedfish,
		},
		{
			name: "NaN and Inf values treated as absent",
			dev: &Device{
				MountStatus:         MountStatusMounted,
				PowerDisplayMode:    PowerDisplayManual,
				EstimatedPowerWatts: ptrFloat(math.NaN()),
				Telemetry: &DeviceTelemetry{
					OnlineStatus: "online",
					PowerState:   "on",
					PowerWatts:   ptrFloat(math.Inf(1)),
				},
			},
			wantWatts:  nil,
			wantSource: PowerSourceNone,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotW, gotSrc := ComputeEffectivePower(tc.dev)
			if gotSrc != tc.wantSource {
				t.Fatalf("source = %q, want %q", gotSrc, tc.wantSource)
			}
			if tc.wantWatts == nil {
				if gotW != nil {
					t.Fatalf("watts = %v, want nil", *gotW)
				}
			} else {
				if gotW == nil {
					t.Fatalf("watts = nil, want %v", *tc.wantWatts)
				}
				if *gotW != *tc.wantWatts {
					t.Fatalf("watts = %v, want %v", *gotW, *tc.wantWatts)
				}
			}
		})
	}
}

func TestHydratePowerAndPointerIsolation(t *testing.T) {
	var nilDev *Device
	nilDev.HydratePower() // should not panic

	est := 420.0
	dev := &Device{
		MountStatus:         MountStatusMounted,
		PowerDisplayMode:    PowerDisplayManual,
		EstimatedPowerWatts: &est,
	}
	dev.HydratePower()
	if dev.PowerSource != PowerSourceManual {
		t.Fatalf("PowerSource = %q, want %q", dev.PowerSource, PowerSourceManual)
	}
	if dev.EffectivePowerWatts == nil || *dev.EffectivePowerWatts != 420.0 {
		t.Fatalf("EffectivePowerWatts = %v, want 420", dev.EffectivePowerWatts)
	}
	// Mutating EffectivePowerWatts must not mutate EstimatedPowerWatts
	*dev.EffectivePowerWatts = 999.0
	if *dev.EstimatedPowerWatts != 420.0 {
		t.Fatalf("EstimatedPowerWatts was mutated via EffectivePowerWatts alias: got %v", *dev.EstimatedPowerWatts)
	}
}
