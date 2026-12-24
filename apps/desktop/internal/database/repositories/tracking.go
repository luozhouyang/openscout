package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// TrackingSettings mirrors a row in product_tracking_settings.
type TrackingSettings struct {
	ProductID         string
	Cadence           string
	PrimaryListingID  *string
	StartedAt         *string
	LastRefreshAt     *string
	NextRefreshAt     *string
	LastRefreshStatus *string
	LastRefreshError  *string
	LastRefreshTaskID *string
	CreatedAt         string
	UpdatedAt         string
}

// TrackingSettingsUpsert is a partial patch for product_tracking_settings.
// Omitted patches preserve the stored value; a StringPatch with Set=true and a
// nil Value clears the column.
type TrackingSettingsUpsert struct {
	ProductID         string
	Cadence           *string
	PrimaryListingID  StringPatch
	StartedAt         StringPatch
	LastRefreshAt     StringPatch
	NextRefreshAt     StringPatch
	LastRefreshStatus StringPatch
	LastRefreshError  StringPatch
	LastRefreshTaskID StringPatch
}

// ProductListingObservation mirrors the columns used from
// product_listing_observations.
type ProductListingObservation struct {
	ID          string
	ListingID   string
	ObservedAt  string
	Price       *float64
	Currency    *string
	Rating      *float64
	ReviewCount *int
	StockStatus *string
}

// Tracking provides SQL access to product tracking settings and listing
// observations.
type Tracking struct {
	db *sql.DB
}

func NewTracking(db *sql.DB) *Tracking {
	return &Tracking{db: db}
}

const trackingSettingsColumns = `product_id, cadence, primary_listing_id, started_at,
	last_refresh_at, next_refresh_at, last_refresh_status, last_refresh_error,
	last_refresh_task_id, created_at, updated_at`

func (r *Tracking) GetSettings(ctx context.Context, productID string) (*TrackingSettings, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("tracking repository: database is nil")
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+trackingSettingsColumns+" FROM product_tracking_settings WHERE product_id = ?",
		productID,
	)
	settings, err := scanTrackingSettings(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get tracking settings %q: %w", productID, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get tracking settings %q: %w", productID, err)
	}
	return settings, nil
}

func (r *Tracking) UpsertSettings(ctx context.Context, input TrackingSettingsUpsert, now string) (*TrackingSettings, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("tracking repository: database is nil")
	}
	existing, err := r.GetSettings(ctx, input.ProductID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if errors.Is(err, sql.ErrNoRows) {
		existing = nil
	}

	merge := func(patch StringPatch, current *string) any {
		if patch.Set {
			return nullStringValue(patch.Value)
		}
		return nullStringValue(current)
	}

	cadence := "manual"
	if existing != nil && existing.Cadence != "" {
		cadence = existing.Cadence
	}
	if input.Cadence != nil {
		cadence = *input.Cadence
	}
	createdAt := now
	var curPrimary, curStarted, curLastRefreshAt, curNext, curStatus, curError, curTask *string
	if existing != nil {
		createdAt = existing.CreatedAt
		curPrimary = existing.PrimaryListingID
		curStarted = existing.StartedAt
		curLastRefreshAt = existing.LastRefreshAt
		curNext = existing.NextRefreshAt
		curStatus = existing.LastRefreshStatus
		curError = existing.LastRefreshError
		curTask = existing.LastRefreshTaskID
	}

	_, err = r.db.ExecContext(ctx, `INSERT INTO product_tracking_settings (
			product_id, cadence, primary_listing_id, started_at, last_refresh_at,
			next_refresh_at, last_refresh_status, last_refresh_error,
			last_refresh_task_id, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(product_id) DO UPDATE SET
			cadence = excluded.cadence,
			primary_listing_id = excluded.primary_listing_id,
			started_at = excluded.started_at,
			last_refresh_at = excluded.last_refresh_at,
			next_refresh_at = excluded.next_refresh_at,
			last_refresh_status = excluded.last_refresh_status,
			last_refresh_error = excluded.last_refresh_error,
			last_refresh_task_id = excluded.last_refresh_task_id,
			updated_at = excluded.updated_at`,
		input.ProductID, cadence,
		merge(input.PrimaryListingID, curPrimary),
		merge(input.StartedAt, curStarted),
		merge(input.LastRefreshAt, curLastRefreshAt),
		merge(input.NextRefreshAt, curNext),
		merge(input.LastRefreshStatus, curStatus),
		merge(input.LastRefreshError, curError),
		merge(input.LastRefreshTaskID, curTask),
		createdAt, now,
	)
	if err != nil {
		return nil, fmt.Errorf("upsert tracking settings %q: %w", input.ProductID, err)
	}
	return r.GetSettings(ctx, input.ProductID)
}

// ListRunningSettings returns rows whose last refresh is still marked running.
func (r *Tracking) ListRunningSettings(ctx context.Context) ([]TrackingSettings, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("tracking repository: database is nil")
	}
	rows, err := r.db.QueryContext(ctx,
		"SELECT "+trackingSettingsColumns+`
		 FROM product_tracking_settings
		 WHERE last_refresh_status = 'running'
		 ORDER BY updated_at ASC, product_id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("list running tracking settings: %w", err)
	}
	defer rows.Close()
	out := make([]TrackingSettings, 0)
	for rows.Next() {
		settings, err := scanTrackingSettings(rows)
		if err != nil {
			return nil, fmt.Errorf("scan tracking settings: %w", err)
		}
		out = append(out, *settings)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list running tracking settings: %w", err)
	}
	return out, nil
}

// ListListingObservations returns observations for one listing oldest first.
func (r *Tracking) ListListingObservations(ctx context.Context, listingID string) ([]ProductListingObservation, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("tracking repository: database is nil")
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, listing_id, observed_at, price, currency, rating, review_count, stock_status
		  FROM product_listing_observations
		 WHERE listing_id = ?
		 ORDER BY observed_at ASC, id ASC`, listingID)
	if err != nil {
		return nil, fmt.Errorf("list observations for listing %q: %w", listingID, err)
	}
	defer rows.Close()
	out := make([]ProductListingObservation, 0)
	for rows.Next() {
		var (
			o           ProductListingObservation
			price       sql.NullFloat64
			currency    sql.NullString
			rating      sql.NullFloat64
			reviewCount sql.NullInt64
			stockStatus sql.NullString
		)
		if err := rows.Scan(
			&o.ID, &o.ListingID, &o.ObservedAt, &price, &currency,
			&rating, &reviewCount, &stockStatus,
		); err != nil {
			return nil, fmt.Errorf("scan listing observation: %w", err)
		}
		if price.Valid {
			v := price.Float64
			o.Price = &v
		}
		o.Currency = nullStringPtr(currency)
		if rating.Valid {
			v := rating.Float64
			o.Rating = &v
		}
		if reviewCount.Valid {
			v := int(reviewCount.Int64)
			o.ReviewCount = &v
		}
		o.StockStatus = nullStringPtr(stockStatus)
		out = append(out, o)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list observations for listing %q: %w", listingID, err)
	}
	return out, nil
}

type trackingRowScanner interface {
	Scan(dest ...any) error
}

func scanTrackingSettings(row trackingRowScanner) (*TrackingSettings, error) {
	var (
		settings                                    TrackingSettings
		primary, started, lastRefresh, next, status sql.NullString
		lastError, lastTask                         sql.NullString
	)
	if err := row.Scan(
		&settings.ProductID, &settings.Cadence, &primary, &started, &lastRefresh,
		&next, &status, &lastError, &lastTask, &settings.CreatedAt, &settings.UpdatedAt,
	); err != nil {
		return nil, err
	}
	settings.PrimaryListingID = nullStringPtr(primary)
	settings.StartedAt = nullStringPtr(started)
	settings.LastRefreshAt = nullStringPtr(lastRefresh)
	settings.NextRefreshAt = nullStringPtr(next)
	settings.LastRefreshStatus = nullStringPtr(status)
	settings.LastRefreshError = nullStringPtr(lastError)
	settings.LastRefreshTaskID = nullStringPtr(lastTask)
	return &settings, nil
}
