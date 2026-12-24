package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"path/filepath"
	"strings"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

func openOpportunitiesServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "opportunities.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func mustExecOpportunitiesTest(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("exec %s: %v", query, err)
	}
}

func requireOpportunitiesAppErr(t *testing.T, err error, code string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", code)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("expected *apperr.Error, got %T: %v", err, err)
	}
	if appErr.Code != code {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, code, err)
	}
	return appErr
}

func seedOpportunitiesGraph(t *testing.T, db *sql.DB) {
	t.Helper()
	now := "2026-12-01T00:00:00.000Z"
	gdsoEnsureNiche(t, db, "n1", now)
	gdsoEnsureNiche(t, db, "n2", now)
	gdsoEnsureProduct(t, db, "p1")
	gdsoEnsureProduct(t, db, "p2")
	gdsoEnsureEvidence(t, db, "ev-a")
	gdsoEnsureEvidence(t, db, "ev-z")
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunities (id, niche_id, name, description, target_markets_json, platforms_json, status, score, confidence, created_at) VALUES ('opp-1', 'n1', 'Mug Opportunity', 'desc', '["US"]', '["etsy"]', 'validated', 55, 0.8, ?)`, now)
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunities (id, niche_id, name, target_markets_json, platforms_json, status, score, created_at) VALUES ('opp-2', 'n2', 'Lamp Opportunity', '["DE"]', '["amazon"]', 'candidate', 80, '2026-12-02T00:00:00.000Z')`)
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunities (id, niche_id, name, target_markets_json, platforms_json, status, score, created_at) VALUES ('opp-3', 'n1', 'Unscored', '[]', '[]', 'candidate', NULL, '2026-12-03T00:00:00.000Z')`)

	// Older demand snapshot should be ignored in favor of the newer one.
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunity_scores (id, opportunity_id, dimension, score, weight, confidence, explanation, evidence_ids_json, created_at) VALUES ('s-old', 'opp-1', 'demand', 10, 0.25, 0.2, 'old', '["ev-old"]', '2026-12-01T00:00:00.000Z')`)
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunity_scores (id, opportunity_id, dimension, score, weight, confidence, explanation, evidence_ids_json, created_at) VALUES ('s-demand', 'opp-1', 'demand', 80, 0.25, 0.8, 'method=demand; coverage=0.6; status=scored', '["ev-d"]', '2026-12-02T00:00:00.000Z')`)
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunity_scores (id, opportunity_id, dimension, score, weight, confidence, explanation, evidence_ids_json, created_at) VALUES ('s-growth', 'opp-1', 'growth', 60, 0.15, 0.6, 'method=growth_rate_centered_50; coverage=0.6; status=scored', '["ev-g"]', '2026-12-02T00:00:00.000Z')`)
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunity_scores (id, opportunity_id, dimension, score, weight, confidence, explanation, evidence_ids_json, created_at) VALUES ('s-comp', 'opp-1', 'competition', 70, 0.2, 0.7, '', '["ev-c"]', '2026-12-02T00:00:00.000Z')`)

	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunity_evidence (opportunity_id, evidence_id, dimension, weight) VALUES ('opp-1', 'ev-z', 'demand', 1.5)`)
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunity_evidence (opportunity_id, evidence_id, dimension, weight) VALUES ('opp-1', 'ev-a', 'competition', 0.5)`)
	mustExecOpportunitiesTest(t, db, `INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at) VALUES ('p1', 'opp-1', 'promoted', ?)`, now)
	mustExecOpportunitiesTest(t, db, `INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at) VALUES ('p2', 'opp-1', 'manual', ?)`, now)
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunity_dimension_assessments (opportunity_id, product_id, dimension, score, confidence, evidence_ids_json, method, assessed_at, updated_at) VALUES ('opp-1', 'p1', 'growth', 60, 0.8, '["ev-g"]', 'growth_rate_centered_50', ?, ?)`, now, now)
}

func TestOpportunitiesServiceListFiltersAndOrdering(t *testing.T) {
	db := openOpportunitiesServiceTestDB(t)
	seedOpportunitiesGraph(t, db)
	svc := NewOpportunitiesService(db)

	items, err := svc.List(OpportunitiesListInput{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 3 || items[0].ID != "opp-2" || items[1].ID != "opp-1" || items[2].ID != "opp-3" {
		t.Fatalf("list order = %+v", items)
	}
	if len(items[1].TargetMarkets) != 1 || items[1].TargetMarkets[0] != "US" || items[1].Platforms[0] != "etsy" {
		t.Fatalf("decoded arrays = %+v", items[1])
	}
	if items[2].TargetMarkets == nil || items[2].Platforms == nil {
		t.Fatalf("empty arrays must be non-nil: %+v", items[2])
	}

	candidates, err := svc.List(OpportunitiesListInput{Status: "candidate"})
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 2 || candidates[0].ID != "opp-2" || candidates[1].ID != "opp-3" {
		t.Fatalf("status filter = %+v", candidates)
	}
	minScore := 60.0
	scored, err := svc.List(OpportunitiesListInput{MinScore: &minScore})
	if err != nil {
		t.Fatal(err)
	}
	if len(scored) != 1 || scored[0].ID != "opp-2" {
		t.Fatalf("minScore filter = %+v", scored)
	}
	byNiche, err := svc.List(OpportunitiesListInput{NicheID: "n1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(byNiche) != 2 || byNiche[0].ID != "opp-1" || byNiche[1].ID != "opp-3" {
		t.Fatalf("niche filter = %+v", byNiche)
	}
	paged, err := svc.List(OpportunitiesListInput{Limit: 1, Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(paged) != 1 || paged[0].ID != "opp-1" {
		t.Fatalf("paged list = %+v", paged)
	}

	raw, err := json.Marshal(items[0])
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"id":"opp-2"`, `"targetMarkets":["DE"]`, `"platforms":["amazon"]`, `"status":"candidate"`, `"score":80`, `"createdAt"`} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("opportunity JSON missing %s: %s", key, raw)
		}
	}
	badScore := 101.0
	_, err = svc.List(OpportunitiesListInput{MinScore: &badScore})
	requireOpportunitiesAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.List(OpportunitiesListInput{Limit: -1})
	requireOpportunitiesAppErr(t, err, apperr.CodeInvalidInput)
}

func TestOpportunitiesServiceGetDetailAndMissingErrors(t *testing.T) {
	db := openOpportunitiesServiceTestDB(t)
	seedOpportunitiesGraph(t, db)
	svc := NewOpportunitiesService(db)

	detail, err := svc.Get(OpportunityIDInput{ID: "opp-1"})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Opportunity.ID != "opp-1" || detail.Opportunity.Name != "Mug Opportunity" || detail.Opportunity.Score == nil || *detail.Opportunity.Score != 55 {
		t.Fatalf("opportunity = %+v", detail.Opportunity)
	}
	if detail.Score == nil {
		t.Fatal("expected score detail")
	}
	score := detail.Score
	if score.OpportunityID != "opp-1" || score.TotalScore == nil || *score.TotalScore != 55 {
		t.Fatalf("score = %+v", score)
	}
	if score.Status != "scored" || score.ScoreVersion != "opportunity-v1" {
		t.Fatalf("score status/version = %+v", score)
	}
	if math.Abs(score.Coverage-0.6) > 1e-9 || math.Abs(score.EvidenceConfidence-0.7) > 1e-9 {
		t.Fatalf("coverage/confidence = %+v", score)
	}
	if score.Dimensions["demand"] != 80 || score.Dimensions["growth"] != 60 || score.Dimensions["competition"] != 70 {
		t.Fatalf("dimensions = %+v", score.Dimensions)
	}
	if _, ok := score.Dimensions["profitability"]; ok {
		t.Fatalf("missing dimension must stay absent: %+v", score.Dimensions)
	}
	if strings.Join(score.MissingData, ",") != "profitability,entryFeasibility" {
		t.Fatalf("missingData = %v", score.MissingData)
	}
	if score.Explanations["demand"] == "" || score.Explanations["growth"] == "" {
		t.Fatalf("explanations = %+v", score.Explanations)
	}
	if _, ok := score.Explanations["competition"]; ok {
		t.Fatalf("empty explanation should be absent: %+v", score.Explanations)
	}
	if len(detail.Evidence) != 2 || detail.Evidence[0].Dimension != "competition" || detail.Evidence[0].EvidenceID != "ev-a" || detail.Evidence[0].Weight != 0.5 {
		t.Fatalf("evidence = %+v", detail.Evidence)
	}
	if detail.Evidence[1].Dimension != "demand" || detail.Evidence[1].Weight != 1 {
		t.Fatalf("evidence weight should be clamped: %+v", detail.Evidence[1])
	}
	if strings.Join(detail.LinkedProductIDs, ",") != "p1,p2" {
		t.Fatalf("linked products = %v", detail.LinkedProductIDs)
	}
	if len(detail.DimensionAssessments) != 1 || detail.DimensionAssessments[0].Method != "growth_rate_centered_50" ||
		len(detail.DimensionAssessments[0].EvidenceIDs) != 1 {
		t.Fatalf("assessments = %+v", detail.DimensionAssessments)
	}

	raw, err := json.Marshal(detail)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{
		`"opportunity"`, `"nicheId":"n1"`, `"targetMarkets"`, `"score"`, `"opportunityId":"opp-1"`,
		`"totalScore":55`, `"dimensions"`, `"explanations"`, `"evidenceConfidence"`,
		`"missingData"`, `"scoreVersion":"opportunity-v1"`, `"coverage":0.6`, `"status":"scored"`,
		`"evidence"`, `"linkedProductIds":["p1","p2"]`, `"dimensionAssessments"`, `"evidenceIds":["ev-g"]`,
	} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("detail JSON missing %s: %s", key, raw)
		}
	}

	_, err = svc.Get(OpportunityIDInput{ID: "missing"})
	requireOpportunitiesAppErr(t, err, apperr.CodeNotFound)
	_, err = svc.Get(OpportunityIDInput{ID: "  "})
	requireOpportunitiesAppErr(t, err, apperr.CodeInvalidInput)
	_, err = svc.RecomputeScore(OpportunityIDInput{ID: "missing"})
	requireOpportunitiesAppErr(t, err, apperr.CodeNotFound)
	_, err = svc.RecomputeScore(OpportunityIDInput{ID: ""})
	requireOpportunitiesAppErr(t, err, apperr.CodeInvalidInput)
}

func seedAssessment(t *testing.T, db *sql.DB, opportunityID, productID, dimension string, score float64, confidence any, evidenceJSON, method, assessedAt string) {
	t.Helper()
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunity_dimension_assessments (opportunity_id, product_id, dimension, score, confidence, evidence_ids_json, method, assessed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		opportunityID, productID, dimension, score, confidence, evidenceJSON, method, assessedAt, assessedAt)
}

func TestOpportunitiesServiceRecomputeScoreCoverageAndIdempotence(t *testing.T) {
	db := openOpportunitiesServiceTestDB(t)
	now := "2026-12-15T10:00:00.000Z"
	gdsoEnsureProduct(t, db, "p1")
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunities (id, name, target_markets_json, platforms_json, status, created_at) VALUES ('opp-r', 'Recompute', '["US"]', '["etsy"]', 'candidate', ?)`, now)
	seedAssessment(t, db, "opp-r", "p1", "growth", 60, 0.8, `["ev-g"]`, "growth_rate_centered_50", now)
	seedAssessment(t, db, "opp-r", "p1", "competition", 80, 0.4, `["ev-c"]`, "competition_hhi_inverse", now)
	seedAssessment(t, db, "opp-r", "p1", "profitability", 30, 0.5, `["ev-p"]`, "net_margin_percent", now)

	seq := 0
	svc := NewOpportunitiesServiceWithOptions(OpportunitiesServiceOptions{
		DB:       db,
		Now:      func() string { return now },
		CreateID: func() string { seq++; return "score-" + string(rune('0'+seq)) },
	})
	detail, err := svc.RecomputeScore(OpportunityIDInput{ID: "opp-r"})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Score == nil {
		t.Fatal("expected recomputed score")
	}
	score := detail.Score
	if score.Status != "scored" || score.TotalScore == nil {
		t.Fatalf("score status/total = %+v", score)
	}
	if math.Abs(*score.TotalScore-54.1666666667) > 1e-6 {
		t.Fatalf("totalScore = %v", *score.TotalScore)
	}
	if math.Abs(score.Coverage-0.6) > 1e-9 {
		t.Fatalf("coverage = %v", score.Coverage)
	}
	if score.Dimensions["growth"] != 60 || score.Dimensions["competition"] != 80 || score.Dimensions["profitability"] != 30 {
		t.Fatalf("dimensions = %+v", score.Dimensions)
	}
	if score.Explanations["growth"] == "" || !strings.Contains(score.Explanations["growth"], "growth_rate_centered_50") {
		t.Fatalf("explanations = %+v", score.Explanations)
	}
	repo := repositories.NewOpportunities(db)
	stored, err := repo.Get(context.Background(), "opp-r")
	if err != nil {
		t.Fatal(err)
	}
	if stored.Score == nil || math.Abs(*stored.Score-54.1666666667) > 1e-6 {
		t.Fatalf("stored opportunity score = %v", stored.Score)
	}
	rows, err := repo.ListAllScores(context.Background(), "opp-r")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 3 {
		t.Fatalf("score rows = %+v", rows)
	}
	beforeIDs := make([]string, len(rows))
	for i, row := range rows {
		beforeIDs[i] = row.ID
		if !strings.Contains(*row.Explanation, "coverage=0.6") {
			t.Fatalf("explanation row = %+v", row)
		}
	}
	// Identical recompute is a no-op and preserves row ids.
	if _, err := svc.RecomputeScore(OpportunityIDInput{ID: "opp-r"}); err != nil {
		t.Fatal(err)
	}
	afterRows, err := repo.ListAllScores(context.Background(), "opp-r")
	if err != nil {
		t.Fatal(err)
	}
	if len(afterRows) != 3 {
		t.Fatalf("after recompute rows = %+v", afterRows)
	}
	for i, row := range afterRows {
		if row.ID != beforeIDs[i] {
			t.Fatalf("row id changed after duplicate recompute: %v vs %v", afterRows, beforeIDs)
		}
	}
}

func TestOpportunitiesServiceRecomputeInsufficientDataAndEmpty(t *testing.T) {
	db := openOpportunitiesServiceTestDB(t)
	now := "2026-12-15T10:00:00.000Z"
	gdsoEnsureProduct(t, db, "p1")
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunities (id, name, target_markets_json, platforms_json, status, created_at) VALUES ('opp-ins', 'Partial', '[]', '[]', 'candidate', ?)`, now)
	seedAssessment(t, db, "opp-ins", "p1", "profitability", 30, 0.5, `["ev-p"]`, "net_margin_percent", now)
	mustExecOpportunitiesTest(t, db, `INSERT INTO opportunities (id, name, target_markets_json, platforms_json, status, score, created_at) VALUES ('opp-none', 'None', '[]', '[]', 'candidate', 77, ?)`, now)

	seq := 0
	svc := NewOpportunitiesServiceWithOptions(OpportunitiesServiceOptions{
		DB:       db,
		Now:      func() string { return now },
		CreateID: func() string { seq++; return "id-" + string(rune('0'+seq)) },
	})
	detail, err := svc.RecomputeScore(OpportunityIDInput{ID: "opp-ins"})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Score == nil {
		t.Fatal("expected partial score detail")
	}
	score := detail.Score
	if score.Status != "insufficient_data" || score.TotalScore != nil {
		t.Fatalf("insufficient score = %+v", score)
	}
	if math.Abs(score.Coverage-0.2) > 1e-9 || score.Dimensions["profitability"] != 30 {
		t.Fatalf("partial dimensions = %+v", score)
	}
	if len(score.MissingData) != 4 {
		t.Fatalf("missingData = %v", score.MissingData)
	}
	raw, _ := json.Marshal(detail)
	if strings.Contains(string(raw), `"totalScore"`) {
		t.Fatalf("totalScore must be absent below coverage: %s", raw)
	}
	repo := repositories.NewOpportunities(db)
	stored, err := repo.Get(context.Background(), "opp-ins")
	if err != nil {
		t.Fatal(err)
	}
	if stored.Score != nil {
		t.Fatalf("stored score should be nil, got %v", *stored.Score)
	}

	empty, err := svc.RecomputeScore(OpportunityIDInput{ID: "opp-none"})
	if err != nil {
		t.Fatal(err)
	}
	if empty.Score != nil {
		t.Fatalf("empty score should be omitted: %+v", empty.Score)
	}
	if len(empty.Evidence) != 0 || len(empty.LinkedProductIDs) != 0 || len(empty.DimensionAssessments) != 0 {
		t.Fatalf("empty detail arrays = %+v", empty)
	}
	stored, err = repo.Get(context.Background(), "opp-none")
	if err != nil {
		t.Fatal(err)
	}
	if stored.Score != nil {
		t.Fatalf("empty recompute should clear score, got %v", *stored.Score)
	}
}
