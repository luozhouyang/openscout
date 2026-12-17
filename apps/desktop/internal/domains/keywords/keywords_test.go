package keywords

import "testing"

func TestNormalizeKeywordHelpers(t *testing.T) {
	if got := NormalizeKey("  Café Walls & Décor  "); got != "cafe wall decor" {
		t.Fatalf("unexpected key: %q", got)
	}
	if got := NormalizeKey("the and of"); got != "" {
		t.Fatalf("expected empty key: %q", got)
	}
	if got := NormalizeDisplay("  wall   art \n poster "); got != "wall art poster" {
		t.Fatalf("unexpected display: %q", got)
	}
	cases := map[string]string{"categories": "category", "boxes": "box", "glass": "glass", "posters": "poster", "bus": "bus"}
	for in, want := range cases {
		if got := SingularizeToken(in); got != want {
			t.Fatalf("%s: got %q want %q", in, got, want)
		}
	}
}

func TestExtractCandidatesEmpty(t *testing.T) {
	for _, input := range []KeywordCandidateInput{
		{},
		{Titles: []string{}, Descriptions: []string{}, Categories: []string{}},
		{Titles: []string{"the and of"}},
		{Titles: []string{"2024 123"}},
	} {
		if got := ExtractCandidates(input, ExtractOptions{}); len(got) != 0 {
			t.Fatalf("expected no candidates, got %#v", got)
		}
	}
}

func TestExtractCandidatesDropsPureSubsets(t *testing.T) {
	got := ExtractCandidates(KeywordCandidateInput{Titles: []string{"Ceramic Coffee Mug"}}, ExtractOptions{})
	if len(got) != 1 || got[0].Term != "ceramic coffee mug" || got[0].SourceKind != SourceTitle {
		t.Fatalf("unexpected: %#v", got)
	}
	if got[0].Confidence <= 0.6 {
		t.Fatalf("confidence too low: %v", got[0].Confidence)
	}
}

func TestExtractCandidatesSourcesAndDedupe(t *testing.T) {
	got := ExtractCandidates(KeywordCandidateInput{
		Titles:       []string{"Linen Tote Bag"},
		Descriptions: []string{"linen tote"},
		Categories:   []string{"Home & Kitchen > Mugs / Totes"},
	}, ExtractOptions{})
	byTerm := map[string]KeywordCandidate{}
	for _, c := range got {
		byTerm[c.Term] = c
	}
	if byTerm["linen tote bag"].SourceKind != SourceTitle {
		t.Fatalf("missing title candidate: %#v", got)
	}
	if byTerm["home kitchen"].SourceKind != SourceCategory {
		t.Fatalf("missing category candidate: %#v", got)
	}
	if byTerm["linen tote"].SourceKind != SourceTitle || byTerm["linen tote"].Confidence <= 0.65 {
		t.Fatalf("expected deduped title candidate: %#v", byTerm["linen tote"])
	}
	if _, ok := byTerm["mug tote"]; ok {
		t.Fatal("unexpected cross-segment phrase")
	}
}

func TestExtractCandidatesWeightsAndNumbers(t *testing.T) {
	got := ExtractCandidates(KeywordCandidateInput{
		Titles:       []string{"Alpha beta"},
		Categories:   []string{"Gamma delta"},
		Descriptions: []string{"Epsilon zeta"},
	}, ExtractOptions{})
	byTerm := map[string]KeywordCandidate{}
	for _, c := range got {
		byTerm[c.Term] = c
	}
	if byTerm["alpha beta"].SourceKind != SourceTitle ||
		byTerm["gamma delta"].SourceKind != SourceCategory ||
		byTerm["epsilon zeta"].SourceKind != SourceDescription {
		t.Fatalf("unexpected sources: %#v", byTerm)
	}
	if !(byTerm["alpha beta"].Confidence > byTerm["gamma delta"].Confidence &&
		byTerm["gamma delta"].Confidence > byTerm["epsilon zeta"].Confidence) {
		t.Fatalf("unexpected ordering: %#v", byTerm)
	}

	numbers := ExtractCandidates(KeywordCandidateInput{Titles: []string{"2024 3D Mug"}}, ExtractOptions{})
	terms := map[string]bool{}
	for _, c := range numbers {
		terms[c.Term] = true
	}
	if terms["2024"] || terms["mug"] || !terms["3d mug"] {
		t.Fatalf("unexpected number candidate handling: %#v", numbers)
	}
}

func TestExtractCandidatesLimit(t *testing.T) {
	got := ExtractCandidates(KeywordCandidateInput{Titles: []string{"Boho Wall Art Poster"}}, ExtractOptions{Limit: IntPtr(1)})
	if len(got) != 1 {
		t.Fatalf("expected 1, got %d", len(got))
	}
	if got := ExtractCandidates(KeywordCandidateInput{Titles: []string{"Boho Wall Art Poster"}}, ExtractOptions{Limit: IntPtr(0)}); len(got) != 0 {
		t.Fatalf("expected empty, got %#v", got)
	}
}