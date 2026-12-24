package repositories

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
)

// DashboardCounts holds local row counts shown on the dashboard.
type DashboardCounts struct {
	Platforms           int `json:"platforms"`
	Listings            int `json:"listings"`
	Sellers             int `json:"sellers"`
	Reviews             int `json:"reviews"`
	Opportunities       int `json:"opportunities"`
	ResearchTasks       int `json:"researchTasks"`
	Products            int `json:"products,omitempty"`
	ProvisionalProducts int `json:"provisionalProducts,omitempty"`
	PendingMerges       int `json:"pendingMerges,omitempty"`
	WatchProducts       int `json:"watchProducts,omitempty"`
	PursueProducts      int `json:"pursueProducts,omitempty"`
}

// DashboardCollectionCounts holds pending and active collection task counts.
type DashboardCollectionCounts struct {
	PendingTasks int
	ActiveTasks  int
}

// DashboardResearchTask mirrors the persisted collection task projection with
// its JSON columns decoded for the dashboard DTO.
type DashboardResearchTask struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Status      string         `json:"status"`
	Input       map[string]any `json:"input"`
	Platforms   []string       `json:"platforms"`
	Progress    float64        `json:"progress"`
	StartedAt   *string        `json:"startedAt,omitempty"`
	CompletedAt *string        `json:"completedAt,omitempty"`
	CreatedAt   string         `json:"createdAt"`
}

// Dashboard provides read access to the dashboard aggregates.
type Dashboard struct {
	db *sql.DB
}

// NewDashboard creates a Dashboard repository backed by db.
func NewDashboard(db *sql.DB) *Dashboard {
	return &Dashboard{db: db}
}

func (r *Dashboard) requireDB() error {
	if r == nil || r.db == nil {
		return fmt.Errorf("dashboard repository: database is nil")
	}
	return nil
}

func (r *Dashboard) count(ctx context.Context, table string) (int, error) {
	var n int
	if err := r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+table).Scan(&n); err != nil {
		return 0, fmt.Errorf("count %s: %w", table, err)
	}
	return n, nil
}

// Counts returns the dashboard's local counts. Only persisted rows are counted.
func (r *Dashboard) Counts(ctx context.Context) (DashboardCounts, error) {
	if err := r.requireDB(); err != nil {
		return DashboardCounts{}, err
	}
	var out DashboardCounts
	var err error
	counts := []struct {
		table string
		dst   *int
	}{
		{"platforms", &out.Platforms},
		{"product_listings", &out.Listings},
		{"sellers", &out.Sellers},
		{"reviews", &out.Reviews},
		{"opportunities", &out.Opportunities},
		{"products", &out.Products},
	}
	for _, item := range counts {
		*item.dst, err = r.count(ctx, item.table)
		if err != nil {
			return DashboardCounts{}, err
		}
	}
	if out.ResearchTasks, err = r.scalar(ctx, `SELECT COUNT(*) FROM tasks WHERE type LIKE 'collection.%' OR legacy_kind IN ('collection', 'research.collection')`); err != nil {
		return DashboardCounts{}, err
	}
	if out.ProvisionalProducts, err = r.scalar(ctx, `SELECT COUNT(*) FROM products WHERE status = 'provisional'`); err != nil {
		return DashboardCounts{}, err
	}
	if out.PendingMerges, err = r.scalar(ctx, `SELECT COUNT(*) FROM product_matches WHERE reviewed_at IS NULL`); err != nil {
		return DashboardCounts{}, err
	}
	if out.WatchProducts, err = r.scalar(ctx, `SELECT COUNT(*) FROM products WHERE decision = 'watch'`); err != nil {
		return DashboardCounts{}, err
	}
	if out.PursueProducts, err = r.scalar(ctx, `SELECT COUNT(*) FROM products WHERE decision = 'pursue'`); err != nil {
		return DashboardCounts{}, err
	}
	return out, nil
}

func (r *Dashboard) scalar(ctx context.Context, query string) (int, error) {
	var n int
	if err := r.db.QueryRowContext(ctx, query).Scan(&n); err != nil {
		return 0, fmt.Errorf("dashboard scalar count: %w", err)
	}
	return n, nil
}

// RecentTasks returns newest collection tasks ordered by created_at desc, id asc.
// Collection tasks live in the tasks table with their input and platforms
// stored inside input_json and payload_json.
func (r *Dashboard) RecentTasks(ctx context.Context, limit int) ([]DashboardResearchTask, error) {
	if err := r.requireDB(); err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 50
	}
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, name, status, input_json, payload_json, progress, started_at, completed_at, created_at
		  FROM tasks
		 WHERE type LIKE 'collection.%' OR legacy_kind IN ('collection', 'research.collection')
		 ORDER BY created_at DESC, id ASC
		 LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("list recent research tasks: %w", err)
	}
	defer rows.Close()

	tasks := make([]DashboardResearchTask, 0)
	for rows.Next() {
		var (
			task        DashboardResearchTask
			inputJSON   sql.NullString
			payloadJSON sql.NullString
			startedAt   sql.NullString
			completedAt sql.NullString
		)
		if err := rows.Scan(
			&task.ID, &task.Name, &task.Status, &inputJSON, &payloadJSON,
			&task.Progress, &startedAt, &completedAt, &task.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan recent research task: %w", err)
		}
		task.Input, task.Platforms = decodeDashboardTaskPayloads(inputJSON.String, payloadJSON.String)
		if task.Status == "queued" {
			task.Status = "pending"
		}
		task.StartedAt = nullStringPtr(startedAt)
		task.CompletedAt = nullStringPtr(completedAt)
		tasks = append(tasks, task)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list recent research tasks: %w", err)
	}
	return tasks, nil
}

func decodeDashboardTaskPayloads(inputJSON, payloadJSON string) (map[string]any, []string) {
	payload := map[string]any{}
	_ = json.Unmarshal([]byte(payloadJSON), &payload)
	input := map[string]any{}
	if raw, ok := payload["input"]; ok {
		if nested, ok := raw.(map[string]any); ok {
			input = nested
		}
	}
	direct := map[string]any{}
	if strings.TrimSpace(inputJSON) != "" {
		_ = json.Unmarshal([]byte(inputJSON), &direct)
	}
	if len(direct) > 0 {
		input = direct
	}
	if len(input) == 0 {
		for key, value := range payload {
			if key == "platforms" || key == "runId" {
				continue
			}
			input[key] = value
		}
	}
	platforms := make([]string, 0)
	collect := func(raw any) {
		items, ok := raw.([]any)
		if !ok {
			return
		}
		for _, item := range items {
			if value, ok := item.(string); ok && strings.TrimSpace(value) != "" {
				platforms = append(platforms, value)
			}
		}
	}
	collect(payload["platforms"])
	if len(platforms) == 0 {
		collect(input["platforms"])
	}
	if _, ok := input["platforms"]; !ok {
		input["platforms"] = platforms
	}
	return input, platforms
}

// CollectionCounts returns pending and active collection task counts. Pending
// tasks are scheduled or waiting for an attempt; active tasks are currently
// running or waiting on the browser extension.
func (r *Dashboard) CollectionCounts(ctx context.Context) (DashboardCollectionCounts, error) {
	if err := r.requireDB(); err != nil {
		return DashboardCollectionCounts{}, err
	}
	var out DashboardCollectionCounts
	err := r.db.QueryRowContext(ctx, `
		SELECT
		  COALESCE(SUM(CASE WHEN status IN ('pending', 'queued', 'retry_scheduled') THEN 1 ELSE 0 END), 0),
		  COALESCE(SUM(CASE WHEN status IN ('running', 'waiting_for_browser') THEN 1 ELSE 0 END), 0)
		  FROM tasks
		 WHERE type LIKE 'collection.%' OR legacy_kind IN ('collection', 'research.collection')`).
		Scan(&out.PendingTasks, &out.ActiveTasks)
	if err != nil {
		return DashboardCollectionCounts{}, fmt.Errorf("dashboard collection counts: %w", err)
	}
	return out, nil
}

// CountTasks returns the total number of research task rows.
func (r *Dashboard) CountTasks(ctx context.Context) (int, error) {
	if err := r.requireDB(); err != nil {
		return 0, err
	}
	return r.scalar(ctx, `SELECT COUNT(*) FROM tasks WHERE type LIKE 'collection.%' OR legacy_kind IN ('collection', 'research.collection')`)
}

// MarshalInputJSON is a small helper used by tests and callers that need a
// compact JSON representation of a task input.
func MarshalDashboardInput(input map[string]any) string {
	if input == nil {
		return "{}"
	}
	raw, err := json.Marshal(input)
	if err != nil {
		return "{}"
	}
	return string(raw)
}
