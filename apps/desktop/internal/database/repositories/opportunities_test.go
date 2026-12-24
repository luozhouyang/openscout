package repositories

import (
	"context"
	"database/sql"
	"errors"
	"testing"
)

func TestOpportunitiesRepositoryDetailAndSnapshot(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()
	now := "2026-12-15T10:00:00.000Z"
	gdsoEnsureNiche(t, db, "n1", now)
	gdsoEnsureEvidence(t, db, "ev-a")
	gdsoEnsureEvidence(t, db, "ev-b")
	gdsoEnsureProduct(t, db, "p1", "provisional", "undecided")
	gdsoEnsureProduct(t, db, "p2", "provisional", "undecided")
	if _, err := db.Exec(`INSERT INTO opportunities (id, niche_id, name, description, target_markets_json, platforms_json, status, confidence, created_at) VALUES ('o1', 'n1', 'Opp', 'desc', '["US"]', '["etsy"]', 'candidate', 0.7, ?)`, now); err != nil {
		t.Fatal(err)
	}
	repo := NewOpportunities(db)
	got, err := repo.Get(ctx, "o1")
	if err != nil {
		t.Fatal(err)
	}
	if got.NicheID == nil || *got.NicheID != "n1" || len(got.TargetMarkets) != 1 || got.Confidence == nil || *got.Confidence != 0.7 {
		t.Fatalf("opportunity = %+v", got)
	}
	if _, err := repo.Get(ctx, "missing"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("missing error = %v", err)
	}
	if _, err := db.Exec(`INSERT INTO opportunity_evidence (opportunity_id, evidence_id, dimension, weight) VALUES ('o1', 'ev-b', 'demand', 0.5), ('o1', 'ev-a', 'demand', 1)`); err != nil {
		t.Fatal(err)
	}
	evidence, err := repo.ListEvidence(ctx, "o1")
	if err != nil || len(evidence) != 2 || evidence[0].EvidenceID != "ev-a" {
		t.Fatalf("evidence = %+v err=%v", evidence, err)
	}
	if _, err := db.Exec(`INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at) VALUES ('p2', 'o1', 'manual', ?), ('p1', 'o1', 'promoted', ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	linked, err := repo.ListLinkedProductIDs(ctx, "o1")
	if err != nil || len(linked) != 2 || linked[0] != "p1" || linked[1] != "p2" {
		t.Fatalf("linked = %+v err=%v", linked, err)
	}
	if _, err := db.Exec(`INSERT INTO opportunity_dimension_assessments (opportunity_id, product_id, dimension, score, confidence, evidence_ids_json, method, assessed_at, updated_at) VALUES ('o1', 'p1', 'growth', 60, 0.8, '["ev-g"]', 'growth_rate_centered_50', ?, ?)`, now, now); err != nil {
		t.Fatal(err)
	}
	assessments, err := repo.ListDimensionAssessments(ctx, "o1")
	if err != nil || len(assessments) != 1 || assessments[0].Dimension != "growth" || len(assessments[0].EvidenceIDs) != 1 {
		t.Fatalf("assessments = %+v err=%v", assessments, err)
	}

	score := 54.1666666667
	conf := 0.56
	explanation := "method=growth; coverage=0.6; status=scored"
	drafts := []OpportunityScoreDraftRow{
		{ID: "s1", Dimension: "growth", Score: 60, Weight: 0.15, Confidence: &conf, Explanation: &explanation, EvidenceIDs: []string{"ev-g"}},
		{ID: "s2", Dimension: "competition", Score: 80, Weight: 0.2, Confidence: &conf, EvidenceIDs: []string{"ev-c"}},
	}
	changed, err := repo.ReplaceScoreSnapshot(ctx, "o1", &score, drafts, now)
	if err != nil || !changed {
		t.Fatalf("first replace changed=%v err=%v", changed, err)
	}
	scores, err := repo.ListLatestScores(ctx, "o1")
	if err != nil || len(scores) != 2 {
		t.Fatalf("scores = %+v err=%v", scores, err)
	}
	updated, _ := repo.Get(ctx, "o1")
	if updated.Score == nil || *updated.Score != score {
		t.Fatalf("updated score = %v", updated.Score)
	}
	// Identical snapshot is a no-op even with different candidate ids.
	dupe := []OpportunityScoreDraftRow{
		{ID: "new-1", Dimension: "growth", Score: 60, Weight: 0.15, Confidence: &conf, Explanation: &explanation, EvidenceIDs: []string{"ev-g"}},
		{ID: "new-2", Dimension: "competition", Score: 80, Weight: 0.2, Confidence: &conf, EvidenceIDs: []string{"ev-c"}},
	}
	changed, err = repo.ReplaceScoreSnapshot(ctx, "o1", &score, dupe, "2026-12-16T00:00:00.000Z")
	if err != nil || changed {
		t.Fatalf("duplicate replace changed=%v err=%v", changed, err)
	}
	after, _ := repo.ListLatestScores(ctx, "o1")
	if len(after) != 2 || after[0].ID == "new-1" || after[1].ID == "new-2" {
		t.Fatalf("duplicate replace rewrote ids: %+v", after)
	}
	// Changed score replaces rows and clears total score when nil.
	changed, err = repo.ReplaceScoreSnapshot(ctx, "o1", nil, []OpportunityScoreDraftRow{{ID: "only", Dimension: "demand", Score: 50, Weight: 0.25, EvidenceIDs: []string{"ev-d"}}}, "2026-12-17T00:00:00.000Z")
	if err != nil || !changed {
		t.Fatalf("changed replace changed=%v err=%v", changed, err)
	}
	after, _ = repo.ListLatestScores(ctx, "o1")
	if len(after) != 1 || after[0].ID != "only" {
		t.Fatalf("changed scores = %+v", after)
	}
	updated, _ = repo.Get(ctx, "o1")
	if updated.Score != nil {
		t.Fatalf("score should be nil after insufficient snapshot: %v", *updated.Score)
	}
	if _, err := repo.ReplaceScoreSnapshot(ctx, "missing", nil, nil, now); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("missing replace error = %v", err)
	}
	filtered, err := repo.List(ctx, OpportunityListFilter{Status: "candidate", Limit: 10})
	if err != nil || len(filtered) != 1 || filtered[0].ID != "o1" {
		t.Fatalf("list = %+v err=%v", filtered, err)
	}
}
