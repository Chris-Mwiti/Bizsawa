package sync

import "testing"

func TestResolveUpdateAction(t *testing.T) {
	const device = "dev-a"

	cases := []struct {
		name          string
		clientVersion int
		serverVersion int
		clientDevice  string
		writerDevice  string
		wantApply     bool
		wantLWWAudit  bool
	}{
		// PowerSync PATCH payloads omit sync_version (clientVersion == 0).
		{"absent version, unattributed row applies", 0, 3, device, "", true, true},
		{"absent version, own row applies", 0, 3, device, device, true, true},
		{"absent version, other device conflicts", 0, 3, device, "dev-b", false, false},
		{"absent version, device-less unattributed applies", 0, 3, "", "", true, true},
		{"absent version, device-less owned row conflicts", 0, 3, "", device, false, false},
		// Version supplied: strict optimistic concurrency.
		{"matching version applies", 3, 3, device, "dev-b", true, false},
		{"stale version same device applies as LWW", 2, 3, device, device, true, true},
		{"stale version other device conflicts", 2, 3, device, "dev-b", false, false},
		{"ahead version same device applies as LWW", 4, 3, device, device, true, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			apply, lww := resolveUpdateAction(tc.clientVersion, tc.serverVersion, tc.clientDevice, tc.writerDevice)
			if apply != tc.wantApply || lww != tc.wantLWWAudit {
				t.Fatalf("resolveUpdateAction(%d, %d, %q, %q) = (apply=%v, lww=%v), want (apply=%v, lww=%v)",
					tc.clientVersion, tc.serverVersion, tc.clientDevice, tc.writerDevice, apply, lww, tc.wantApply, tc.wantLWWAudit)
			}
		})
	}
}
