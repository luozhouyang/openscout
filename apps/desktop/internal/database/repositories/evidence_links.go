package repositories

import (
	"sort"
	"strings"
)

// parseEvidenceLinkIDs decodes a GROUP_CONCAT(DISTINCT evidence_id) column
// from an explicit Evidence link table into a sorted, de-duplicated slice.
func parseEvidenceLinkIDs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return make([]string, 0)
	}
	seen := make(map[string]struct{})
	out := make([]string, 0)
	for _, part := range strings.Split(raw, ",") {
		id := strings.TrimSpace(part)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}

// primaryEvidenceLinkID projects the first linked evidence id for DTOs that
// still expose a single evidenceId, returning nil when no link exists.
func primaryEvidenceLinkID(ids []string) *string {
	if len(ids) == 0 {
		return nil
	}
	value := ids[0]
	return &value
}

func nonNilEvidenceIDs(ids []string) []string {
	if ids == nil {
		return make([]string, 0)
	}
	return ids
}

func containsEvidenceID(ids []string, target string) bool {
	for _, id := range ids {
		if id == target {
			return true
		}
	}
	return false
}
