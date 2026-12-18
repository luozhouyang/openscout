package services

import (
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

func TestValidateReviewAspectResponse(t *testing.T) {
	batch := []repositories.ReviewAnalysisReviewRecord{
		{ID: "r1", ListingID: "l1", Rating: 5, Content: "Fast shipping but flimsy packaging."},
		{ID: "r2", ListingID: "l1", Rating: 4, Content: "Lovely quality, would gift it."},
		{ID: "r3", ListingID: "l1", Rating: 3, Content: "Average item."},
	}
	raw := "```json\n" + `{
		"results": [
			{"reviewId": "r1", "aspects": [
				{"aspectId": "shipping", "sentiment": "positive", "sentimentScore": 0.8, "confidence": 0.9, "quote": "Fast shipping"},
				{"aspectId": "packaging", "sentiment": "negative", "sentimentScore": -0.7, "confidence": 0.85, "quote": "flimsy packaging"},
				{"aspectId": "shipping", "sentiment": "positive", "sentimentScore": 0.2, "confidence": 0.4, "quote": "Fast shipping"},
				{"aspectId": "bogus", "sentiment": "neutral", "sentimentScore": 0, "confidence": 0.9, "quote": "Fast shipping"},
				{"aspectId": "quality_material", "sentiment": "negative", "sentimentScore": -0.5, "confidence": 0.8, "quote": "not in review"},
				{"aspectId": "gift", "sentiment": "weird", "sentimentScore": 0, "confidence": 0.8, "quote": "Fast shipping"},
				{"aspectId": "value_price", "sentiment": "negative", "sentimentScore": -2, "confidence": 0.8, "quote": "Fast shipping"}
			]},
			{"reviewId": "r2", "aspects": []},
			{"reviewId": "unknown", "aspects": []}
		]
	}` + "\n```"
	validated, err := validateReviewAspectResponse(raw, batch)
	if err != nil {
		t.Fatal(err)
	}
	if len(validated.Mentions["r1"]) != 2 {
		t.Fatalf("r1 mentions = %+v, want 2", validated.Mentions["r1"])
	}
	if validated.Mentions["r1"][0].AspectID != "shipping" || validated.Mentions["r1"][0].Confidence != 0.9 {
		t.Fatalf("r1 top mention = %+v", validated.Mentions["r1"][0])
	}
	if validated.Mentions["r2"] == nil || len(validated.Mentions["r2"]) != 0 {
		t.Fatalf("r2 empty result should still be present: %+v", validated.Mentions["r2"])
	}
	if len(validated.Missing) != 1 || validated.Missing[0] != "r3" {
		t.Fatalf("missing = %+v, want r3", validated.Missing)
	}
	if _, err := validateReviewAspectResponse("not json", batch); err == nil {
		t.Fatal("expected parse error")
	}
}
