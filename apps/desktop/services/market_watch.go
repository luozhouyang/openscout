package services

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

// WatchTarget mirrors WatchTargetSchema.
type WatchTarget struct {
	ID              string  `json:"id"`
	TargetType      string  `json:"targetType"`
	TargetID        string  `json:"targetId"`
	Label           string  `json:"label"`
	Cadence         string  `json:"cadence"`
	Status          string  `json:"status"`
	LastCheckedAt   *string `json:"lastCheckedAt,omitempty"`
	NextCheckAt     *string `json:"nextCheckAt,omitempty"`
	LastCheckStatus *string `json:"lastCheckStatus,omitempty"`
	LastError       *string `json:"lastError,omitempty"`
	EventCount      int     `json:"eventCount"`
	CreatedAt       string  `json:"createdAt"`
	UpdatedAt       string  `json:"updatedAt"`
}

// WatchEvent mirrors WatchEventSchema.
type WatchEvent struct {
	ID            string  `json:"id"`
	TargetID      string  `json:"targetId"`
	EventType     string  `json:"eventType"`
	Field         *string `json:"field,omitempty"`
	PreviousValue *string `json:"previousValue,omitempty"`
	CurrentValue  *string `json:"currentValue,omitempty"`
	Summary       string  `json:"summary"`
	CreatedAt     string  `json:"createdAt"`
}

// WatchListInput mirrors WatchListInputSchema.
type WatchListInput struct {
	TargetType string `json:"targetType,omitempty"`
	Status     string `json:"status,omitempty"`
	Limit      int    `json:"limit,omitempty"`
	Offset     int    `json:"offset,omitempty"`
}

// WatchListResult mirrors WatchListResultSchema.
type WatchListResult struct {
	Items []WatchTarget `json:"items"`
	Total int           `json:"total"`
}

// WatchCreateInput mirrors WatchCreateInputSchema.
type WatchCreateInput struct {
	TargetType string `json:"targetType"`
	TargetID   string `json:"targetId"`
	Cadence    string `json:"cadence,omitempty"`
}

// WatchUpdateInput mirrors WatchUpdateInputSchema.
type WatchUpdateInput struct {
	ID      string `json:"id"`
	Cadence string `json:"cadence,omitempty"`
	Status  string `json:"status,omitempty"`
}

// WatchIdInput mirrors WatchIdInputSchema.
type WatchIdInput struct {
	ID string `json:"id"`
}

// WatchEventsInput mirrors WatchEventsInputSchema.
type WatchEventsInput struct {
	TargetID string `json:"targetId,omitempty"`
	Limit    int    `json:"limit,omitempty"`
}

// WatchDeleteResult mirrors WatchDeleteResultSchema.
type WatchDeleteResult struct {
	Deleted bool `json:"deleted"`
}

// WatchCheckResult mirrors WatchCheckResultSchema.
type WatchCheckResult struct {
	Target  WatchTarget  `json:"target"`
	Changed bool         `json:"changed"`
	Events  []WatchEvent `json:"events"`
}

// WatchCheckAllResult mirrors WatchCheckAllResultSchema.
type WatchCheckAllResult struct {
	Checked       int `json:"checked"`
	Changed       int `json:"changed"`
	EventsCreated int `json:"eventsCreated"`
}

// MarketWatchServiceOptions configures MarketWatchService.
type MarketWatchServiceOptions struct {
	DB    *sql.DB
	Now   func() time.Time
	NewID func(prefix string) string
}

// MarketWatchService persists watch targets, detects persisted changes and
// records change events. It never fabricates external data.
type MarketWatchService struct {
	db      *sql.DB
	now     func() time.Time
	newID   func(prefix string) string
	checkMu sync.Mutex
}

// NewMarketWatchService creates a service backed by db.
func NewMarketWatchService(db *sql.DB) *MarketWatchService {
	return NewMarketWatchServiceWithOptions(MarketWatchServiceOptions{DB: db})
}

// NewMarketWatchServiceWithOptions creates a service with injected options.
func NewMarketWatchServiceWithOptions(opts MarketWatchServiceOptions) *MarketWatchService {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	newID := opts.NewID
	if newID == nil {
		newID = func(prefix string) string {
			var b [12]byte
			if _, err := rand.Read(b[:]); err != nil {
				return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
			}
			return prefix + "-" + hex.EncodeToString(b[:])
		}
	}
	return &MarketWatchService{db: opts.DB, now: now, newID: newID}
}

func watchISO(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

func watchTimestamp(value string) float64 {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return 0
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.000Z"} {
		if parsed, err := time.Parse(layout, trimmed); err == nil {
			return float64(parsed.UnixMilli())
		}
	}
	return 0
}

func (s *MarketWatchService) requireDB() error {
	if s == nil || s.db == nil {
		return internalError(sql.ErrConnDone)
	}
	return nil
}

func watchValidType(value string) bool {
	switch value {
	case "product", "listing", "keyword", "niche", "seller":
		return true
	default:
		return false
	}
}

func watchValidCadence(value string) bool {
	switch value {
	case "manual", "daily", "weekly":
		return true
	default:
		return false
	}
}

func watchStringPtrFromNull(value sql.NullString) *string {
	if !value.Valid || strings.TrimSpace(value.String) == "" {
		return nil
	}
	copied := value.String
	return &copied
}

func watchNextCheckAt(cadence, status string, now time.Time) *string {
	if status != "active" || cadence == "manual" {
		return nil
	}
	next, ok := taskengine.NextCadenceAt(cadence, now)
	if !ok {
		return nil
	}
	value := watchISO(next)
	return &value
}

func watchValueString(value any) string {
	if value == nil {
		return "unavailable"
	}
	switch typed := value.(type) {
	case string:
		if strings.TrimSpace(typed) == "" {
			return "unavailable"
		}
		return typed
	case float64:
		if typed == math.Trunc(typed) {
			return strconv.FormatInt(int64(typed), 10)
		}
		return strconv.FormatFloat(typed, 'f', -1, 64)
	case int:
		return strconv.Itoa(typed)
	case int64:
		return strconv.FormatInt(typed, 10)
	case bool:
		return strconv.FormatBool(typed)
	default:
		encoded, err := json.Marshal(typed)
		if err != nil {
			return fmt.Sprint(typed)
		}
		return string(encoded)
	}
}

func (s *MarketWatchService) snapshotForTarget(
	ctx context.Context,
	targetType, targetID string,
) (string, map[string]any, error) {
	switch targetType {
	case "product":
		var label, status, decision string
		err := s.db.QueryRowContext(ctx,
			`SELECT canonical_name, status, decision FROM products WHERE id = ?`, targetID).
			Scan(&label, &status, &decision)
		if err != nil {
			return "", nil, err
		}
		snapshot := map[string]any{
			"name":     label,
			"status":   status,
			"decision": decision,
		}
		var listingCount, keywordCount, opportunityCount int
		var minPrice, maxPrice sql.NullFloat64
		if err := s.db.QueryRowContext(ctx, `
			SELECT COUNT(*), MIN(price), MAX(price)
			  FROM product_listings WHERE product_id = ?`, targetID).
			Scan(&listingCount, &minPrice, &maxPrice); err != nil {
			return "", nil, err
		}
		snapshot["listingCount"] = listingCount
		if minPrice.Valid {
			snapshot["minPrice"] = minPrice.Float64
		}
		if maxPrice.Valid {
			snapshot["maxPrice"] = maxPrice.Float64
		}
		if err := s.db.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM product_keywords WHERE product_id = ? AND status != 'ignored'`, targetID).
			Scan(&keywordCount); err != nil {
			return "", nil, err
		}
		if err := s.db.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM product_opportunities WHERE product_id = ?`, targetID).
			Scan(&opportunityCount); err != nil {
			return "", nil, err
		}
		snapshot["keywordCount"] = keywordCount
		snapshot["opportunityCount"] = opportunityCount
		return label, snapshot, nil
	case "listing":
		var label string
		var price sql.NullFloat64
		var currency sql.NullString
		if err := s.db.QueryRowContext(ctx,
			`SELECT title, price, currency FROM product_listings WHERE id = ?`, targetID).
			Scan(&label, &price, &currency); err != nil {
			return "", nil, err
		}
		snapshot := map[string]any{"title": label}
		if price.Valid {
			snapshot["price"] = price.Float64
		}
		if currency.Valid {
			snapshot["currency"] = currency.String
		}
		var obsPrice sql.NullFloat64
		var rating sql.NullFloat64
		var reviewCount, rank sql.NullInt64
		var stockStatus sql.NullString
		var salesEstimate sql.NullFloat64
		err := s.db.QueryRowContext(ctx, `
			SELECT price, rating, review_count, stock_status, sales_estimate, rank
			  FROM product_listing_observations
			 WHERE listing_id = ?
			 ORDER BY observed_at DESC, id DESC LIMIT 1`, targetID).
			Scan(&obsPrice, &rating, &reviewCount, &stockStatus, &salesEstimate, &rank)
		if err == nil {
			if obsPrice.Valid {
				snapshot["latestPrice"] = obsPrice.Float64
			}
			if rating.Valid {
				snapshot["rating"] = rating.Float64
			}
			if reviewCount.Valid {
				snapshot["reviewCount"] = int(reviewCount.Int64)
			}
			if stockStatus.Valid {
				snapshot["stockStatus"] = stockStatus.String
			}
			if salesEstimate.Valid {
				snapshot["salesEstimate"] = salesEstimate.Float64
			}
			if rank.Valid {
				snapshot["rank"] = int(rank.Int64)
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return "", nil, err
		}
		return label, snapshot, nil
	case "keyword":
		var label string
		var marketID sql.NullString
		if err := s.db.QueryRowContext(ctx,
			`SELECT term, market_id FROM keywords WHERE id = ?`, targetID).
			Scan(&label, &marketID); err != nil {
			return "", nil, err
		}
		snapshot := map[string]any{"term": label}
		if marketID.Valid {
			snapshot["marketId"] = marketID.String
		}
		var snapshotCount, resultCount int
		if err := s.db.QueryRowContext(ctx, `
			SELECT (SELECT COUNT(*) FROM keyword_serp_snapshots WHERE keyword_id = ?),
			       (SELECT COUNT(*) FROM keyword_serp_results r
			          JOIN keyword_serp_snapshots s ON s.id = r.snapshot_id
			         WHERE s.keyword_id = ?)`, targetID, targetID).
			Scan(&snapshotCount, &resultCount); err != nil {
			return "", nil, err
		}
		snapshot["snapshotCount"] = snapshotCount
		snapshot["resultCount"] = resultCount
		var volume sql.NullInt64
		var trend sql.NullFloat64
		err := s.db.QueryRowContext(ctx, `
			SELECT search_volume, trend_index
			  FROM keyword_observations
			 WHERE keyword_id = ? AND (search_volume IS NOT NULL OR trend_index IS NOT NULL)
			 ORDER BY observed_at DESC, id DESC LIMIT 1`, targetID).
			Scan(&volume, &trend)
		if err == nil {
			if volume.Valid {
				snapshot["latestSearchVolume"] = int(volume.Int64)
			}
			if trend.Valid {
				snapshot["latestTrendIndex"] = trend.Float64
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return "", nil, err
		}
		return label, snapshot, nil
	case "niche":
		var label string
		if err := s.db.QueryRowContext(ctx,
			`SELECT name FROM niches WHERE id = ?`, targetID).Scan(&label); err != nil {
			return "", nil, err
		}
		var listingCount, keywordCount, opportunityCount int
		if err := s.db.QueryRowContext(ctx, `
			SELECT (SELECT COUNT(*) FROM niche_listings WHERE niche_id = ?),
			       (SELECT COUNT(*) FROM niche_keywords WHERE niche_id = ?),
			       (SELECT COUNT(*) FROM opportunities WHERE niche_id = ?)`,
			targetID, targetID, targetID).
			Scan(&listingCount, &keywordCount, &opportunityCount); err != nil {
			return "", nil, err
		}
		return label, map[string]any{
			"name":             label,
			"listingCount":     listingCount,
			"keywordCount":     keywordCount,
			"opportunityCount": opportunityCount,
		}, nil
	case "seller":
		var name sql.NullString
		var country sql.NullString
		var rating sql.NullFloat64
		var reviewCount sql.NullInt64
		var listingCount sql.NullInt64
		if err := s.db.QueryRowContext(ctx, `
			SELECT name, country, rating, review_count, listing_count
			  FROM sellers WHERE id = ?`, targetID).
			Scan(&name, &country, &rating, &reviewCount, &listingCount); err != nil {
			return "", nil, err
		}
		label := strings.TrimSpace(name.String)
		if label == "" {
			label = targetID
		}
		snapshot := map[string]any{"name": label}
		if country.Valid {
			snapshot["country"] = country.String
		}
		if rating.Valid {
			snapshot["rating"] = rating.Float64
		}
		if reviewCount.Valid {
			snapshot["reviewCount"] = int(reviewCount.Int64)
		}
		if listingCount.Valid {
			snapshot["platformListingCount"] = int(listingCount.Int64)
		}
		var localListings int
		if err := s.db.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM product_listings WHERE seller_id = ?`, targetID).
			Scan(&localListings); err != nil {
			return "", nil, err
		}
		snapshot["localListingCount"] = localListings
		return label, snapshot, nil
	default:
		return "", nil, invalidInput("unsupported watch target type: " + targetType)
	}
}

const watchTargetSelect = `SELECT t.id, t.target_type, t.target_id, t.label, t.cadence,
	t.status, t.last_checked_at, t.next_check_at, t.last_check_status, t.last_error,
	(SELECT COUNT(*) FROM market_watch_events e WHERE e.target_id = t.id),
	t.created_at, t.updated_at
	FROM market_watch_targets t`

func scanWatchTarget(scanner interface{ Scan(...any) error }) (WatchTarget, error) {
	var (
		target                        WatchTarget
		lastChecked, next, status, er sql.NullString
	)
	if err := scanner.Scan(
		&target.ID, &target.TargetType, &target.TargetID, &target.Label, &target.Cadence,
		&target.Status, &lastChecked, &next, &status, &er, &target.EventCount,
		&target.CreatedAt, &target.UpdatedAt,
	); err != nil {
		return WatchTarget{}, err
	}
	target.LastCheckedAt = watchStringPtrFromNull(lastChecked)
	target.NextCheckAt = watchStringPtrFromNull(next)
	target.LastCheckStatus = watchStringPtrFromNull(status)
	target.LastError = watchStringPtrFromNull(er)
	return target, nil
}

func (s *MarketWatchService) getWatchTarget(ctx context.Context, id string) (WatchTarget, error) {
	target, err := scanWatchTarget(s.db.QueryRowContext(ctx, watchTargetSelect+` WHERE t.id = ?`, id))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return WatchTarget{}, apperr.New(apperr.CodeNotFound, "watch target not found")
		}
		return WatchTarget{}, internalError(err)
	}
	return target, nil
}

// ListWatchTargets lists persisted watch targets.
func (s *MarketWatchService) ListWatchTargets(input WatchListInput) (WatchListResult, error) {
	if err := s.requireDB(); err != nil {
		return WatchListResult{}, err
	}
	if input.TargetType != "" && !watchValidType(input.TargetType) {
		return WatchListResult{}, invalidInput("invalid targetType: " + input.TargetType)
	}
	if input.Status != "" && input.Status != "active" && input.Status != "paused" {
		return WatchListResult{}, invalidInput("invalid watch status: " + input.Status)
	}
	if input.Limit < 0 || input.Limit > 200 {
		return WatchListResult{}, invalidInput("limit must be between 1 and 200")
	}
	if input.Offset < 0 {
		return WatchListResult{}, invalidInput("offset must not be negative")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	ctx := context.Background()
	clauses := make([]string, 0, 2)
	args := make([]any, 0, 4)
	if input.TargetType != "" {
		clauses = append(clauses, "t.target_type = ?")
		args = append(args, input.TargetType)
	}
	if input.Status != "" {
		clauses = append(clauses, "t.status = ?")
		args = append(args, input.Status)
	}
	where := ""
	if len(clauses) > 0 {
		where = " WHERE " + strings.Join(clauses, " AND ")
	}
	var total int
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM market_watch_targets t"+where, args...).Scan(&total); err != nil {
		return WatchListResult{}, internalError(err)
	}
	queryArgs := append(append([]any{}, args...), limit, input.Offset)
	rows, err := s.db.QueryContext(ctx, watchTargetSelect+where+
		" ORDER BY t.updated_at DESC, t.id ASC LIMIT ? OFFSET ?", queryArgs...)
	if err != nil {
		return WatchListResult{}, internalError(err)
	}
	defer rows.Close()
	items := make([]WatchTarget, 0)
	for rows.Next() {
		target, err := scanWatchTarget(rows)
		if err != nil {
			return WatchListResult{}, internalError(err)
		}
		items = append(items, target)
	}
	if err := rows.Err(); err != nil {
		return WatchListResult{}, internalError(err)
	}
	return WatchListResult{Items: items, Total: total}, nil
}

// CreateWatchTarget validates the target and stores its initial snapshot.
func (s *MarketWatchService) CreateWatchTarget(input WatchCreateInput) (WatchTarget, error) {
	if err := s.requireDB(); err != nil {
		return WatchTarget{}, err
	}
	targetType := strings.TrimSpace(input.TargetType)
	targetID := strings.TrimSpace(input.TargetID)
	if !watchValidType(targetType) {
		return WatchTarget{}, invalidInput("targetType is invalid")
	}
	if targetID == "" {
		return WatchTarget{}, invalidInput("targetId is required")
	}
	cadence := strings.TrimSpace(input.Cadence)
	if cadence == "" {
		cadence = "manual"
	}
	if !watchValidCadence(cadence) {
		return WatchTarget{}, invalidInput("cadence is invalid")
	}
	ctx := context.Background()
	label, snapshot, err := s.snapshotForTarget(ctx, targetType, targetID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return WatchTarget{}, invalidInput("WATCH_TARGET_NOT_FOUND: target does not exist")
		}
		return WatchTarget{}, internalError(err)
	}
	nowTime := s.now()
	now := watchISO(nowTime)
	next := watchNextCheckAt(cadence, "active", nowTime)
	snapshotJSON, err := json.Marshal(snapshot)
	if err != nil {
		return WatchTarget{}, internalError(err)
	}
	id := s.newID("watch")
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO market_watch_targets (
			id, target_type, target_id, label, cadence, status,
			last_checked_at, next_check_at, last_check_status,
			last_snapshot_json, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, 'ok', ?, ?, ?)`,
		id, targetType, targetID, label, cadence, now, next, string(snapshotJSON), now, now)
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unique") {
			return WatchTarget{}, apperr.New(apperr.CodeConflict, "watch target already exists")
		}
		return WatchTarget{}, internalError(err)
	}
	return s.getWatchTarget(ctx, id)
}

// UpdateWatchTarget changes cadence or status.
func (s *MarketWatchService) UpdateWatchTarget(input WatchUpdateInput) (WatchTarget, error) {
	if err := s.requireDB(); err != nil {
		return WatchTarget{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return WatchTarget{}, invalidInput("watch target id is required")
	}
	ctx := context.Background()
	existing, err := s.getWatchTarget(ctx, id)
	if err != nil {
		return WatchTarget{}, err
	}
	cadence := existing.Cadence
	if raw := strings.TrimSpace(input.Cadence); raw != "" {
		if !watchValidCadence(raw) {
			return WatchTarget{}, invalidInput("cadence is invalid")
		}
		cadence = raw
	}
	status := existing.Status
	if raw := strings.TrimSpace(input.Status); raw != "" {
		if raw != "active" && raw != "paused" {
			return WatchTarget{}, invalidInput("status is invalid")
		}
		status = raw
	}
	nowTime := s.now()
	next := watchNextCheckAt(cadence, status, nowTime)
	_, err = s.db.ExecContext(ctx, `
		UPDATE market_watch_targets
		   SET cadence = ?, status = ?, next_check_at = ?, updated_at = ?
		 WHERE id = ?`, cadence, status, next, watchISO(nowTime), id)
	if err != nil {
		return WatchTarget{}, internalError(err)
	}
	return s.getWatchTarget(ctx, id)
}

// DeleteWatchTarget removes one watch target and its events.
func (s *MarketWatchService) DeleteWatchTarget(input WatchIdInput) (WatchDeleteResult, error) {
	if err := s.requireDB(); err != nil {
		return WatchDeleteResult{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return WatchDeleteResult{}, invalidInput("watch target id is required")
	}
	result, err := s.db.ExecContext(context.Background(),
		`DELETE FROM market_watch_targets WHERE id = ?`, id)
	if err != nil {
		return WatchDeleteResult{}, internalError(err)
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return WatchDeleteResult{}, internalError(err)
	}
	return WatchDeleteResult{Deleted: affected > 0}, nil
}

// ListWatchEvents returns newest change events, optionally for one target.
func (s *MarketWatchService) ListWatchEvents(input WatchEventsInput) ([]WatchEvent, error) {
	if err := s.requireDB(); err != nil {
		return nil, err
	}
	limit := input.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		return nil, invalidInput("limit must be at most 200")
	}
	query := `SELECT id, target_id, event_type, field, previous_value, current_value, summary, created_at
		FROM market_watch_events`
	args := make([]any, 0, 2)
	if targetID := strings.TrimSpace(input.TargetID); targetID != "" {
		query += ` WHERE target_id = ?`
		args = append(args, targetID)
	}
	query += ` ORDER BY created_at DESC, id ASC LIMIT ?`
	args = append(args, limit)
	rows, err := s.db.QueryContext(context.Background(), query, args...)
	if err != nil {
		return nil, internalError(err)
	}
	defer rows.Close()
	items := make([]WatchEvent, 0)
	for rows.Next() {
		var (
			event                    WatchEvent
			field, previous, current sql.NullString
		)
		if err := rows.Scan(
			&event.ID, &event.TargetID, &event.EventType, &field, &previous,
			&current, &event.Summary, &event.CreatedAt,
		); err != nil {
			return nil, internalError(err)
		}
		event.Field = watchStringPtrFromNull(field)
		event.PreviousValue = watchStringPtrFromNull(previous)
		event.CurrentValue = watchStringPtrFromNull(current)
		items = append(items, event)
	}
	if err := rows.Err(); err != nil {
		return nil, internalError(err)
	}
	return items, nil
}

func (s *MarketWatchService) checkTargetLocked(ctx context.Context, id string, nowTime time.Time) (WatchCheckResult, error) {
	target, err := s.getWatchTarget(ctx, id)
	if err != nil {
		return WatchCheckResult{}, err
	}
	now := watchISO(nowTime)
	label, snapshot, err := s.snapshotForTarget(ctx, target.TargetType, target.TargetID)
	if err != nil {
		message := strings.TrimSpace(err.Error())
		if message == "" {
			message = "watch check failed"
		}
		if _, updateErr := s.db.ExecContext(ctx, `
			UPDATE market_watch_targets
			   SET last_checked_at = ?, last_check_status = 'error', last_error = ?,
			       next_check_at = ?, updated_at = ?
			 WHERE id = ?`, now, message, watchNextCheckAt(target.Cadence, target.Status, nowTime), now, id); updateErr != nil {
			return WatchCheckResult{}, internalError(updateErr)
		}
		updated, getErr := s.getWatchTarget(ctx, id)
		if getErr != nil {
			return WatchCheckResult{}, getErr
		}
		return WatchCheckResult{Target: updated, Events: make([]WatchEvent, 0)}, internalError(err)
	}
	if strings.TrimSpace(label) != "" && label != target.Label {
		if _, err := s.db.ExecContext(ctx, `UPDATE market_watch_targets SET label = ? WHERE id = ?`, label, id); err != nil {
			return WatchCheckResult{}, internalError(err)
		}
	}
	var previousJSON string
	if err := s.db.QueryRowContext(ctx,
		`SELECT last_snapshot_json FROM market_watch_targets WHERE id = ?`, id).
		Scan(&previousJSON); err != nil {
		return WatchCheckResult{}, internalError(err)
	}
	snapshotJSON, err := json.Marshal(snapshot)
	if err != nil {
		return WatchCheckResult{}, internalError(err)
	}
	previous := map[string]any{}
	_ = json.Unmarshal([]byte(previousJSON), &previous)
	events := make([]WatchEvent, 0)
	if len(previous) > 0 {
		keys := map[string]struct{}{}
		for key := range previous {
			keys[key] = struct{}{}
		}
		for key := range snapshot {
			keys[key] = struct{}{}
		}
		ordered := make([]string, 0, len(keys))
		for key := range keys {
			ordered = append(ordered, key)
		}
		sort.Strings(ordered)
		for _, key := range ordered {
			oldValue, hasOld := previous[key]
			newValue, hasNew := snapshot[key]
			if !hasOld {
				oldValue = nil
			}
			if !hasNew {
				newValue = nil
			}
			oldText := watchValueString(oldValue)
			newText := watchValueString(newValue)
			if oldText == newText {
				continue
			}
			field := key
			previousText := oldText
			currentText := newText
			summary := field + ": " + previousText + " -> " + currentText
			eventID := s.newID("event")
			createdAt := now
			if _, err := s.db.ExecContext(ctx, `
				INSERT INTO market_watch_events (
					id, target_id, event_type, field, previous_value, current_value, summary, created_at
				) VALUES (?, ?, 'field_changed', ?, ?, ?, ?, ?)`,
				eventID, id, field, previousText, currentText, summary, createdAt); err != nil {
				return WatchCheckResult{}, internalError(err)
			}
			events = append(events, WatchEvent{
				ID:            eventID,
				TargetID:      id,
				EventType:     "field_changed",
				Field:         &field,
				PreviousValue: &previousText,
				CurrentValue:  &currentText,
				Summary:       summary,
				CreatedAt:     createdAt,
			})
		}
	}
	status := "ok"
	if len(events) > 0 {
		status = "changed"
	}
	if _, err := s.db.ExecContext(ctx, `
		UPDATE market_watch_targets
		   SET last_checked_at = ?, next_check_at = ?, last_check_status = ?,
		       last_error = NULL, last_snapshot_json = ?, updated_at = ?
		 WHERE id = ?`, now, watchNextCheckAt(target.Cadence, target.Status, nowTime),
		status, string(snapshotJSON), now, id); err != nil {
		return WatchCheckResult{}, internalError(err)
	}
	updated, err := s.getWatchTarget(ctx, id)
	if err != nil {
		return WatchCheckResult{}, err
	}
	return WatchCheckResult{Target: updated, Changed: len(events) > 0, Events: events}, nil
}

// CheckWatchTarget checks one target immediately against persisted data.
func (s *MarketWatchService) CheckWatchTarget(input WatchIdInput) (WatchCheckResult, error) {
	if err := s.requireDB(); err != nil {
		return WatchCheckResult{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return WatchCheckResult{}, invalidInput("watch target id is required")
	}
	s.checkMu.Lock()
	defer s.checkMu.Unlock()
	return s.checkTargetLocked(context.Background(), id, s.now())
}

// CheckAllWatchTargets checks every active target immediately.
func (s *MarketWatchService) CheckAllWatchTargets() (WatchCheckAllResult, error) {
	if err := s.requireDB(); err != nil {
		return WatchCheckAllResult{}, err
	}
	ctx := context.Background()
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM market_watch_targets WHERE status = 'active' ORDER BY id ASC`)
	if err != nil {
		return WatchCheckAllResult{}, internalError(err)
	}
	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return WatchCheckAllResult{}, internalError(err)
		}
		ids = append(ids, id)
	}
	if err := rows.Close(); err != nil {
		return WatchCheckAllResult{}, internalError(err)
	}
	s.checkMu.Lock()
	defer s.checkMu.Unlock()
	nowTime := s.now()
	result := WatchCheckAllResult{}
	var errs []error
	for _, id := range ids {
		item, checkErr := s.checkTargetLocked(ctx, id, nowTime)
		result.Checked++
		if checkErr != nil {
			errs = append(errs, checkErr)
			continue
		}
		if item.Changed {
			result.Changed++
			result.EventsCreated += len(item.Events)
		}
	}
	return result, errors.Join(errs...)
}

// Tick checks due automatic targets. It is called by the task scheduler.
func (s *MarketWatchService) Tick(ctx context.Context) error {
	if err := s.requireDB(); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	nowTime := s.now()
	now := watchISO(nowTime)
	rows, err := s.db.QueryContext(ctx, `
		SELECT id FROM market_watch_targets
		 WHERE status = 'active'
		   AND cadence != 'manual'
		   AND next_check_at IS NOT NULL
		   AND next_check_at != ''
		   AND next_check_at <= ?
		 ORDER BY next_check_at ASC, id ASC`, now)
	if err != nil {
		return internalError(err)
	}
	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return internalError(err)
		}
		ids = append(ids, id)
	}
	if err := rows.Close(); err != nil {
		return internalError(err)
	}
	s.checkMu.Lock()
	defer s.checkMu.Unlock()
	var errs []error
	for _, id := range ids {
		if _, err := s.checkTargetLocked(ctx, id, nowTime); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}
