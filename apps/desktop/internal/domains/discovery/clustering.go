package discovery

import (
	"regexp"
	"sort"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/keywords"
)

// ClusterableListing is the minimal listing input required for clustering.
type ClusterableListing struct {
	ID    string
	Title string
}

// ClusterListingsOptions configures ClusterListings.
type ClusterListingsOptions struct {
	Threshold      *float64
	MinClusterSize *int
	StopWords      []string
}

// ListingCluster groups listings by title token similarity.
type ListingCluster struct {
	ID         string
	Label      string
	ListingIDs []string
	Keywords   []string
}

const (
	defaultSimilarityThreshold = 0.35
	maxLabelTokens             = 6
)

// JaccardSimilarity returns |intersection| / |union| for two token sets.
func JaccardSimilarity(left, right map[string]struct{}) float64 {
	if len(left) == 0 || len(right) == 0 {
		return 0
	}
	smaller, larger := left, right
	if len(left) > len(right) {
		smaller, larger = right, left
	}
	intersection := 0
	for token := range smaller {
		if _, ok := larger[token]; ok {
			intersection++
		}
	}
	return float64(intersection) / float64(len(left)+len(right)-intersection)
}

func normalizeThreshold(value *float64) float64 {
	if value == nil {
		return defaultSimilarityThreshold
	}
	v := *value
	if v != v || v > 1e300 || v < -1e300 {
		return defaultSimilarityThreshold
	}
	if v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}

func normalizeMinClusterSize(value *int) int {
	if value == nil {
		return 1
	}
	v := *value
	if v < 1 {
		return 1
	}
	return v
}

var nonSlugRun = regexp.MustCompile("[^a-z0-9]+")

func slugify(value, fallback string) string {
	slug := nonSlugRun.ReplaceAllString(strings.ToLower(value), "-")
	slug = strings.Trim(slug, "-")
	if slug == "" {
		return fallback
	}
	return slug
}

func buildLabel(tokenLists [][]string, listings []ClusterableListing, members []int) string {
	frequency := map[string]int{}
	firstSeen := map[string]int{}
	order := 0
	for _, index := range members {
		seenInListing := map[string]struct{}{}
		for _, token := range tokenLists[index] {
			if _, dup := seenInListing[token]; dup {
				continue
			}
			seenInListing[token] = struct{}{}
			frequency[token]++
			if _, ok := firstSeen[token]; !ok {
				firstSeen[token] = order
				order++
			}
		}
	}
	if len(frequency) == 0 {
		if len(members) > 0 {
			title := strings.TrimSpace(listings[members[0]].Title)
			if title != "" {
				return title
			}
		}
		return "cluster"
	}
	type pair struct {
		token     string
		frequency int
		first     int
	}
	pairs := make([]pair, 0, len(frequency))
	for token, freq := range frequency {
		pairs = append(pairs, pair{token: token, frequency: freq, first: firstSeen[token]})
	}
	sort.SliceStable(pairs, func(i, j int) bool {
		if pairs[i].frequency != pairs[j].frequency {
			return pairs[i].frequency > pairs[j].frequency
		}
		return pairs[i].first < pairs[j].first
	})
	if len(pairs) > maxLabelTokens {
		pairs = pairs[:maxLabelTokens]
	}
	tokens := make([]string, len(pairs))
	for i, p := range pairs {
		tokens[i] = p.token
	}
	return strings.Join(tokens, " ")
}

// ClusterListings groups listings into connected components using Jaccard
// similarity over normalized title tokens.
func ClusterListings(listings []ClusterableListing, options ClusterListingsOptions) []ListingCluster {
	if len(listings) == 0 {
		return []ListingCluster{}
	}
	threshold := normalizeThreshold(options.Threshold)
	minClusterSize := normalizeMinClusterSize(options.MinClusterSize)

	tokenSets := make([]map[string]struct{}, len(listings))
	tokenLists := make([][]string, len(listings))
	for i, listing := range listings {
		tokens := keywords.KeywordTokens(listing.Title, options.StopWords...)
		tokenLists[i] = tokens
		set := make(map[string]struct{}, len(tokens))
		for _, token := range tokens {
			set[token] = struct{}{}
		}
		tokenSets[i] = set
	}

	visited := make([]bool, len(listings))
	components := make([][]int, 0)
	for start := 0; start < len(listings); start++ {
		if visited[start] {
			continue
		}
		component := make([]int, 0)
		queue := []int{start}
		visited[start] = true
		for len(queue) > 0 {
			current := queue[0]
			queue = queue[1:]
			component = append(component, current)
			for candidate := 0; candidate < len(listings); candidate++ {
				if visited[candidate] || candidate == current {
					continue
				}
				if JaccardSimilarity(tokenSets[current], tokenSets[candidate]) >= threshold {
					visited[candidate] = true
					queue = append(queue, candidate)
				}
			}
		}
		sort.Ints(component)
		components = append(components, component)
	}

	usedIDs := map[string]int{}
	clusters := make([]ListingCluster, 0)
	for _, members := range components {
		if len(members) < minClusterSize {
			continue
		}
		label := buildLabel(tokenLists, listings, members)
		keywordSet := map[string]struct{}{}
		for _, index := range members {
			for token := range tokenSets[index] {
				keywordSet[token] = struct{}{}
			}
		}
		clusterKeywords := make([]string, 0, len(keywordSet))
		for token := range keywordSet {
			clusterKeywords = append(clusterKeywords, token)
		}
		sort.Strings(clusterKeywords)

		listingIDs := make([]string, 0, len(members))
		for _, index := range members {
			listingIDs = append(listingIDs, listings[index].ID)
		}
		baseID := "cluster:" + slugify(label, "cluster")
		usedIDs[baseID]++
		occurrence := usedIDs[baseID]
		id := baseID
		if occurrence > 1 {
			id = baseID + "-" + itoa(occurrence)
		}
		clusters = append(clusters, ListingCluster{
			ID:         id,
			Label:      label,
			ListingIDs: listingIDs,
			Keywords:   clusterKeywords,
		})
	}
	return clusters
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	digits := make([]byte, 0, 10)
	for v > 0 {
		digits = append([]byte{byte('0' + v%10)}, digits...)
		v /= 10
	}
	return string(digits)
}
