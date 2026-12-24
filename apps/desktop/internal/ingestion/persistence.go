package ingestion

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/data"
)

type recordFailure struct {
	Code    string
	Message string
}

func (e *recordFailure) Error() string { return e.Message }

type transientFailure struct {
	Err error
}

func (e *transientFailure) Error() string { return e.Err.Error() }
func (e *transientFailure) Unwrap() error { return e.Err }

// TransientError marks an ingestion failure as retryable.
func TransientError(err error) error {
	if err == nil {
		return nil
	}
	return &transientFailure{Err: err}
}

type recordEnv struct {
	platformID   string
	marketID     string
	platformName string
	now          string
	observedAt   string
	collectedAt  string
}

type recordStore interface {
	processRecordTx(
		ctx context.Context,
		tx *sql.Tx,
		batch *batchRow,
		raw RawRecord,
		prepared *preparedRecord,
		env recordEnv,
	) error
}

type sqlStore struct {
	listing     ListingWriter
	seller      SellerWriter
	observation ObservationWriter
	evidence    EvidenceWriter
}

func newSQLStore(newID func(prefix string) string) *sqlStore {
	return &sqlStore{
		listing:     SQLListingWriter{NewID: newID},
		seller:      SQLSellerWriter{NewID: newID},
		observation: SQLObservationWriter{},
		evidence:    SQLEvidenceWriter{},
	}
}

func (s *sqlStore) processRecordTx(
	ctx context.Context,
	tx *sql.Tx,
	batch *batchRow,
	raw RawRecord,
	prepared *preparedRecord,
	env recordEnv,
) error {
	switch prepared.kind {
	case recordKindReview:
		return s.processReviewTx(ctx, tx, batch, raw, prepared, env)
	case recordKindSeller:
		return s.processSellerTx(ctx, tx, batch, raw, prepared, env)
	default:
		return s.processListingTx(ctx, tx, batch, raw, prepared, env)
	}
}

func strPtrIf(value string) *string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return &trimmed
}

func evidenceIDForKey(key, fallback string) string {
	key = strings.TrimSpace(key)
	if key == "" {
		key = strings.TrimSpace(fallback)
	}
	if key == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(key))
	return "evidence-" + hex.EncodeToString(sum[:])[:32]
}

func schemaVersionString(batch *batchRow) string {
	return strconv.Itoa(batch.SchemaVersion)
}

func persistedEvidenceFromData(
	entry data.Evidence,
	batch *batchRow,
	raw RawRecord,
	createdAt string,
) repositories.PersistedEvidence {
	key := strings.TrimSpace(entry.EvidenceKey)
	if key == "" {
		key = repositories.EvidenceKey(entry.ID, batch.ID, raw.ID, entry.FieldPath, schemaVersionString(batch))
	}
	confidence := entry.Confidence
	return repositories.PersistedEvidence{
		ID:               evidenceIDForKey(key, entry.ID),
		SourceType:       entry.SourceType,
		SourceID:         strPtrIf(entry.SourceID),
		SourceURL:        strPtrIf(entry.SourceURL),
		ObservedAt:       strPtrIf(entry.ObservedAt),
		CollectedAt:      firstNonEmpty(entry.CollectedAt, createdAt),
		FieldPath:        strPtrIf(entry.FieldPath),
		RawValue:         strPtrIf(entry.RawValue),
		NormalizedValue:  strPtrIf(entry.NormalizedValue),
		Methodology:      strPtrIf(entry.Methodology),
		Confidence:       &confidence,
		Metadata:         entry.Metadata,
		Platform:         strPtrIf(entry.Platform),
		ExecutionID:      strPtrIf(entry.ExecutionID),
		BatchID:          strPtrIf(entry.BatchID),
		RawRecordID:      strPtrIf(entry.RawRecordID),
		CollectorVersion: strPtrIf(entry.CollectorVersion),
		SchemaVersion:    strPtrIf(entry.SchemaVersion),
		EvidenceKey:      key,
		CreatedAt:        createdAt,
	}
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func evidenceRole(fieldPath string) string {
	switch fieldPath {
	case "title", "url":
		return "primary"
	default:
		return "supporting"
	}
}

func (s *sqlStore) processListingTx(
	ctx context.Context,
	tx *sql.Tx,
	batch *batchRow,
	raw RawRecord,
	prepared *preparedRecord,
	env recordEnv,
) error {
	listing := prepared.canonicalListing
	if listing == nil {
		listing = prepared.listing
	}
	if listing == nil {
		return &recordFailure{Code: CodeNormalizationFailed, Message: "listing normalization produced no record"}
	}

	sellerID := ""
	if listing.Seller != nil && strings.TrimSpace(listing.Seller.ExternalID) != "" {
		id, err := s.seller.Upsert(ctx, tx, SellerWrite{
			PlatformID: env.platformID,
			Seller: SellerInput{
				ExternalID: strings.TrimSpace(listing.Seller.ExternalID),
				Name:       strings.TrimSpace(listing.Seller.Name),
				Metadata:   map[string]any{},
			},
			Now: env.now,
		})
		if err != nil {
			return err
		}
		sellerID = id
	}

	listingID, err := s.listing.Upsert(ctx, tx, ListingWrite{
		PlatformID: env.platformID,
		MarketID:   env.marketID,
		SellerID:   sellerID,
		Listing:    *listing,
		ObservedAt: env.observedAt,
	})
	if err != nil {
		return err
	}

	sourceURL := firstNonEmpty(batch.PageURL.String, listing.URL)
	entries := data.GenerateEvidence(data.EvidenceGenerationInput{
		Listing:     *listing,
		Raw:         &prepared.adapter,
		SourceType:  "marketplace",
		SourceID:    batch.Platform,
		SourceURL:   sourceURL,
		ObservedAt:  env.observedAt,
		CollectedAt: env.collectedAt,
		Metadata: map[string]any{
			"batchId":     batch.ID,
			"rawRecordId": raw.ID,
			"collector":   batch.CollectorType,
		},
		ExecutionID:      batch.ExecutionID,
		BatchID:          batch.ID,
		RawRecordID:      raw.ID,
		CollectorVersion: batch.CollectorType,
		SchemaVersion:    schemaVersionString(batch),
	})
	evidenceByField := make(map[string]string, len(entries))
	observedAt := env.observedAt
	if len(entries) == 0 {
		key := repositories.EvidenceKey("", batch.ID, raw.ID, "raw_record", schemaVersionString(batch))
		id, err := s.evidence.Write(ctx, tx, repositories.PersistedEvidence{
			ID:          evidenceIDForKey(key, ""),
			SourceType:  "marketplace",
			SourceID:    strPtrIf(batch.Platform),
			SourceURL:   strPtrIf(sourceURL),
			ObservedAt:  &observedAt,
			CollectedAt: env.collectedAt,
			FieldPath:   strPtrIf("raw_record"),
			RawValue:    strPtrIf(raw.RawDataJSON),
			Metadata:    map[string]any{"batchId": batch.ID, "rawRecordId": raw.ID},
			Platform:    strPtrIf(batch.Platform),
			ExecutionID: strPtrIf(batch.ExecutionID),
			BatchID:     strPtrIf(batch.ID),
			RawRecordID: strPtrIf(raw.ID),
			EvidenceKey: key,
			CreatedAt:   env.now,
		})
		if err != nil {
			return err
		}
		evidenceByField["raw_record"] = id
		if err := repositories.LinkProductListingEvidenceTx(ctx, tx, repositories.EvidenceEntityLink{
			EntityID: listingID, EvidenceID: id, FieldPath: "raw_record",
			ObservedAt: &observedAt, Role: "supporting", CreatedAt: env.now,
		}); err != nil {
			return err
		}
	}
	for _, entry := range entries {
		persisted := persistedEvidenceFromData(entry, batch, raw, env.now)
		id, err := s.evidence.Write(ctx, tx, persisted)
		if err != nil {
			return err
		}
		evidenceByField[entry.FieldPath] = id
		if err := repositories.LinkProductListingEvidenceTx(ctx, tx, repositories.EvidenceEntityLink{
			EntityID:   listingID,
			EvidenceID: id,
			FieldPath:  entry.FieldPath,
			ObservedAt: &observedAt,
			Role:       evidenceRole(entry.FieldPath),
			CreatedAt:  env.now,
		}); err != nil {
			return err
		}
	}

	metricEvidenceIDs := make([]string, 0, 4)
	for _, field := range []string{"price", "rating", "reviewCount", "rank"} {
		if id, ok := evidenceByField[field]; ok {
			metricEvidenceIDs = append(metricEvidenceIDs, id)
		}
	}
	observationInput := data.ListingObservationInput{
		ListingID:   listingID,
		ObservedAt:  env.observedAt,
		ReviewCount: listing.ReviewCount,
		Rating:      listing.Rating,
		Rank:        listing.SearchPosition,
		SourceID:    batch.Platform,
		EvidenceIDs: metricEvidenceIDs,
	}
	if listing.Price != nil {
		amount := listing.Price.Amount
		observationInput.Price = &amount
		observationInput.Currency = listing.Price.Currency
	}
	built := data.TryBuildListingObservation(observationInput)
	if built.Observation == nil {
		return &recordFailure{
			Code:    CodeNormalizationFailed,
			Message: "listing observation could not be built",
		}
	}
	observation := *built.Observation
	observationKey := fmt.Sprintf("product_listing_observation:%s:%s:%s:%s",
		listingID, observation.ObservedAt, strings.ToLower(batch.Platform), batch.PageURL.String)
	observation.ID = observationIDForKey(observationKey)
	observationID, err := s.observation.Write(ctx, tx, ListingObservationWrite{
		ID:                 observation.ID,
		ListingID:          observation.ListingID,
		ObservedAt:         observation.ObservedAt,
		Price:              observation.Price,
		Currency:           observation.Currency,
		ReviewCount:        observation.ReviewCount,
		Rating:             observation.Rating,
		SalesEstimate:      observation.SalesEstimate,
		RevenueEstimate:    observation.RevenueEstimate,
		Rank:               observation.Rank,
		StockStatus:        observation.StockStatus,
		RatingDistribution: prepared.ratingDistribution,
		SourceID:           observation.SourceID,
		ObservationKey:     observationKey,
		CreatedAt:          env.now,
	})
	if err != nil {
		return err
	}
	for _, field := range []string{"price", "rating", "reviewCount", "rank"} {
		evidenceID, ok := evidenceByField[field]
		if !ok {
			continue
		}
		if err := repositories.LinkProductListingObservationEvidenceTx(ctx, tx, repositories.EvidenceEntityLink{
			EntityID:   observationID,
			EvidenceID: evidenceID,
			FieldPath:  field,
			ObservedAt: &observedAt,
			CreatedAt:  env.now,
		}); err != nil {
			return err
		}
	}
	return nil
}

type reviewEvidenceField struct {
	field       string
	rawValue    string
	normalized  string
	methodology string
	confidence  float64
}

func reviewEvidenceFields(review data.NormalizedReview, rawMap map[string]any) []reviewEvidenceField {
	rawString := func(key string) string {
		if value, ok := rawMap[key]; ok {
			switch typed := value.(type) {
			case string:
				return typed
			case float64:
				return strconv.FormatFloat(typed, 'f', -1, 64)
			default:
				return fmt.Sprintf("%v", value)
			}
		}
		return ""
	}
	fields := []reviewEvidenceField{
		{
			field: "rating", rawValue: rawString("rating"),
			normalized:  strconv.FormatFloat(review.Rating, 'f', -1, 64),
			methodology: "direct numeric review rating between 0 and 5", confidence: 0.9,
		},
		{
			field: "content", rawValue: firstNonEmpty(rawString("content"), review.Content),
			normalized:  review.Content,
			methodology: "direct review content preserved", confidence: 0.9,
		},
		{
			field: "createdAt", rawValue: firstNonEmpty(rawString("createdAt"), review.CreatedAt),
			normalized:  review.CreatedAt,
			methodology: "review creation timestamp normalized as ISO-8601", confidence: 0.85,
		},
	}
	if review.Language != "" {
		fields = append(fields, reviewEvidenceField{
			field: "language", rawValue: firstNonEmpty(rawString("language"), review.Language),
			normalized: review.Language, methodology: "review language tag normalized", confidence: 0.8,
		})
	}
	if review.Country != "" {
		fields = append(fields, reviewEvidenceField{
			field: "country", rawValue: firstNonEmpty(rawString("country"), review.Country),
			normalized: review.Country, methodology: "review country normalized", confidence: 0.8,
		})
	}
	return fields
}

func (s *sqlStore) processReviewTx(
	ctx context.Context,
	tx *sql.Tx,
	batch *batchRow,
	raw RawRecord,
	prepared *preparedRecord,
	env recordEnv,
) error {
	review := prepared.canonicalReview
	if review == nil {
		review = prepared.review
	}
	if review == nil {
		return &recordFailure{Code: CodeNormalizationFailed, Message: "review normalization produced no record"}
	}
	var listingID string
	err := tx.QueryRowContext(ctx, `
		SELECT id FROM product_listings WHERE platform_id = ? AND external_id = ?`,
		env.platformID, review.ListingID).Scan(&listingID)
	if errors.Is(err, sql.ErrNoRows) {
		return &recordFailure{
			Code:    CodeEntityResolutionFailed,
			Message: fmt.Sprintf("review references unknown listing %s", review.ListingID),
		}
	}
	if err != nil {
		return err
	}
	observedAt := firstNonEmpty(review.CreatedAt, env.observedAt)
	evidenceEntries := reviewEvidenceFields(*review, prepared.rawMap)
	type persistedReviewEvidence struct {
		field string
		id    string
	}
	persisted := make([]persistedReviewEvidence, 0, len(evidenceEntries))
	for _, entry := range evidenceEntries {
		key := repositories.EvidenceKey("", batch.ID, raw.ID, entry.field, schemaVersionString(batch))
		id, err := s.evidence.Write(ctx, tx, repositories.PersistedEvidence{
			ID:              evidenceIDForKey(key, ""),
			SourceType:      "marketplace",
			SourceID:        strPtrIf(batch.Platform),
			SourceURL:       strPtrIf(batch.PageURL.String),
			ObservedAt:      strPtrIf(observedAt),
			CollectedAt:     env.collectedAt,
			FieldPath:       strPtrIf(entry.field),
			RawValue:        strPtrIf(entry.rawValue),
			NormalizedValue: strPtrIf(entry.normalized),
			Methodology:     strPtrIf(entry.methodology),
			Confidence:      &entry.confidence,
			Metadata: map[string]any{
				"batchId":      batch.ID,
				"rawRecordId":  raw.ID,
				"listingId":    listingID,
				"externalId":   review.ExternalID,
				"reviewSource": batch.Platform,
			},
			Platform:         strPtrIf(batch.Platform),
			ExecutionID:      strPtrIf(batch.ExecutionID),
			BatchID:          strPtrIf(batch.ID),
			RawRecordID:      strPtrIf(raw.ID),
			CollectorVersion: strPtrIf(batch.CollectorType),
			SchemaVersion:    strPtrIf(schemaVersionString(batch)),
			EvidenceKey:      key,
			CreatedAt:        env.now,
		})
		if err != nil {
			return err
		}
		persisted = append(persisted, persistedReviewEvidence{field: entry.field, id: id})
	}

	collectedAt := firstNonEmpty(review.CollectedAt, env.collectedAt, env.now)
	var existingID string
	err = tx.QueryRowContext(ctx, `SELECT id FROM reviews WHERE listing_id = ? AND external_id = ?`,
		listingID, review.ExternalID).Scan(&existingID)
	if errors.Is(err, sql.ErrNoRows) {
		sum := sha256.Sum256([]byte(listingID + "\x00" + review.ExternalID))
		existingID = "review-" + hex.EncodeToString(sum[:])[:32]
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO reviews (
				id, listing_id, external_id, rating, content, language, country,
				created_at, collected_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			existingID, listingID, review.ExternalID, review.Rating, review.Content,
			nullableString(review.Language), nullableString(review.Country),
			review.CreatedAt, collectedAt); err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE reviews SET rating = ?, content = ?, language = ?, country = ?,
				created_at = ?, collected_at = ?
			 WHERE id = ?`,
			review.Rating, review.Content, nullableString(review.Language),
			nullableString(review.Country), review.CreatedAt, collectedAt,
			existingID); err != nil {
			return err
		}
	}
	for _, entry := range persisted {
		if err := repositories.LinkReviewEvidenceTx(ctx, tx, repositories.EvidenceEntityLink{
			EntityID:   existingID,
			EvidenceID: entry.id,
			FieldPath:  entry.field,
			ObservedAt: strPtrIf(observedAt),
			CreatedAt:  env.now,
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *sqlStore) processSellerTx(
	ctx context.Context,
	tx *sql.Tx,
	batch *batchRow,
	raw RawRecord,
	prepared *preparedRecord,
	env recordEnv,
) error {
	if prepared.seller == nil {
		return &recordFailure{Code: CodeNormalizationFailed, Message: "seller normalization produced no record"}
	}
	sellerID, err := s.seller.Upsert(ctx, tx, SellerWrite{
		PlatformID: env.platformID,
		Seller:     *prepared.seller,
		Now:        env.now,
	})
	if err != nil {
		return err
	}
	key := repositories.EvidenceKey("", batch.ID, raw.ID, "seller", schemaVersionString(batch))
	observedAt := env.observedAt
	_, err = s.evidence.Write(ctx, tx, repositories.PersistedEvidence{
		ID:              evidenceIDForKey(key, ""),
		SourceType:      "marketplace",
		SourceID:        strPtrIf(batch.Platform),
		SourceURL:       strPtrIf(batch.PageURL.String),
		ObservedAt:      &observedAt,
		CollectedAt:     env.collectedAt,
		FieldPath:       strPtrIf("seller"),
		RawValue:        strPtrIf(raw.RawDataJSON),
		NormalizedValue: strPtrIf(sellerID),
		Methodology:     strPtrIf("seller profile normalized by platform adapter"),
		Confidence:      new(0.85),
		Metadata: map[string]any{
			"batchId":     batch.ID,
			"rawRecordId": raw.ID,
			"sellerId":    sellerID,
			"externalId":  prepared.seller.ExternalID,
		},
		Platform:         strPtrIf(batch.Platform),
		ExecutionID:      strPtrIf(batch.ExecutionID),
		BatchID:          strPtrIf(batch.ID),
		RawRecordID:      strPtrIf(raw.ID),
		CollectorVersion: strPtrIf(batch.CollectorType),
		SchemaVersion:    strPtrIf(schemaVersionString(batch)),
		EvidenceKey:      key,
		CreatedAt:        env.now,
	})
	return err
}
