package repositories

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

// NormalizeKeywordTerm mirrors the TypeScript trim/collapse/lowercase rule.
func NormalizeKeywordTerm(term string) string {
	parts := strings.Fields(strings.TrimSpace(term))
	return strings.ToLower(strings.Join(parts, " "))
}

// EnsureKeyword returns the keyword id for (term, marketId), creating the row
// when it does not exist yet.
func (r *Products) EnsureKeyword(ctx context.Context, term, marketID, now string) (string, error) {
	displayTerm := strings.TrimSpace(term)
	normalized := NormalizeKeywordTerm(term)
	if normalized == "" {
		return "", fmt.Errorf("ensure keyword: term is empty")
	}
	market := strings.TrimSpace(marketID)
	var marketArg any
	if market != "" {
		marketArg = market
	}
	var id string
	var err error
	if marketArg == nil {
		err = r.db.QueryRowContext(ctx,
			`SELECT id FROM keywords WHERE normalized_term = ? AND market_id IS NULL ORDER BY id ASC LIMIT 1`,
			normalized).Scan(&id)
	} else {
		err = r.db.QueryRowContext(ctx,
			`SELECT id FROM keywords WHERE normalized_term = ? AND market_id = ? ORDER BY id ASC LIMIT 1`,
			normalized, marketArg).Scan(&id)
	}
	if err == nil {
		return id, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("find keyword: %w", err)
	}
	sum := sha256.Sum256([]byte(normalized + "\x00" + market))
	id = "keyword-" + hex.EncodeToString(sum[:])[:32]
	if _, err := r.db.ExecContext(ctx,
		`INSERT INTO keywords (id, term, normalized_term, market_id, created_at)
		 VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
		id, displayTerm, normalized, marketArg, now); err != nil {
		return "", fmt.Errorf("insert keyword: %w", err)
	}
	if marketArg == nil {
		err = r.db.QueryRowContext(ctx,
			`SELECT id FROM keywords WHERE normalized_term = ? AND market_id IS NULL ORDER BY id ASC LIMIT 1`,
			normalized).Scan(&id)
	} else {
		err = r.db.QueryRowContext(ctx,
			`SELECT id FROM keywords WHERE normalized_term = ? AND market_id = ? ORDER BY id ASC LIMIT 1`,
			normalized, marketArg).Scan(&id)
	}
	if err != nil {
		return "", fmt.Errorf("reload keyword %q: %w", normalized, err)
	}
	return id, nil
}

func (r *Products) KeywordExists(ctx context.Context, id string) (bool, error) {
	var n int
	err := r.db.QueryRowContext(ctx, `SELECT 1 FROM keywords WHERE id = ?`, id).Scan(&n)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("check keyword %q: %w", id, err)
	}
	return true, nil
}

// UpsertKeywordLink inserts or updates a product keyword link.
func (r *Products) UpsertKeywordLink(ctx context.Context, productID, keywordID, origin, status, sourceKind string, confidence *float64, now string) error {
	if sourceKind == "" {
		sourceKind = "search_query"
	}
	var confirmedAt any
	if status == "confirmed" {
		confirmedAt = now
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, confidence, created_at, confirmed_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(product_id, keyword_id) DO UPDATE SET
		  status = CASE
		    WHEN product_keywords.status = 'confirmed' THEN 'confirmed'
		    WHEN product_keywords.status = 'ignored'
		      AND excluded.status NOT IN ('confirmed', 'ignored')
		      AND excluded.origin NOT IN ('manual', 'promoted') THEN 'ignored'
		    WHEN excluded.status = 'ignored' THEN 'ignored'
		    WHEN excluded.status = 'confirmed' THEN 'confirmed'
		    ELSE 'proposed'
		  END,
		  origin = CASE
		    WHEN product_keywords.origin IN ('inherited', 'manual') THEN product_keywords.origin
		    WHEN excluded.origin IN ('inherited', 'manual') THEN excluded.origin
		    ELSE product_keywords.origin
		  END,
		  source_kind = excluded.source_kind,
		  confidence = COALESCE(excluded.confidence, product_keywords.confidence),
		  confirmed_at = COALESCE(excluded.confirmed_at, product_keywords.confirmed_at)`,
		productID, keywordID, origin, status, sourceKind, confidence, now, confirmedAt,
	)
	if err != nil {
		return fmt.Errorf("upsert keyword link %q/%q: %w", productID, keywordID, err)
	}
	return nil
}

func (r *Products) ConfirmKeywordLink(ctx context.Context, productID, keywordID, now string) error {
	_, err := r.db.ExecContext(ctx,
		`UPDATE product_keywords SET status = 'confirmed', confirmed_at = ?
		 WHERE product_id = ? AND keyword_id = ?`, now, productID, keywordID)
	if err != nil {
		return fmt.Errorf("confirm keyword link %q/%q: %w", productID, keywordID, err)
	}
	return nil
}

func (r *Products) IgnoreKeywordLink(ctx context.Context, productID, keywordID string) error {
	_, err := r.db.ExecContext(ctx,
		`UPDATE product_keywords SET status = 'ignored', confirmed_at = NULL
		 WHERE product_id = ? AND keyword_id = ?`, productID, keywordID)
	if err != nil {
		return fmt.Errorf("ignore keyword link %q/%q: %w", productID, keywordID, err)
	}
	return nil
}

func (r *Products) RemoveKeywordLink(ctx context.Context, productID, keywordID string) error {
	_, err := r.db.ExecContext(ctx,
		`DELETE FROM product_keywords WHERE product_id = ? AND keyword_id = ?`, productID, keywordID)
	if err != nil {
		return fmt.Errorf("remove keyword link %q/%q: %w", productID, keywordID, err)
	}
	return nil
}

// ListingLinkInfo is the minimal listing projection needed for link validation.
type ListingLinkInfo struct {
	ID        string
	ProductID *string
	Title     string
}

// GetListingInfo loads a listing's id, owning product and title.
func (r *Products) GetListingInfo(ctx context.Context, id string) (*ListingLinkInfo, error) {
	var (
		info      ListingLinkInfo
		productID sql.NullString
	)
	err := r.db.QueryRowContext(ctx,
		`SELECT id, product_id, title FROM product_listings WHERE id = ?`, id,
	).Scan(&info.ID, &productID, &info.Title)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get listing %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get listing %q: %w", id, err)
	}
	info.ProductID = nullStringPtr(productID)
	return &info, nil
}

func (r *Products) SetListingProduct(ctx context.Context, listingID, productID string) error {
	_, err := r.db.ExecContext(ctx,
		`UPDATE product_listings SET product_id = ? WHERE id = ?`, productID, listingID)
	if err != nil {
		return fmt.Errorf("assign listing %q to product %q: %w", listingID, productID, err)
	}
	return nil
}

// UpsertCompetitorLink inserts or updates a product competitor link.
func (r *Products) UpsertCompetitorLink(ctx context.Context, productID, listingID, origin, status string, confidence *float64, now string) error {
	var confirmedAt any
	if status == "confirmed" {
		confirmedAt = now
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO product_competitors (product_id, listing_id, origin, status, confidence, created_at, confirmed_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(product_id, listing_id) DO UPDATE SET
		  status = CASE
		    WHEN product_competitors.status = 'confirmed' OR excluded.status = 'confirmed' THEN 'confirmed'
		    ELSE 'proposed'
		  END,
		  origin = CASE
		    WHEN product_competitors.origin IN ('inherited', 'manual') THEN product_competitors.origin
		    WHEN excluded.origin IN ('inherited', 'manual') THEN excluded.origin
		    ELSE product_competitors.origin
		  END,
		  confidence = COALESCE(excluded.confidence, product_competitors.confidence),
		  confirmed_at = COALESCE(excluded.confirmed_at, product_competitors.confirmed_at)`,
		productID, listingID, origin, status, confidence, now, confirmedAt)
	if err != nil {
		return fmt.Errorf("upsert competitor link %q/%q: %w", productID, listingID, err)
	}
	return nil
}

func (r *Products) ConfirmCompetitorLink(ctx context.Context, productID, listingID, now string) error {
	_, err := r.db.ExecContext(ctx,
		`UPDATE product_competitors SET status = 'confirmed', confirmed_at = ?
		 WHERE product_id = ? AND listing_id = ?`, now, productID, listingID)
	if err != nil {
		return fmt.Errorf("confirm competitor link: %w", err)
	}
	return nil
}

func (r *Products) RemoveCompetitorLink(ctx context.Context, productID, listingID string) error {
	_, err := r.db.ExecContext(ctx,
		`DELETE FROM product_competitors WHERE product_id = ? AND listing_id = ?`, productID, listingID)
	if err != nil {
		return fmt.Errorf("remove competitor link: %w", err)
	}
	return nil
}

func (r *Products) OpportunityExists(ctx context.Context, id string) (bool, error) {
	var n int
	err := r.db.QueryRowContext(ctx, `SELECT 1 FROM opportunities WHERE id = ?`, id).Scan(&n)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("check opportunity %q: %w", id, err)
	}
	return true, nil
}

func (r *Products) LinkOpportunity(ctx context.Context, productID, opportunityID, origin, now string) error {
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(product_id, opportunity_id) DO NOTHING`,
		productID, opportunityID, origin, now)
	if err != nil {
		return fmt.Errorf("link opportunity %q to product %q: %w", opportunityID, productID, err)
	}
	return nil
}

func (r *Products) UnlinkOpportunity(ctx context.Context, productID, opportunityID string) error {
	_, err := r.db.ExecContext(ctx,
		`DELETE FROM product_opportunities WHERE product_id = ? AND opportunity_id = ?`,
		productID, opportunityID)
	if err != nil {
		return fmt.Errorf("unlink opportunity: %w", err)
	}
	return nil
}

// EnsureTracked creates or re-activates tracking settings for watch/pursue.
func (r *Products) EnsureTracked(ctx context.Context, productID, now string) error {
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO product_tracking_settings (product_id, cadence, started_at, created_at, updated_at)
		VALUES (?, 'manual', ?, ?, ?)
		ON CONFLICT(product_id) DO UPDATE SET
		  started_at = COALESCE(product_tracking_settings.started_at, excluded.started_at),
		  updated_at = excluded.updated_at`, productID, now, now, now)
	if err != nil {
		return fmt.Errorf("ensure tracking %q: %w", productID, err)
	}
	return nil
}

// ResetTracked clears tracking cadence and refresh state.
func (r *Products) ResetTracked(ctx context.Context, productID, now string) error {
	_, err := r.db.ExecContext(ctx, `
		UPDATE product_tracking_settings
		   SET cadence = 'manual', primary_listing_id = NULL, started_at = NULL,
		       next_refresh_at = NULL, last_refresh_status = NULL,
		       last_refresh_error = NULL, last_refresh_task_id = NULL, updated_at = ?
		 WHERE product_id = ?`, now, productID)
	if err != nil {
		return fmt.Errorf("reset tracking %q: %w", productID, err)
	}
	return nil
}

// Merge moves every source product into target in one transaction and archives
// the sources with merged_into_id pointing at target.
func (r *Products) Merge(ctx context.Context, targetID string, sourceIDs []string, now string) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("merge products: begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	listingIDs := make([]string, 0)
	collect := func(productID string) error {
		rows, err := tx.QueryContext(ctx,
			`SELECT id FROM product_listings WHERE product_id = ?`, productID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			listingIDs = append(listingIDs, id)
		}
		return rows.Err()
	}
	if err := collect(targetID); err != nil {
		return fmt.Errorf("merge products: collect target listings: %w", err)
	}
	for _, sourceID := range sourceIDs {
		if err := collect(sourceID); err != nil {
			return fmt.Errorf("merge products: collect source listings: %w", err)
		}
	}

	for _, sourceID := range sourceIDs {
		if _, err := tx.ExecContext(ctx,
			`UPDATE product_listings SET product_id = ? WHERE product_id = ?`, targetID, sourceID); err != nil {
			return fmt.Errorf("merge products: move listings: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO product_keywords (product_id, keyword_id, origin, status, source_kind, confidence, created_at, confirmed_at)
			SELECT ?, keyword_id, origin, status, source_kind, confidence, created_at, confirmed_at
			  FROM product_keywords WHERE product_id = ?
			ON CONFLICT(product_id, keyword_id) DO UPDATE SET
			  status = CASE
			    WHEN product_keywords.status = 'confirmed' OR excluded.status = 'confirmed' THEN 'confirmed'
			    ELSE 'proposed'
			  END,
			  origin = CASE
			    WHEN product_keywords.origin IN ('inherited', 'manual') THEN product_keywords.origin
			    WHEN excluded.origin IN ('inherited', 'manual') THEN excluded.origin
			    ELSE product_keywords.origin
			  END,
			  source_kind = excluded.source_kind,
			  confidence = COALESCE(product_keywords.confidence, excluded.confidence),
			  confirmed_at = COALESCE(product_keywords.confirmed_at, excluded.confirmed_at)`,
			targetID, sourceID); err != nil {
			return fmt.Errorf("merge products: move keyword links: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM product_keywords WHERE product_id = ?`, sourceID); err != nil {
			return fmt.Errorf("merge products: delete source keyword links: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO product_competitors (product_id, listing_id, origin, status, confidence, created_at, confirmed_at)
			SELECT ?, listing_id, origin, status, confidence, created_at, confirmed_at
			  FROM product_competitors WHERE product_id = ?
			ON CONFLICT(product_id, listing_id) DO UPDATE SET
			  status = CASE
			    WHEN product_competitors.status = 'confirmed' OR excluded.status = 'confirmed' THEN 'confirmed'
			    ELSE 'proposed'
			  END,
			  origin = CASE
			    WHEN product_competitors.origin IN ('inherited', 'manual') THEN product_competitors.origin
			    WHEN excluded.origin IN ('inherited', 'manual') THEN excluded.origin
			    ELSE product_competitors.origin
			  END,
			  confidence = COALESCE(product_competitors.confidence, excluded.confidence),
			  confirmed_at = COALESCE(product_competitors.confirmed_at, excluded.confirmed_at)`,
			targetID, sourceID); err != nil {
			return fmt.Errorf("merge products: move competitor links: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM product_competitors WHERE product_id = ?`, sourceID); err != nil {
			return fmt.Errorf("merge products: delete source competitor links: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO product_opportunities (product_id, opportunity_id, origin, created_at)
			SELECT ?, opportunity_id, origin, created_at FROM product_opportunities WHERE product_id = ?
			ON CONFLICT(product_id, opportunity_id) DO NOTHING`, targetID, sourceID); err != nil {
			return fmt.Errorf("merge products: move opportunity links: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM product_opportunities WHERE product_id = ?`, sourceID); err != nil {
			return fmt.Errorf("merge products: delete source opportunity links: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO opportunity_dimension_assessments (
			  opportunity_id, product_id, dimension, score, confidence,
			  evidence_ids_json, method, assessed_at, updated_at
			)
			SELECT opportunity_id, ?, dimension, score, confidence,
			       evidence_ids_json, method, assessed_at, updated_at
			  FROM opportunity_dimension_assessments
			 WHERE product_id = ?
			ON CONFLICT(opportunity_id, product_id, dimension) DO UPDATE SET
			  score = excluded.score,
			  confidence = excluded.confidence,
			  evidence_ids_json = excluded.evidence_ids_json,
			  method = excluded.method,
			  assessed_at = excluded.assessed_at,
			  updated_at = excluded.updated_at
			WHERE excluded.updated_at > opportunity_dimension_assessments.updated_at`,
			targetID, sourceID); err != nil {
			return fmt.Errorf("merge products: move dimension assessments: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM opportunity_dimension_assessments WHERE product_id = ?`, sourceID); err != nil {
			return fmt.Errorf("merge products: delete source dimension assessments: %w", err)
		}
		for _, table := range []string{"supplier_quotes", "cost_profiles", "profit_scenarios"} {
			if _, err := tx.ExecContext(ctx,
				`UPDATE `+table+` SET product_id = ? WHERE product_id = ?`, targetID, sourceID); err != nil {
				return fmt.Errorf("merge products: reassign %s: %w", table, err)
			}
		}
		// Carry over tracking settings from the first source when target has none.
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO product_tracking_settings (
			  product_id, cadence, primary_listing_id, started_at, last_refresh_at,
			  next_refresh_at, last_refresh_status, last_refresh_error, last_refresh_task_id,
			  created_at, updated_at
			)
			SELECT ?, cadence, primary_listing_id, started_at, last_refresh_at,
			       next_refresh_at, last_refresh_status, last_refresh_error, last_refresh_task_id,
			       created_at, updated_at
			  FROM product_tracking_settings WHERE product_id = ?
			 ORDER BY CASE cadence WHEN 'manual' THEN 1 ELSE 0 END, updated_at DESC
			 LIMIT 1`, targetID, sourceID); err != nil {
			return fmt.Errorf("merge products: move tracking settings: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM product_tracking_settings WHERE product_id = ?`, sourceID); err != nil {
			return fmt.Errorf("merge products: delete source tracking settings: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE products SET status = 'archived', merged_into_id = ?, updated_at = ? WHERE id = ?`,
			targetID, now, sourceID); err != nil {
			return fmt.Errorf("merge products: archive source: %w", err)
		}
	}

	if len(listingIDs) > 0 {
		placeholders := make([]string, len(listingIDs))
		args := make([]any, 0, len(listingIDs)*2+1)
		args = append(args, now)
		for i, id := range listingIDs {
			placeholders[i] = "?"
			args = append(args, id, id)
		}
		joined := strings.Join(placeholders, ", ")
		if _, err := tx.ExecContext(ctx,
			`UPDATE product_matches SET reviewed_at = ?
			  WHERE reviewed_at IS NULL
			    AND source_listing_id IN (`+joined+`)
			    AND target_listing_id IN (`+joined+`)`,
			args...); err != nil {
			return fmt.Errorf("merge products: mark matches reviewed: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE products SET updated_at = ? WHERE id = ?`, now, targetID); err != nil {
		return fmt.Errorf("merge products: touch target: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("merge products: commit: %w", err)
	}
	return nil
}
