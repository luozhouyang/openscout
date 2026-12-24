package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

const (
	socialPostsPageSizeDefault    = 50
	socialPostsPageSizeMax        = 200
	socialCapturesPageSizeDefault = 50
	socialCapturesPageSizeMax     = 200
	socialCapturePostsDefault     = 50
	socialCapturePostsMax         = 200
	socialCaptureCommentsDefault  = 100
	socialCaptureCommentsMax      = 500
	socialCommentsPageSizeDefault = 100
	socialCommentsPageSizeMax     = 500
	socialPostsScanMax            = 500
	socialSummaryTitleMax         = 500
	socialSummaryTextMax          = 500
	socialCommentTextMax          = 20000
	socialSummaryWarningsMax      = 50
	socialSummaryErrorsMax        = 100
	socialErrorCodeMax            = 64
	socialErrorMessageMax         = 500
	socialCaptureProvider         = "chrome-extension"
	socialCaptureKind             = "user-assisted"
	socialCaptureAccessMethod     = "user-assisted"
	socialCaptureStatusPending    = "pending"
	socialCaptureStatusCancelled  = "cancelled"
)

var socialPlatforms = []string{"tiktok", "pinterest", "reddit", "instagram", "youtube", "x"}
var socialPlatformSet = map[string]bool{
	"tiktok": true, "pinterest": true, "reddit": true, "instagram": true, "youtube": true, "x": true,
}
var socialRunStatuses = map[string]bool{
	"pending": true, "running": true, "completed": true, "partial": true, "failed": true, "cancelled": true,
}
var socialSubjectTypes = map[string]bool{
	"listing": true, "product": true, "niche": true, "keyword": true, "opportunity": true, "category": true,
}
var socialDepths = map[string]bool{
	"posts": true, "posts_metrics": true, "posts_metrics_comments": true,
}
var socialIsoTimestampPattern = regexp.MustCompile("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:\\d{2})$")

// ---------------------------------------------------------------------------
// Social input DTOs
// ---------------------------------------------------------------------------

// SocialListPostsInput mirrors SocialPostsListInputSchema.
type SocialListPostsInput struct {
	Platform  string `json:"platform,omitempty"`
	Query     string `json:"query,omitempty"`
	ProductID string `json:"productId,omitempty"`
	Limit     int    `json:"limit,omitempty"`
	Offset    int    `json:"offset,omitempty"`
}

// SocialListCommentsInput mirrors SocialListCommentsInputSchema.
type SocialListCommentsInput struct {
	PostID string `json:"postId"`
	Limit  int    `json:"limit,omitempty"`
}

// SocialListCapturesInput mirrors SocialListCapturesInputSchema.
type SocialListCapturesInput struct {
	Limit  int    `json:"limit,omitempty"`
	Status string `json:"status,omitempty"`
}

// SocialGetCaptureInput mirrors SocialGetCaptureInputSchema.
type SocialGetCaptureInput struct {
	RunID        string `json:"runId"`
	PostLimit    int    `json:"postLimit,omitempty"`
	CommentLimit int    `json:"commentLimit,omitempty"`
}

// SocialCancelCaptureInput mirrors the cancelCapture IPC input.
type SocialCancelCaptureInput struct {
	RunID string `json:"runId"`
}

// SocialDeleteCapturesInput carries the capture run ids to delete permanently.
type SocialDeleteCapturesInput struct {
	IDs []string `json:"ids"`
}

// SocialDeleteCapturesOutput reports how many capture runs were deleted.
type SocialDeleteCapturesOutput struct {
	Deleted int `json:"deleted"`
}

// SocialStartCaptureInput mirrors SocialStartCaptureInputSchema.
type SocialStartCaptureInput struct {
	Platform           string               `json:"platform"`
	Target             SocialCaptureTarget  `json:"target"`
	Depth              string               `json:"depth"`
	Subject            SocialCaptureSubject `json:"subject"`
	Query              string               `json:"query,omitempty"`
	Window             *SocialCaptureWindow `json:"window,omitempty"`
	MaxItems           int                  `json:"maxItems,omitempty"`
	MaxPages           int                  `json:"maxPages,omitempty"`
	MaxDetailPosts     int                  `json:"maxDetailPosts,omitempty"`
	MaxCommentsPerPost int                  `json:"maxCommentsPerPost,omitempty"`
	MaxComments        int                  `json:"maxComments,omitempty"`
}

// SocialStartSessionInput mirrors SocialStartCaptureSessionInputSchema.
type SocialStartSessionInput struct {
	Platform string                    `json:"platform"`
	Query    string                    `json:"query"`
	Subject  SocialCaptureSubject      `json:"subject"`
	Caps     *SocialSessionCaptureCaps `json:"caps,omitempty"`
}

// SocialSessionCaptureCaps are the optional session caps.
type SocialSessionCaptureCaps struct {
	MaxItems           int `json:"maxItems,omitempty"`
	MaxPages           int `json:"maxPages,omitempty"`
	MaxCommentsPerPost int `json:"maxCommentsPerPost,omitempty"`
	MaxComments        int `json:"maxComments,omitempty"`
}

// SocialCaptureTarget is either a search or URL capture target.
type SocialCaptureTarget struct {
	Kind  string `json:"kind"`
	Query string `json:"query,omitempty"`
	URL   string `json:"url,omitempty"`
}

// SocialCaptureSubject anchors a capture run to a subject.
type SocialCaptureSubject struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

// SocialCaptureWindow is an optional declared capture window.
type SocialCaptureWindow struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// SocialCaptureTask is the task envelope handed to the capture transport.
type SocialCaptureTask struct {
	TaskID             string               `json:"taskId"`
	Platform           string               `json:"platform"`
	Target             SocialCaptureTarget  `json:"target"`
	Depth              string               `json:"depth"`
	MaxItems           int                  `json:"maxItems,omitempty"`
	MaxPages           int                  `json:"maxPages,omitempty"`
	MaxDetailPosts     int                  `json:"maxDetailPosts,omitempty"`
	MaxCommentsPerPost int                  `json:"maxCommentsPerPost,omitempty"`
	MaxComments        int                  `json:"maxComments,omitempty"`
	Subject            SocialCaptureSubject `json:"subject"`
	Window             *SocialCaptureWindow `json:"window,omitempty"`
}

// SocialListSignalsInput filters the social_signals read model.
type SocialListSignalsInput struct {
	SubjectType string `json:"subjectType,omitempty"`
	SubjectID   string `json:"subjectId,omitempty"`
	Platform    string `json:"platform,omitempty"`
	SignalType  string `json:"signalType,omitempty"`
	Limit       int    `json:"limit,omitempty"`
	Offset      int    `json:"offset,omitempty"`
}

// SocialListTrendsInput filters the social_trend_points read model.
type SocialListTrendsInput struct {
	Platform    string `json:"platform,omitempty"`
	Provider    string `json:"provider,omitempty"`
	Term        string `json:"term,omitempty"`
	Query       string `json:"query,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Region      string `json:"region,omitempty"`
	Granularity string `json:"granularity,omitempty"`
	From        string `json:"from,omitempty"`
	To          string `json:"to,omitempty"`
	Limit       int    `json:"limit,omitempty"`
	Offset      int    `json:"offset,omitempty"`
}

// SocialListAuthorsInput filters the social_authors read model.
type SocialListAuthorsInput struct {
	Platform string `json:"platform,omitempty"`
	Query    string `json:"query,omitempty"`
	Limit    int    `json:"limit,omitempty"`
	Offset   int    `json:"offset,omitempty"`
}

// ---------------------------------------------------------------------------
// Social output DTOs (camelCase JSON matching @openscout/contracts)
// ---------------------------------------------------------------------------

// SocialPostSummary mirrors SocialPostSummarySchema.
type SocialPostSummary struct {
	ID           string  `json:"id"`
	PlatformID   string  `json:"platformId"`
	ExternalID   string  `json:"externalId"`
	Kind         string  `json:"kind"`
	URL          string  `json:"url"`
	Title        *string `json:"title,omitempty"`
	Text         *string `json:"text,omitempty"`
	AuthorHandle *string `json:"authorHandle,omitempty"`
	PublishedAt  *string `json:"publishedAt,omitempty"`
	LastSeenAt   string  `json:"lastSeenAt"`
}

// SocialListPostsOutput mirrors SocialPostsListResultSchema.
type SocialListPostsOutput struct {
	Items    []SocialPostSummary `json:"items"`
	Total    int                 `json:"total"`
	Warnings []string            `json:"warnings"`
}

// SocialCommentSummary mirrors SocialCommentSummarySchema.
type SocialCommentSummary struct {
	ID           string   `json:"id"`
	PostID       string   `json:"postId"`
	PlatformID   string   `json:"platformId"`
	ExternalID   string   `json:"externalId"`
	ParentID     *string  `json:"parentId,omitempty"`
	Text         *string  `json:"text,omitempty"`
	AuthorHandle *string  `json:"authorHandle,omitempty"`
	PublishedAt  *string  `json:"publishedAt,omitempty"`
	CollectedAt  string   `json:"collectedAt"`
	EvidenceIDs  []string `json:"evidenceIds"`
}

// SocialListCommentsOutput mirrors the listComments result.
type SocialListCommentsOutput struct {
	Comments  []SocialCommentSummary `json:"comments"`
	Truncated bool                   `json:"truncated"`
}

// SocialCaptureRunError is one bounded capture diagnostic.
type SocialCaptureRunError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// SocialCaptureRunSummary mirrors SocialCaptureRunSummarySchema.
type SocialCaptureRunSummary struct {
	ID           string                  `json:"id"`
	PlatformID   string                  `json:"platformId"`
	Mode         string                  `json:"mode"`
	Status       string                  `json:"status"`
	Query        *string                 `json:"query,omitempty"`
	Subject      *SocialCaptureSubject   `json:"subject,omitempty"`
	PostCount    int                     `json:"postCount"`
	CommentCount int                     `json:"commentCount"`
	ErrorCount   int                     `json:"errorCount"`
	Warnings     []string                `json:"warnings"`
	Errors       []SocialCaptureRunError `json:"errors"`
	StartedAt    *string                 `json:"startedAt,omitempty"`
	CompletedAt  *string                 `json:"completedAt,omitempty"`
	CreatedAt    string                  `json:"createdAt"`
}

// SocialListCapturesOutput mirrors the listCaptures result.
type SocialListCapturesOutput struct {
	Runs      []SocialCaptureRunSummary `json:"runs"`
	Truncated bool                      `json:"truncated"`
}

// SocialGetCaptureOutput mirrors SocialCaptureRunDetailSchema.
type SocialGetCaptureOutput struct {
	Run       SocialCaptureRunSummary `json:"run"`
	Posts     []SocialPostSummary     `json:"posts"`
	Comments  []SocialCommentSummary  `json:"comments"`
	Truncated bool                    `json:"truncated"`
}

// SocialStartSessionResult mirrors SocialStartCaptureSessionResultSchema.
type SocialStartSessionResult struct {
	RequestID string `json:"requestId"`
}

// SocialSignalWindow mirrors SocialSignalSchema.window.
type SocialSignalWindow struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// SocialSignal mirrors SocialSignalSchema.
type SocialSignal struct {
	ID          string             `json:"id"`
	SubjectType string             `json:"subjectType"`
	SubjectID   string             `json:"subjectId"`
	PlatformID  string             `json:"platformId"`
	SignalType  string             `json:"signalType"`
	Score       *float64           `json:"score,omitempty"`
	Confidence  float64            `json:"confidence"`
	SampleSize  int                `json:"sampleSize"`
	Window      SocialSignalWindow `json:"window"`
	EvidenceIDs []string           `json:"evidenceIds"`
	Methodology string             `json:"methodology"`
	Version     string             `json:"version"`
	ComputedAt  string             `json:"computedAt"`
}

// SocialListSignalsOutput is the read model returned by ListSignals.
type SocialListSignalsOutput struct {
	Items []SocialSignal `json:"items"`
	Total int            `json:"total"`
}

// SocialTrendProvenance is derived from the source ingest run when known.
type SocialTrendProvenance struct {
	AccessMethod string  `json:"accessMethod"`
	ProviderID   *string `json:"providerId,omitempty"`
	CollectedAt  string  `json:"collectedAt"`
}

// SocialTrendPoint mirrors SocialTrendPointSchema for persisted trend points.
type SocialTrendPoint struct {
	PlatformID  string                 `json:"platformId"`
	Provider    *string                `json:"provider,omitempty"`
	Term        string                 `json:"term"`
	Kind        string                 `json:"kind"`
	Region      *string                `json:"region,omitempty"`
	Granularity *string                `json:"granularity,omitempty"`
	ObservedAt  string                 `json:"observedAt"`
	Rank        *int                   `json:"rank,omitempty"`
	Value       *float64               `json:"value,omitempty"`
	ChangePct   *float64               `json:"changePct,omitempty"`
	Provenance  *SocialTrendProvenance `json:"provenance,omitempty"`
}

// SocialListTrendsOutput is the read model returned by ListTrends.
type SocialListTrendsOutput struct {
	Items []SocialTrendPoint `json:"items"`
	Total int                `json:"total"`
}

// SocialAuthor mirrors the SocialAuthorSchema read model.
type SocialAuthor struct {
	PlatformID     string  `json:"platformId"`
	ExternalID     string  `json:"externalId"`
	Handle         *string `json:"handle,omitempty"`
	DisplayName    *string `json:"displayName,omitempty"`
	AvatarURL      *string `json:"avatarUrl,omitempty"`
	Bio            *string `json:"bio,omitempty"`
	ProfileURL     *string `json:"profileUrl,omitempty"`
	FollowerCount  *int    `json:"followerCount,omitempty"`
	FollowingCount *int    `json:"followingCount,omitempty"`
	PostCount      *int    `json:"postCount,omitempty"`
	IsVerified     *bool   `json:"isVerified,omitempty"`
	JoinedAt       *string `json:"joinedAt,omitempty"`
}

// SocialListAuthorsOutput is the read model returned by ListAuthors.
type SocialListAuthorsOutput struct {
	Items []SocialAuthor `json:"items"`
	Total int            `json:"total"`
}

// ---------------------------------------------------------------------------
// Social capture transport + service
// ---------------------------------------------------------------------------

// SocialCaptureTransport is the injectable capture channel used to enqueue
// tasks, cancel runs and request user-assisted sessions. Without one, capture
// start/session operations report BROWSER_DISCONNECTED and persist no runs.
type SocialCaptureTransport interface {
	IsConnected() bool
	StartTask(ctx context.Context, task SocialCaptureTask) error
	CancelTask(ctx context.Context, runID string) error
	RequestSession(ctx context.Context, input SocialStartSessionInput) (requestID string, err error)
}

// ChannelSocialTransport adapts the desktop extension channel to
// SocialCaptureTransport so capture start, cancel and session requests reach
// the extension over real channel envelopes.
type ChannelSocialTransport struct {
	server *channel.Server
}

var _ SocialCaptureTransport = (*ChannelSocialTransport)(nil)

// NewChannelSocialTransport wraps server as a SocialCaptureTransport.
func NewChannelSocialTransport(server *channel.Server) *ChannelSocialTransport {
	return &ChannelSocialTransport{server: server}
}

func (t *ChannelSocialTransport) IsConnected() bool {
	return t != nil && t.server != nil && t.server.Status().Connected
}

func (t *ChannelSocialTransport) sendEnvelope(msgType, correlationID string, payload any) error {
	if !t.IsConnected() {
		return apperr.New("BROWSER_DISCONNECTED", "The extension is not connected")
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return apperr.New(apperr.CodeInternal, "encode social capture envelope: "+err.Error())
	}
	envelope := channel.MessageEnvelope{
		ID:            "social-env-" + generateServiceUUID(),
		Version:       "1",
		Type:          msgType,
		Timestamp:     time.Now().UTC().Format(time.RFC3339),
		Source:        "desktop",
		Target:        "extension",
		CorrelationID: correlationID,
		Data:          data,
	}
	if err := t.server.Send(envelope); err != nil {
		return apperr.New("BROWSER_DISCONNECTED", "The extension is not connected")
	}
	return nil
}

// StartTask sends social.capture.task to the extension.
func (t *ChannelSocialTransport) StartTask(_ context.Context, task SocialCaptureTask) error {
	return t.sendEnvelope("social.capture.task", task.TaskID, task)
}

// CancelTask sends social.capture.cancel for one task run.
func (t *ChannelSocialTransport) CancelTask(_ context.Context, runID string) error {
	return t.sendEnvelope("social.capture.cancel", runID, map[string]any{"taskId": runID})
}

// RequestSession sends social.capture.session.request and returns the
// generated request id the popup uses to arm the user-assisted session.
func (t *ChannelSocialTransport) RequestSession(_ context.Context, input SocialStartSessionInput) (string, error) {
	requestID := "session-request-" + generateServiceUUID()
	payload := map[string]any{
		"requestId": requestID,
		"platform":  input.Platform,
		"query":     strings.TrimSpace(input.Query),
		"subject": map[string]any{
			"type": input.Subject.Type,
			"id":   input.Subject.ID,
		},
	}
	if input.Caps != nil {
		payload["caps"] = input.Caps
	}
	if err := t.sendEnvelope("social.capture.session.request", requestID, payload); err != nil {
		return "", err
	}
	return requestID, nil
}

// SocialServiceOptions configures SocialService; mainly useful for tests.
type SocialServiceOptions struct {
	DB         *sql.DB
	Repository *repositories.Social
	Transport  SocialCaptureTransport
	Now        func() time.Time
	CreateID   func() string
}

// SocialService exposes social capture and read models to Wails.
type SocialService struct {
	repo      *repositories.Social
	transport SocialCaptureTransport
	now       func() time.Time
	createID  func() string
}

// NewSocialService creates a SocialService backed by db.
func NewSocialService(db *sql.DB) *SocialService {
	return NewSocialServiceWithOptions(SocialServiceOptions{DB: db})
}

// NewSocialServiceWithOptions creates a SocialService with injected dependencies.
func NewSocialServiceWithOptions(opts SocialServiceOptions) *SocialService {
	repo := opts.Repository
	if repo == nil && opts.DB != nil {
		repo = repositories.NewSocial(opts.DB)
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	createID := opts.CreateID
	if createID == nil {
		createID = generateServiceUUID
	}
	return &SocialService{
		repo:      repo,
		transport: opts.Transport,
		now:       now,
		createID:  createID,
	}
}

func (s *SocialService) socialRepo() (*repositories.Social, error) {
	if s == nil || s.repo == nil {
		return nil, apperr.New(apperr.CodeInternal, "social service is not configured")
	}
	return s.repo, nil
}

func socialNowISO(now time.Time) string {
	return now.UTC().Format("2006-01-02T15:04:05.000Z")
}

func socialTruncate(value string, max int) string {
	runes := []rune(value)
	if len(runes) <= max {
		return value
	}
	if max <= 1 {
		return string(runes[:max])
	}
	return string(runes[:max-1]) + "…"
}

func socialBoundedLimit(value, fallback, max int) int {
	if value <= 0 {
		return fallback
	}
	if value > max {
		return max
	}
	return value
}

func socialRunNotFound(runID string) error {
	return apperr.New(apperr.CodeNotFound, "social capture run not found: "+runID,
		apperr.WithContext(map[string]any{"runId": runID}))
}

func socialValidatePlatform(platform string, required bool) error {
	if platform == "" {
		if required {
			return invalidInput("platform is required")
		}
		return nil
	}
	if !socialPlatformSet[platform] {
		return invalidInput("platform must be one of tiktok, pinterest, reddit, instagram, youtube, x")
	}
	return nil
}

func socialParseTimestamp(value string) (time.Time, bool) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return time.Time{}, false
	}
	if parsed, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
		return parsed, true
	}
	if parsed, err := time.Parse("2006-01-02", trimmed); err == nil {
		return parsed.UTC(), true
	}
	return time.Time{}, false
}

func socialValidateSubject(subject SocialCaptureSubject) error {
	if !socialSubjectTypes[subject.Type] {
		return invalidInput("subject.type must be one of listing, product, niche, keyword, opportunity, category")
	}
	if strings.TrimSpace(subject.ID) == "" {
		return invalidInput("subject.id is required")
	}
	return nil
}

func socialValidateWindow(window *SocialCaptureWindow) error {
	if window == nil {
		return nil
	}
	from, ok := socialParseTimestamp(window.From)
	if !ok {
		return invalidInput("capture window.from must be a valid timestamp")
	}
	to, ok := socialParseTimestamp(window.To)
	if !ok {
		return invalidInput("capture window.to must be a valid timestamp")
	}
	if from.After(to) {
		return invalidInput("capture window must be a valid range")
	}
	return nil
}

func socialValidateCap(field string, value, max int) error {
	if value < 0 {
		return invalidInput(field + " must be a positive integer")
	}
	if value > max {
		return invalidInput(fmt.Sprintf("%s must be at most %d", field, max))
	}
	return nil
}

func socialValidateURL(raw string) error {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return invalidInput("target.url must be a valid http(s) URL")
	}
	return nil
}

func socialIsIsoTimestamp(value string) bool {
	return socialIsoTimestampPattern.MatchString(value)
}

func socialParseJSONList(raw string) []string {
	out := make([]string, 0)
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil || out == nil {
		return make([]string, 0)
	}
	return out
}

type socialRunErrorJSON struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func socialBoundedWarnings(raw string) []string {
	var values []any
	if strings.TrimSpace(raw) != "" {
		if err := json.Unmarshal([]byte(raw), &values); err != nil {
			values = nil
		}
	}
	out := make([]string, 0)
	for _, value := range values {
		s, ok := value.(string)
		if !ok || s == "" {
			continue
		}
		out = append(out, socialTruncate(s, socialErrorMessageMax))
	}
	if len(out) > socialSummaryWarningsMax {
		out = out[len(out)-socialSummaryWarningsMax:]
	}
	return out
}

func socialBoundedErrors(raw string) []SocialCaptureRunError {
	var values []any
	if strings.TrimSpace(raw) != "" {
		if err := json.Unmarshal([]byte(raw), &values); err != nil {
			values = nil
		}
	}
	out := make([]SocialCaptureRunError, 0)
	for _, value := range values {
		record, ok := value.(map[string]any)
		if !ok {
			continue
		}
		code, ok := record["code"].(string)
		if !ok || code == "" {
			continue
		}
		message := code
		if m, ok := record["message"].(string); ok && m != "" {
			message = m
		}
		out = append(out, SocialCaptureRunError{
			Code:    socialTruncate(code, socialErrorCodeMax),
			Message: socialTruncate(message, socialErrorMessageMax),
		})
	}
	if len(out) > socialSummaryErrorsMax {
		out = out[len(out)-socialSummaryErrorsMax:]
	}
	return out
}

func socialSummaryFromRun(run repositories.SocialIngestRunRecord) (SocialCaptureRunSummary, bool) {
	platform := ""
	for _, candidate := range socialParseJSONList(run.PlatformsJSON) {
		if socialPlatformSet[candidate] {
			platform = candidate
			break
		}
	}
	if platform == "" || run.Mode == nil {
		return SocialCaptureRunSummary{}, false
	}
	mode := *run.Mode
	if mode != "task" && mode != "session" {
		return SocialCaptureRunSummary{}, false
	}
	if !socialRunStatuses[run.Status] {
		return SocialCaptureRunSummary{}, false
	}
	if run.PostCount < 0 || run.CommentCount < 0 || run.ErrorCount < 0 {
		return SocialCaptureRunSummary{}, false
	}
	if strings.TrimSpace(run.CreatedAt) == "" || !socialIsIsoTimestamp(run.CreatedAt) {
		return SocialCaptureRunSummary{}, false
	}
	summary := SocialCaptureRunSummary{
		ID:           run.ID,
		PlatformID:   platform,
		Mode:         mode,
		Status:       run.Status,
		PostCount:    run.PostCount,
		CommentCount: run.CommentCount,
		ErrorCount:   run.ErrorCount,
		Warnings:     socialBoundedWarnings(run.WarningsJSON),
		Errors:       socialBoundedErrors(run.ErrorsJSON),
		CreatedAt:    run.CreatedAt,
	}
	if run.Query != nil {
		query := strings.TrimSpace(*run.Query)
		if query != "" && len(query) <= 200 {
			summary.Query = &query
		}
	}
	if run.SubjectJSON != nil && strings.TrimSpace(*run.SubjectJSON) != "" {
		var subject SocialCaptureSubject
		if err := json.Unmarshal([]byte(*run.SubjectJSON), &subject); err == nil {
			if socialSubjectTypes[subject.Type] && strings.TrimSpace(subject.ID) != "" {
				summary.Subject = &subject
			}
		}
	}
	if run.StartedAt != nil && socialIsIsoTimestamp(*run.StartedAt) {
		value := *run.StartedAt
		summary.StartedAt = &value
	}
	if run.CompletedAt != nil && socialIsIsoTimestamp(*run.CompletedAt) {
		value := *run.CompletedAt
		summary.CompletedAt = &value
	}
	return summary, true
}

func socialPostSummary(row repositories.SocialPostRecord) SocialPostSummary {
	summary := SocialPostSummary{
		ID:         row.ID,
		PlatformID: row.PlatformID,
		ExternalID: row.ExternalID,
		Kind:       row.Kind,
		URL:        row.URL,
		LastSeenAt: row.LastSeenAt,
	}
	if row.Title != nil {
		value := socialTruncate(*row.Title, socialSummaryTitleMax)
		summary.Title = &value
	}
	if row.Text != nil {
		value := socialTruncate(*row.Text, socialSummaryTextMax)
		summary.Text = &value
	}
	if row.AuthorHandle != nil {
		value := *row.AuthorHandle
		summary.AuthorHandle = &value
	}
	if row.PublishedAt != nil {
		value := *row.PublishedAt
		summary.PublishedAt = &value
	}
	return summary
}

func socialCommentSummary(row repositories.SocialCommentRecord) SocialCommentSummary {
	summary := SocialCommentSummary{
		ID:          row.ID,
		PostID:      row.PostID,
		PlatformID:  row.PlatformID,
		ExternalID:  row.ExternalID,
		CollectedAt: row.CollectedAt,
		EvidenceIDs: append([]string{}, row.EvidenceIDs...),
	}
	if row.ParentID != nil {
		value := *row.ParentID
		summary.ParentID = &value
	}
	if row.Text != nil {
		value := socialTruncate(*row.Text, socialCommentTextMax)
		summary.Text = &value
	}
	if row.AuthorHandle != nil {
		value := *row.AuthorHandle
		summary.AuthorHandle = &value
	}
	if row.PublishedAt != nil {
		value := *row.PublishedAt
		summary.PublishedAt = &value
	}
	return summary
}

// ListPosts returns the bounded recent-posts feed (newest observation first).
func (s *SocialService) ListPosts(input SocialListPostsInput) (SocialListPostsOutput, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialListPostsOutput{}, err
	}
	if err := socialValidatePlatform(input.Platform, false); err != nil {
		return SocialListPostsOutput{}, err
	}
	query := strings.TrimSpace(input.Query)
	if query != "" && len(query) > 200 {
		return SocialListPostsOutput{}, invalidInput("query must be at most 200 characters")
	}
	if input.Offset < 0 {
		return SocialListPostsOutput{}, invalidInput("offset must not be negative")
	}
	if input.Limit < 0 {
		return SocialListPostsOutput{}, invalidInput("limit must be positive")
	}
	limit := socialBoundedLimit(input.Limit, socialPostsPageSizeDefault, socialPostsPageSizeMax)
	offset := input.Offset
	ctx := context.Background()

	if input.ProductID != "" {
		rows, err := repo.ListPostsByProduct(ctx, input.ProductID, input.Platform, query)
		if err != nil {
			return SocialListPostsOutput{}, internalError(err)
		}
		total := len(rows)
		items := make([]SocialPostSummary, 0)
		if offset < total {
			end := offset + limit
			if end > total {
				end = total
			}
			for _, row := range rows[offset:end] {
				items = append(items, socialPostSummary(row))
			}
		}
		return SocialListPostsOutput{Items: items, Total: total, Warnings: make([]string, 0)}, nil
	}

	scanSize := offset + limit
	if scanSize > socialPostsScanMax {
		scanSize = socialPostsScanMax
	}
	var rows []repositories.SocialPostRecord
	truncated := false
	if query != "" {
		matched, err := repo.SearchPosts(ctx, query, scanSize, input.Platform)
		if err != nil {
			return SocialListPostsOutput{}, internalError(err)
		}
		rows = matched
		truncated = len(matched) >= scanSize
	} else if input.Platform != "" {
		platformRows, err := repo.ListPostsByPlatform(ctx, input.Platform, scanSize)
		if err != nil {
			return SocialListPostsOutput{}, internalError(err)
		}
		rows = platformRows
		truncated = len(platformRows) >= scanSize
	} else {
		for _, platform := range socialPlatforms {
			platformRows, err := repo.ListPostsByPlatform(ctx, platform, scanSize)
			if err != nil {
				return SocialListPostsOutput{}, internalError(err)
			}
			if len(platformRows) >= scanSize {
				truncated = true
			}
			rows = append(rows, platformRows...)
		}
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].LastSeenAt != rows[j].LastSeenAt {
			return rows[i].LastSeenAt > rows[j].LastSeenAt
		}
		return rows[i].ID < rows[j].ID
	})
	warnings := make([]string, 0)
	if truncated {
		if input.Platform == "" && query == "" {
			warnings = append(warnings, fmt.Sprintf(
				"Only the most recent %d posts per platform were read; older posts are not counted.", scanSize))
		} else {
			warnings = append(warnings, fmt.Sprintf(
				"Only the most recent %d matching posts were read; older posts are not counted.", scanSize))
		}
	}
	total := len(rows)
	items := make([]SocialPostSummary, 0)
	if offset < total {
		end := offset + limit
		if end > total {
			end = total
		}
		for _, row := range rows[offset:end] {
			items = append(items, socialPostSummary(row))
		}
	}
	return SocialListPostsOutput{Items: items, Total: total, Warnings: warnings}, nil
}

// ListComments returns comments for one post, newest published first.
func (s *SocialService) ListComments(input SocialListCommentsInput) (SocialListCommentsOutput, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialListCommentsOutput{}, err
	}
	if strings.TrimSpace(input.PostID) == "" {
		return SocialListCommentsOutput{}, invalidInput("postId is required")
	}
	if input.Limit < 0 {
		return SocialListCommentsOutput{}, invalidInput("limit must be positive")
	}
	limit := socialBoundedLimit(input.Limit, socialCommentsPageSizeDefault, socialCommentsPageSizeMax)
	rows, err := repo.ListCommentsByPost(context.Background(), input.PostID, limit+1)
	if err != nil {
		return SocialListCommentsOutput{}, internalError(err)
	}
	truncated := len(rows) > limit
	if len(rows) > limit {
		rows = rows[:limit]
	}
	comments := make([]SocialCommentSummary, 0, len(rows))
	for _, row := range rows {
		comments = append(comments, socialCommentSummary(row))
	}
	return SocialListCommentsOutput{Comments: comments, Truncated: truncated}, nil
}

// ListCaptures returns capture run summaries filtered by lifecycle status.
func (s *SocialService) ListCaptures(input SocialListCapturesInput) (SocialListCapturesOutput, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialListCapturesOutput{}, err
	}
	if input.Status != "" && !socialRunStatuses[input.Status] {
		return SocialListCapturesOutput{}, invalidInput("status is not a valid capture run status")
	}
	if input.Limit < 0 {
		return SocialListCapturesOutput{}, invalidInput("limit must be positive")
	}
	limit := socialBoundedLimit(input.Limit, socialCapturesPageSizeDefault, socialCapturesPageSizeMax)
	rows, err := repo.ListRuns(context.Background(), input.Status, limit+1)
	if err != nil {
		return SocialListCapturesOutput{}, internalError(err)
	}
	truncated := len(rows) > limit
	runs := make([]SocialCaptureRunSummary, 0, len(rows))
	for _, row := range rows {
		if summary, ok := socialSummaryFromRun(row); ok {
			runs = append(runs, summary)
		}
	}
	if len(runs) > limit {
		runs = runs[:limit]
	}
	return SocialListCapturesOutput{Runs: runs, Truncated: truncated}, nil
}

// GetCapture returns one capture run with bounded posts and comments.
func (s *SocialService) GetCapture(input SocialGetCaptureInput) (SocialGetCaptureOutput, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialGetCaptureOutput{}, err
	}
	if strings.TrimSpace(input.RunID) == "" {
		return SocialGetCaptureOutput{}, invalidInput("runId is required")
	}
	if input.PostLimit < 0 || input.CommentLimit < 0 {
		return SocialGetCaptureOutput{}, invalidInput("postLimit and commentLimit must be positive")
	}
	ctx := context.Background()
	run, err := repo.GetRun(ctx, input.RunID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return SocialGetCaptureOutput{}, socialRunNotFound(input.RunID)
		}
		return SocialGetCaptureOutput{}, internalError(err)
	}
	summary, ok := socialSummaryFromRun(*run)
	if !ok {
		return SocialGetCaptureOutput{}, socialRunNotFound(input.RunID)
	}
	postLimit := socialBoundedLimit(input.PostLimit, socialCapturePostsDefault, socialCapturePostsMax)
	commentLimit := socialBoundedLimit(input.CommentLimit, socialCaptureCommentsDefault, socialCaptureCommentsMax)

	postIDs := socialParseJSONList(run.PostIDsJSON)
	posts := make([]SocialPostSummary, 0)
	truncated := false
	if len(postIDs) > 0 {
		truncated = len(postIDs) > postLimit
		start := len(postIDs) - postLimit
		if start < 0 {
			start = 0
		}
		selected := postIDs[start:]
		rows, err := repo.FindPostsByIDs(ctx, selected)
		if err != nil {
			return SocialGetCaptureOutput{}, internalError(err)
		}
		byID := make(map[string]repositories.SocialPostRecord, len(rows))
		for _, row := range rows {
			byID[row.ID] = row
		}
		for _, id := range selected {
			row, exists := byID[id]
			if !exists || row.DeletedAt != nil {
				continue
			}
			posts = append(posts, socialPostSummary(row))
		}
	} else {
		rows, err := repo.ListPostsByRun(ctx, run.ID, postLimit+1)
		if err != nil {
			return SocialGetCaptureOutput{}, internalError(err)
		}
		if len(rows) > postLimit {
			truncated = true
			rows = rows[:postLimit]
		}
		for _, row := range rows {
			posts = append(posts, socialPostSummary(row))
		}
	}

	commentRows, err := repo.ListCommentsByRun(ctx, run.ID, commentLimit+1)
	if err != nil {
		return SocialGetCaptureOutput{}, internalError(err)
	}
	commentsTruncated := len(commentRows) > commentLimit
	if len(commentRows) > commentLimit {
		commentRows = commentRows[:commentLimit]
	}
	comments := make([]SocialCommentSummary, 0, len(commentRows))
	for _, row := range commentRows {
		comments = append(comments, socialCommentSummary(row))
	}
	return SocialGetCaptureOutput{
		Run:       summary,
		Posts:     posts,
		Comments:  comments,
		Truncated: truncated || commentsTruncated,
	}, nil
}

// StartCapture validates and persists a capture task run, then asks the
// configured transport to enqueue it. Without a connected transport it returns
// BROWSER_DISCONNECTED before writing any row.
func (s *SocialService) StartCapture(input SocialStartCaptureInput) (SocialCaptureRunSummary, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialCaptureRunSummary{}, err
	}
	if err := socialValidatePlatform(input.Platform, true); err != nil {
		return SocialCaptureRunSummary{}, err
	}
	if !socialDepths[input.Depth] {
		return SocialCaptureRunSummary{}, invalidInput("depth must be one of posts, posts_metrics, posts_metrics_comments")
	}
	if err := socialValidateSubject(input.Subject); err != nil {
		return SocialCaptureRunSummary{}, err
	}
	query := strings.TrimSpace(input.Query)
	if query != "" && len(query) > 200 {
		return SocialCaptureRunSummary{}, invalidInput("query must be at most 200 characters")
	}
	target := SocialCaptureTarget{Kind: input.Target.Kind}
	switch input.Target.Kind {
	case "search":
		target.Query = strings.TrimSpace(input.Target.Query)
		if target.Query == "" || len(target.Query) > 200 {
			return SocialCaptureRunSummary{}, invalidInput("target.query must be 1-200 characters")
		}
		if query == "" {
			query = target.Query
		}
	case "url":
		target.URL = strings.TrimSpace(input.Target.URL)
		if err := socialValidateURL(target.URL); err != nil {
			return SocialCaptureRunSummary{}, err
		}
	default:
		return SocialCaptureRunSummary{}, invalidInput("target.kind must be search or url")
	}
	if err := socialValidateWindow(input.Window); err != nil {
		return SocialCaptureRunSummary{}, err
	}
	if err := socialValidateCap("maxItems", input.MaxItems, 100); err != nil {
		return SocialCaptureRunSummary{}, err
	}
	if err := socialValidateCap("maxPages", input.MaxPages, 5); err != nil {
		return SocialCaptureRunSummary{}, err
	}
	if err := socialValidateCap("maxDetailPosts", input.MaxDetailPosts, 30); err != nil {
		return SocialCaptureRunSummary{}, err
	}
	if err := socialValidateCap("maxCommentsPerPost", input.MaxCommentsPerPost, 100); err != nil {
		return SocialCaptureRunSummary{}, err
	}
	if err := socialValidateCap("maxComments", input.MaxComments, 500); err != nil {
		return SocialCaptureRunSummary{}, err
	}
	resolveCap := func(value, fallback int) int {
		if value == 0 {
			return fallback
		}
		return value
	}
	task := SocialCaptureTask{
		TaskID:             s.createID(),
		Platform:           input.Platform,
		Target:             target,
		Depth:              input.Depth,
		MaxItems:           resolveCap(input.MaxItems, 100),
		MaxPages:           resolveCap(input.MaxPages, 5),
		MaxDetailPosts:     resolveCap(input.MaxDetailPosts, 10),
		MaxCommentsPerPost: resolveCap(input.MaxCommentsPerPost, 100),
		MaxComments:        resolveCap(input.MaxComments, 500),
		Subject:            input.Subject,
		Window:             input.Window,
	}
	if s.transport == nil || !s.transport.IsConnected() {
		return SocialCaptureRunSummary{}, apperr.New("BROWSER_DISCONNECTED", "The extension is not connected")
	}
	ctx := context.Background()
	now := socialNowISO(s.now())
	targetJSON, err := json.Marshal(map[string]any{
		"target":             task.Target,
		"depth":              task.Depth,
		"query":              query,
		"maxItems":           task.MaxItems,
		"maxPages":           task.MaxPages,
		"maxDetailPosts":     task.MaxDetailPosts,
		"maxCommentsPerPost": task.MaxCommentsPerPost,
		"maxComments":        task.MaxComments,
	})
	if err != nil {
		return SocialCaptureRunSummary{}, internalError(err)
	}
	subjectJSON, err := json.Marshal(input.Subject)
	if err != nil {
		return SocialCaptureRunSummary{}, internalError(err)
	}
	platformsJSON, err := json.Marshal([]string{input.Platform})
	if err != nil {
		return SocialCaptureRunSummary{}, internalError(err)
	}
	mode := "task"
	targetText := string(targetJSON)
	subjectText := string(subjectJSON)
	run := repositories.SocialIngestRunRecord{
		ID:            task.TaskID,
		Kind:          socialCaptureKind,
		AccessMethod:  socialCaptureAccessMethod,
		Provider:      socialCaptureProvider,
		Mode:          &mode,
		TargetJSON:    &targetText,
		SubjectJSON:   &subjectText,
		PostIDsJSON:   "[]",
		BatchIDsJSON:  "[]",
		PlatformsJSON: string(platformsJSON),
		Status:        socialCaptureStatusPending,
		CostJSON:      "{}",
		WarningsJSON:  "[]",
		ErrorsJSON:    "[]",
		StartedAt:     &now,
		CreatedAt:     now,
	}
	if query != "" {
		run.Query = &query
	}
	if input.Window != nil {
		from := input.Window.From
		to := input.Window.To
		run.WindowFrom = &from
		run.WindowTo = &to
		run.WindowDeclared = true
	}
	if err := repo.CreateRun(ctx, run); err != nil {
		return SocialCaptureRunSummary{}, internalError(err)
	}
	if err := s.transport.StartTask(ctx, task); err != nil {
		errJSON, _ := json.Marshal([]socialRunErrorJSON{{
			Code:    "CAPTURE_START_FAILED",
			Message: socialTruncate(err.Error(), socialErrorMessageMax),
		}})
		if failErr := repo.FailRun(ctx, task.TaskID, socialNowISO(s.now()), string(errJSON), 1); failErr != nil {
			return SocialCaptureRunSummary{}, internalError(failErr)
		}
		var appErr *apperr.Error
		if errors.As(err, &appErr) {
			return SocialCaptureRunSummary{}, appErr
		}
		return SocialCaptureRunSummary{}, internalError(err)
	}
	stored, err := repo.GetRun(ctx, task.TaskID)
	if err != nil {
		return SocialCaptureRunSummary{}, internalError(err)
	}
	summary, ok := socialSummaryFromRun(*stored)
	if !ok {
		return SocialCaptureRunSummary{}, internalError(fmt.Errorf("social capture run could not be rendered after starting: %s", task.TaskID))
	}
	return summary, nil
}

// StartSession asks the extension to arm a user-assisted session. No run row
// is created here; the run appears only after the extension's first batch.
func (s *SocialService) StartSession(input SocialStartSessionInput) (SocialStartSessionResult, error) {
	if _, err := s.socialRepo(); err != nil {
		return SocialStartSessionResult{}, err
	}
	if err := socialValidatePlatform(input.Platform, true); err != nil {
		return SocialStartSessionResult{}, err
	}
	query := strings.TrimSpace(input.Query)
	if query == "" || len(query) > 200 {
		return SocialStartSessionResult{}, invalidInput("query must be 1-200 characters")
	}
	if err := socialValidateSubject(input.Subject); err != nil {
		return SocialStartSessionResult{}, err
	}
	if input.Caps != nil {
		if err := socialValidateCap("caps.maxItems", input.Caps.MaxItems, 100); err != nil {
			return SocialStartSessionResult{}, err
		}
		if err := socialValidateCap("caps.maxPages", input.Caps.MaxPages, 20); err != nil {
			return SocialStartSessionResult{}, err
		}
		if err := socialValidateCap("caps.maxCommentsPerPost", input.Caps.MaxCommentsPerPost, 100); err != nil {
			return SocialStartSessionResult{}, err
		}
		if err := socialValidateCap("caps.maxComments", input.Caps.MaxComments, 500); err != nil {
			return SocialStartSessionResult{}, err
		}
	}
	if s.transport == nil || !s.transport.IsConnected() {
		return SocialStartSessionResult{}, apperr.New("BROWSER_DISCONNECTED", "The extension is not connected")
	}
	normalized := input
	normalized.Query = query
	requestID, err := s.transport.RequestSession(context.Background(), normalized)
	if err != nil {
		var appErr *apperr.Error
		if errors.As(err, &appErr) {
			return SocialStartSessionResult{}, appErr
		}
		return SocialStartSessionResult{}, internalError(err)
	}
	if strings.TrimSpace(requestID) == "" {
		return SocialStartSessionResult{}, internalError(fmt.Errorf("social capture transport did not report a session request id"))
	}
	return SocialStartSessionResult{RequestID: requestID}, nil
}

// CancelCapture marks a non-terminal run cancelled and asks the transport to
// stop the matching task. Already-terminal runs are returned unchanged.
func (s *SocialService) CancelCapture(input SocialCancelCaptureInput) (SocialCaptureRunSummary, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialCaptureRunSummary{}, err
	}
	if strings.TrimSpace(input.RunID) == "" {
		return SocialCaptureRunSummary{}, invalidInput("runId is required")
	}
	ctx := context.Background()
	run, err := repo.GetRun(ctx, input.RunID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return SocialCaptureRunSummary{}, socialRunNotFound(input.RunID)
		}
		return SocialCaptureRunSummary{}, internalError(err)
	}
	summary, ok := socialSummaryFromRun(*run)
	if !ok {
		return SocialCaptureRunSummary{}, socialRunNotFound(input.RunID)
	}
	terminal := map[string]bool{"completed": true, "partial": true, "failed": true, "cancelled": true}
	if terminal[run.Status] {
		return summary, nil
	}
	if s.transport != nil && run.Mode != nil && *run.Mode == "task" {
		_ = s.transport.CancelTask(ctx, input.RunID)
	}
	if err := repo.UpdateRunStatus(ctx, input.RunID, socialCaptureStatusCancelled, socialNowISO(s.now())); err != nil {
		return SocialCaptureRunSummary{}, internalError(err)
	}
	updated, err := repo.GetRun(ctx, input.RunID)
	if err != nil {
		return SocialCaptureRunSummary{}, internalError(err)
	}
	updatedSummary, ok := socialSummaryFromRun(*updated)
	if !ok {
		return SocialCaptureRunSummary{}, socialRunNotFound(input.RunID)
	}
	return updatedSummary, nil
}

// DeleteCaptures permanently deletes capture run records after cancelling any
// active run. Captured posts, comments and metrics are preserved.
func (s *SocialService) DeleteCaptures(input SocialDeleteCapturesInput) (SocialDeleteCapturesOutput, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialDeleteCapturesOutput{}, err
	}
	if len(input.IDs) == 0 {
		return SocialDeleteCapturesOutput{}, invalidInput("at least one capture run id is required")
	}
	if len(input.IDs) > 500 {
		return SocialDeleteCapturesOutput{}, invalidInput("at most 500 capture runs can be deleted at once")
	}
	ids := make([]string, 0, len(input.IDs))
	seen := make(map[string]struct{}, len(input.IDs))
	for _, raw := range input.IDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			return SocialDeleteCapturesOutput{}, invalidInput("capture run ids must not be empty")
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	ctx := context.Background()
	terminal := map[string]bool{"completed": true, "partial": true, "failed": true, "cancelled": true}
	existing := make([]string, 0, len(ids))
	for _, id := range ids {
		run, err := repo.GetRun(ctx, id)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			return SocialDeleteCapturesOutput{}, internalError(err)
		}
		if !terminal[run.Status] {
			if s.transport != nil && run.Mode != nil && *run.Mode == "task" {
				_ = s.transport.CancelTask(ctx, id)
			}
			if err := repo.UpdateRunStatus(ctx, id, socialCaptureStatusCancelled, socialNowISO(s.now())); err != nil {
				return SocialDeleteCapturesOutput{}, internalError(err)
			}
		}
		existing = append(existing, id)
	}
	if len(existing) == 0 {
		return SocialDeleteCapturesOutput{}, nil
	}
	deleted, err := repo.DeleteRuns(ctx, existing)
	if err != nil {
		return SocialDeleteCapturesOutput{}, internalError(err)
	}
	return SocialDeleteCapturesOutput{Deleted: deleted}, nil
}

// ListSignals lists persisted social signals with optional filters.
func (s *SocialService) ListSignals(input SocialListSignalsInput) (SocialListSignalsOutput, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialListSignalsOutput{}, err
	}
	if input.Platform != "" && input.Platform != "*" {
		if err := socialValidatePlatform(input.Platform, false); err != nil {
			return SocialListSignalsOutput{}, err
		}
	}
	if input.Offset < 0 || input.Limit < 0 {
		return SocialListSignalsOutput{}, invalidInput("limit and offset must not be negative")
	}
	if input.SubjectType != "" && !socialSubjectTypes[input.SubjectType] {
		return SocialListSignalsOutput{}, invalidInput("subjectType is not a valid social subject type")
	}
	filter := repositories.SocialSignalFilter{
		SubjectType: input.SubjectType,
		SubjectID:   input.SubjectID,
		PlatformID:  input.Platform,
		SignalType:  input.SignalType,
		Limit:       input.Limit,
		Offset:      input.Offset,
	}
	rows, err := repo.ListSignals(context.Background(), filter)
	if err != nil {
		return SocialListSignalsOutput{}, internalError(err)
	}
	total, err := repo.CountSignals(context.Background(), filter)
	if err != nil {
		return SocialListSignalsOutput{}, internalError(err)
	}
	items := make([]SocialSignal, 0, len(rows))
	for _, row := range rows {
		evidenceIDs := socialParseJSONList(row.EvidenceIDsJSON)
		items = append(items, SocialSignal{
			ID:          row.ID,
			SubjectType: row.SubjectType,
			SubjectID:   row.SubjectID,
			PlatformID:  row.PlatformID,
			SignalType:  row.SignalType,
			Score:       row.Score,
			Confidence:  row.Confidence,
			SampleSize:  row.SampleSize,
			Window:      SocialSignalWindow{From: row.WindowFrom, To: row.WindowTo},
			EvidenceIDs: evidenceIDs,
			Methodology: row.Methodology,
			Version:     row.Version,
			ComputedAt:  row.ComputedAt,
		})
	}
	return SocialListSignalsOutput{Items: items, Total: total}, nil
}

// ListTrends lists persisted social trend points with optional filters.
func (s *SocialService) ListTrends(input SocialListTrendsInput) (SocialListTrendsOutput, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialListTrendsOutput{}, err
	}
	if err := socialValidatePlatform(input.Platform, false); err != nil {
		return SocialListTrendsOutput{}, err
	}
	if input.Kind != "" {
		switch input.Kind {
		case "hashtag", "keyword", "topic", "sound":
		default:
			return SocialListTrendsOutput{}, invalidInput("kind must be hashtag, keyword, topic or sound")
		}
	}
	if input.Granularity != "" {
		switch input.Granularity {
		case "day", "week", "month":
		default:
			return SocialListTrendsOutput{}, invalidInput("granularity must be day, week or month")
		}
	}
	if input.Offset < 0 || input.Limit < 0 {
		return SocialListTrendsOutput{}, invalidInput("limit and offset must not be negative")
	}
	filter := repositories.SocialTrendFilter{
		PlatformID:  input.Platform,
		Provider:    input.Provider,
		Term:        input.Term,
		Query:       input.Query,
		TermKind:    input.Kind,
		Region:      input.Region,
		Granularity: input.Granularity,
		From:        input.From,
		To:          input.To,
		Limit:       input.Limit,
		Offset:      input.Offset,
	}
	ctx := context.Background()
	rows, err := repo.ListTrendPoints(ctx, filter)
	if err != nil {
		return SocialListTrendsOutput{}, internalError(err)
	}
	total, err := repo.CountTrendPoints(ctx, filter)
	if err != nil {
		return SocialListTrendsOutput{}, internalError(err)
	}
	items := make([]SocialTrendPoint, 0, len(rows))
	runCache := map[string]*repositories.SocialIngestRunRecord{}
	for _, row := range rows {
		point := SocialTrendPoint{
			PlatformID: row.PlatformID,
			Term:       row.Term,
			Kind:       row.TermKind,
			ObservedAt: row.ObservedAt,
			Rank:       row.Rank,
			Value:      row.Value,
			ChangePct:  row.ChangePct,
		}
		if strings.TrimSpace(row.Provider) != "" {
			provider := row.Provider
			point.Provider = &provider
		}
		if strings.TrimSpace(row.Region) != "" {
			region := row.Region
			point.Region = &region
		}
		if strings.TrimSpace(row.Granularity) != "" {
			granularity := row.Granularity
			point.Granularity = &granularity
		}
		if row.SourceRunID != nil && strings.TrimSpace(*row.SourceRunID) != "" {
			runID := *row.SourceRunID
			run, cached := runCache[runID]
			if !cached {
				loaded, loadErr := repo.GetRun(ctx, runID)
				if loadErr == nil {
					run = loaded
				}
				runCache[runID] = run
			}
			if run != nil && run.AccessMethod != "" {
				provenance := &SocialTrendProvenance{
					AccessMethod: run.AccessMethod,
					CollectedAt:  row.CreatedAt,
				}
				if strings.TrimSpace(run.Provider) != "" {
					provider := run.Provider
					provenance.ProviderID = &provider
				}
				point.Provenance = provenance
			}
		}
		items = append(items, point)
	}
	return SocialListTrendsOutput{Items: items, Total: total}, nil
}

// ListAuthors lists persisted social authors with optional filters.
func (s *SocialService) ListAuthors(input SocialListAuthorsInput) (SocialListAuthorsOutput, error) {
	repo, err := s.socialRepo()
	if err != nil {
		return SocialListAuthorsOutput{}, err
	}
	if err := socialValidatePlatform(input.Platform, false); err != nil {
		return SocialListAuthorsOutput{}, err
	}
	if input.Offset < 0 || input.Limit < 0 {
		return SocialListAuthorsOutput{}, invalidInput("limit and offset must not be negative")
	}
	filter := repositories.SocialAuthorFilter{
		PlatformID: input.Platform,
		Query:      input.Query,
		Limit:      input.Limit,
		Offset:     input.Offset,
	}
	ctx := context.Background()
	rows, err := repo.ListAuthors(ctx, filter)
	if err != nil {
		return SocialListAuthorsOutput{}, internalError(err)
	}
	total, err := repo.CountAuthors(ctx, filter)
	if err != nil {
		return SocialListAuthorsOutput{}, internalError(err)
	}
	items := make([]SocialAuthor, 0, len(rows))
	for _, row := range rows {
		items = append(items, SocialAuthor{
			PlatformID:     row.PlatformID,
			ExternalID:     row.ExternalID,
			Handle:         row.Handle,
			DisplayName:    row.DisplayName,
			AvatarURL:      row.AvatarURL,
			Bio:            row.Bio,
			ProfileURL:     row.ProfileURL,
			FollowerCount:  row.FollowerCount,
			FollowingCount: row.FollowingCount,
			PostCount:      row.PostCount,
			IsVerified:     row.IsVerified,
			JoinedAt:       row.JoinedAt,
		})
	}
	return SocialListAuthorsOutput{Items: items, Total: total}, nil
}
