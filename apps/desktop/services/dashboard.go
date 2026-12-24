package services

import (
	"context"
	"database/sql"
	"sort"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

const (
	dashboardScanLimit = 200
	dashboardListLimit = 5
)

var dashboardWarnings = []string{
	"Dashboard counts come from locally persisted data, not platform-wide totals.",
	"Growing niches, competition changes and profitable opportunities are unavailable until trend, competition-history and profit integration are complete.",
}

// DashboardCounts mirrors DashboardCountsSchema.
type DashboardCounts struct {
	Platforms           int `json:"platforms"`
	Listings            int `json:"listings"`
	Sellers             int `json:"sellers"`
	Reviews             int `json:"reviews"`
	Opportunities       int `json:"opportunities"`
	ResearchTasks       int `json:"researchTasks"`
	Products            int `json:"products"`
	ProvisionalProducts int `json:"provisionalProducts"`
	PendingMerges       int `json:"pendingMerges"`
	WatchProducts       int `json:"watchProducts"`
	PursueProducts      int `json:"pursueProducts"`
}

// DashboardNamedItem mirrors DashboardNamedItemSchema.
type DashboardNamedItem struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Description *string `json:"description,omitempty"`
}

// DashboardCollectionStatus mirrors DashboardCollectionStatusSchema.
// Connected is nil when no connection probe is configured.
type DashboardCollectionStatus struct {
	Connected    *bool `json:"connected,omitempty"`
	PendingTasks int   `json:"pendingTasks"`
	ActiveTasks  int   `json:"activeTasks"`
}

// DashboardSummary mirrors DashboardSummarySchema.
type DashboardSummary struct {
	Available               bool                                 `json:"available"`
	Counts                  DashboardCounts                      `json:"counts"`
	RecentTasks             []repositories.DashboardResearchTask `json:"recentTasks"`
	TopOpportunities        []Opportunity                        `json:"topOpportunities"`
	NewOpportunities        []Opportunity                        `json:"newOpportunities,omitempty"`
	GrowingNiches           []DashboardNamedItem                 `json:"growingNiches,omitempty"`
	CompetitionChanges      []DashboardNamedItem                 `json:"competitionChanges,omitempty"`
	ProfitableOpportunities []Opportunity                        `json:"profitableOpportunities,omitempty"`
	CollectionStatus        *DashboardCollectionStatus           `json:"collectionStatus,omitempty"`
	Warnings                []string                             `json:"warnings"`
}

// DashboardServiceOptions injects optional cross-domain collaborators.
type DashboardServiceOptions struct {
	// CollectionConnected reports whether the browser extension channel is
	// connected. When nil, the summary exposes task counts without guessing
	// the connection state.
	CollectionConnected func() bool
}

// DashboardService exposes dashboard aggregation bindings to the frontend.
type DashboardService struct {
	db            *sql.DB
	dashboard     *repositories.Dashboard
	opportunities *repositories.Opportunities
	connected     func() bool
}

// NewDashboardService creates a DashboardService backed by db.
func NewDashboardService(db *sql.DB) *DashboardService {
	return NewDashboardServiceWithOptions(db, DashboardServiceOptions{})
}

// NewDashboardServiceWithOptions creates a DashboardService with injected collaborators.
func NewDashboardServiceWithOptions(db *sql.DB, opts DashboardServiceOptions) *DashboardService {
	return &DashboardService{
		db:            db,
		dashboard:     repositories.NewDashboard(db),
		opportunities: repositories.NewOpportunities(db),
		connected:     opts.CollectionConnected,
	}
}

func (s *DashboardService) requireStore() error {
	if s == nil || s.db == nil || s.dashboard == nil || s.opportunities == nil {
		return apperr.New(apperr.CodeInternal, "database is not configured")
	}
	return nil
}

func dashboardCompareTopOpportunities(left, right Opportunity) bool {
	leftScore := -1.0
	rightScore := -1.0
	leftHas, rightHas := left.Score != nil, right.Score != nil
	if leftHas {
		leftScore = *left.Score
	}
	if rightHas {
		rightScore = *right.Score
	}
	if leftHas != rightHas {
		return leftHas
	}
	if leftScore != rightScore {
		return leftScore > rightScore
	}
	if left.CreatedAt != right.CreatedAt {
		return left.CreatedAt > right.CreatedAt
	}
	return left.ID < right.ID
}

func dashboardCompareNewOpportunities(left, right Opportunity) bool {
	if left.CreatedAt != right.CreatedAt {
		return left.CreatedAt > right.CreatedAt
	}
	return left.ID < right.ID
}

// GetSummary aggregates locally persisted dashboard counts and lists.
func (s *DashboardService) GetSummary() (DashboardSummary, error) {
	if err := s.requireStore(); err != nil {
		return DashboardSummary{}, err
	}
	ctx := context.Background()
	counts, err := s.dashboard.Counts(ctx)
	if err != nil {
		return DashboardSummary{}, internalError(err)
	}
	tasks, err := s.dashboard.RecentTasks(ctx, dashboardScanLimit)
	if err != nil {
		return DashboardSummary{}, internalError(err)
	}
	collectionCounts, err := s.dashboard.CollectionCounts(ctx)
	if err != nil {
		return DashboardSummary{}, internalError(err)
	}
	opportunityRecords, err := s.opportunities.List(ctx, repositories.OpportunityListFilter{Limit: dashboardScanLimit})
	if err != nil {
		return DashboardSummary{}, internalError(err)
	}
	opportunities := make([]Opportunity, 0, len(opportunityRecords))
	for _, record := range opportunityRecords {
		opportunities = append(opportunities, toOpportunityDTO(record))
	}

	top := append([]Opportunity(nil), opportunities...)
	sort.SliceStable(top, func(i, j int) bool {
		return dashboardCompareTopOpportunities(top[i], top[j])
	})
	if len(top) > dashboardListLimit {
		top = top[:dashboardListLimit]
	}
	if top == nil {
		top = make([]Opportunity, 0)
	}

	newOpps := append([]Opportunity(nil), opportunities...)
	sort.SliceStable(newOpps, func(i, j int) bool {
		return dashboardCompareNewOpportunities(newOpps[i], newOpps[j])
	})
	if len(newOpps) > dashboardListLimit {
		newOpps = newOpps[:dashboardListLimit]
	}
	if newOpps == nil {
		newOpps = make([]Opportunity, 0)
	}

	filteredTasks := append([]repositories.DashboardResearchTask(nil), tasks...)
	sort.SliceStable(filteredTasks, func(i, j int) bool {
		if filteredTasks[i].CreatedAt != filteredTasks[j].CreatedAt {
			return filteredTasks[i].CreatedAt > filteredTasks[j].CreatedAt
		}
		return filteredTasks[i].ID < filteredTasks[j].ID
	})
	if len(filteredTasks) > dashboardListLimit {
		filteredTasks = filteredTasks[:dashboardListLimit]
	}
	if filteredTasks == nil {
		filteredTasks = make([]repositories.DashboardResearchTask, 0)
	}
	for i := range filteredTasks {
		if filteredTasks[i].Platforms == nil {
			filteredTasks[i].Platforms = make([]string, 0)
		}
		if filteredTasks[i].Input == nil {
			filteredTasks[i].Input = map[string]any{}
		}
	}

	collectionStatus := &DashboardCollectionStatus{
		PendingTasks: collectionCounts.PendingTasks,
		ActiveTasks:  collectionCounts.ActiveTasks,
	}
	if s.connected != nil {
		connected := s.connected()
		collectionStatus.Connected = &connected
	}

	warnings := append([]string(nil), dashboardWarnings...)
	return DashboardSummary{
		Available: true,
		Counts: DashboardCounts{
			Platforms:           counts.Platforms,
			Listings:            counts.Listings,
			Sellers:             counts.Sellers,
			Reviews:             counts.Reviews,
			Opportunities:       counts.Opportunities,
			ResearchTasks:       counts.ResearchTasks,
			Products:            counts.Products,
			ProvisionalProducts: counts.ProvisionalProducts,
			PendingMerges:       counts.PendingMerges,
			WatchProducts:       counts.WatchProducts,
			PursueProducts:      counts.PursueProducts,
		},
		RecentTasks:      filteredTasks,
		TopOpportunities: top,
		NewOpportunities: newOpps,
		CollectionStatus: collectionStatus,
		Warnings:         warnings,
	}, nil
}

// GetDashboardSummary is an alias for GetSummary.
func (s *DashboardService) GetDashboardSummary() (DashboardSummary, error) {
	return s.GetSummary()
}
