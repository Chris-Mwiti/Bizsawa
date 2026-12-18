package sync

import "testing"

func TestSanitizeBool(t *testing.T) {
	cases := []struct {
		name   string
		in     any
		want   bool
		wantOK bool
	}{
		{"bool true", true, true, true},
		{"bool false", false, false, true},
		{"int one", int(1), true, true},
		{"int zero", int(0), false, true},
		{"int64 one", int64(1), true, true},
		{"json float one", float64(1), true, true},
		{"json float zero", float64(0), false, true},
		{"string one", "1", true, true},
		{"string true", "true", true, true},
		{"string zero", "0", false, true},
		{"string false", "FALSE", false, true},
		{"string on", "on", true, true},
		{"bytes", []byte("1"), true, true},
		{"nil", nil, false, false},
		{"garbage", "maybe", false, false},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, ok := sanitizeBool(c.in)
			if ok != c.wantOK || (ok && got != c.want) {
				t.Fatalf("sanitizeBool(%#v) = (%v, %v), want (%v, %v)", c.in, got, ok, c.want, c.wantOK)
			}
		})
	}
}

func TestIsBooleanColumn(t *testing.T) {
	for _, k := range []string{"is_active", "is_default", "is_recurring"} {
		if !isBooleanColumn(k) {
			t.Fatalf("expected %q to be a boolean column", k)
		}
	}

	for _, k := range []string{"name", "price", "status"} {
		if isBooleanColumn(k) {
			t.Fatalf("did not expect %q to be a boolean column", k)
		}
	}
}
