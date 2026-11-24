package checks

import "testing"

func TestSum(t *testing.T) {
	total := 0
	for _, value := range []int{2, 3} {
		total += value
	}
	if total != 5 {
		t.Fatalf("sum = %d, want 5", total)
	}
}
