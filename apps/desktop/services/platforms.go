package services

import (
	"context"
	"database/sql"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

// Platform mirrors PlatformSchema.
type Platform struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	Enabled     bool   `json:"enabled"`
}

// PlatformIDInput carries a single platform id.
type PlatformIDInput struct {
	ID string `json:"id"`
}

// PlatformUpdateInput mirrors PlatformUpdateInputSchema.
type PlatformUpdateInput struct {
	ID          string `json:"id"`
	DisplayName string `json:"displayName"`
}

// PlatformSetEnabledInput mirrors PlatformsSetEnabledInputSchema.
type PlatformSetEnabledInput struct {
	ID      string `json:"id"`
	Enabled bool   `json:"enabled"`
}

// PlatformsService exposes platform settings bindings to the frontend.
type PlatformsService struct {
	db        *sql.DB
	platforms *repositories.Platforms
}

// NewPlatformsService creates a PlatformsService backed by db.
func NewPlatformsService(db *sql.DB) *PlatformsService {
	return &PlatformsService{db: db, platforms: repositories.NewPlatforms(db)}
}

func toPlatform(p repositories.Platform) Platform {
	return Platform{
		ID:          p.ID,
		Name:        p.Name,
		DisplayName: p.DisplayName,
		Enabled:     p.Enabled,
	}
}

// ListPlatforms returns all platforms ordered by name then id.
func (s *PlatformsService) ListPlatforms() ([]Platform, error) {
	records, err := s.platforms.List(context.Background())
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]Platform, 0, len(records))
	for _, p := range records {
		out = append(out, toPlatform(p))
	}
	return out, nil
}

// List is an alias for ListPlatforms.
func (s *PlatformsService) List() ([]Platform, error) { return s.ListPlatforms() }

// GetPlatform returns one platform by id.
func (s *PlatformsService) GetPlatform(input PlatformIDInput) (Platform, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return Platform{}, invalidInput("platform id is required")
	}
	p, err := s.platforms.Get(context.Background(), id)
	if err != nil {
		return Platform{}, wrapRepoError(err, "platform not found", map[string]any{"id": id})
	}
	return toPlatform(*p), nil
}

// Get is an alias for GetPlatform.
func (s *PlatformsService) Get(input PlatformIDInput) (Platform, error) { return s.GetPlatform(input) }

// UpdatePlatform renames a platform in place.
func (s *PlatformsService) UpdatePlatform(input PlatformUpdateInput) (Platform, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return Platform{}, invalidInput("platform id is required")
	}
	displayName := strings.TrimSpace(input.DisplayName)
	if displayName == "" {
		return Platform{}, invalidInput("displayName must not be empty")
	}
	p, err := s.platforms.UpdateDisplayName(context.Background(), id, displayName)
	if err != nil {
		return Platform{}, wrapRepoError(err, "platform not found", map[string]any{"id": id})
	}
	return toPlatform(*p), nil
}

// Update is an alias for UpdatePlatform.
func (s *PlatformsService) Update(input PlatformUpdateInput) (Platform, error) {
	return s.UpdatePlatform(input)
}

// SetPlatformEnabled flips a platform's enabled flag and returns the updated row.
func (s *PlatformsService) SetPlatformEnabled(input PlatformSetEnabledInput) (Platform, error) {
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return Platform{}, invalidInput("platform id is required")
	}
	ctx := context.Background()
	changed, err := s.platforms.SetEnabled(ctx, id, input.Enabled)
	if err != nil {
		return Platform{}, internalError(err)
	}
	if !changed {
		return Platform{}, wrapRepoError(sql.ErrNoRows, "platform not found", map[string]any{"id": id})
	}
	p, err := s.platforms.Get(ctx, id)
	if err != nil {
		return Platform{}, wrapRepoError(err, "platform not found", map[string]any{"id": id})
	}
	return toPlatform(*p), nil
}

// SetEnabled is an alias for SetPlatformEnabled.
func (s *PlatformsService) SetEnabled(input PlatformSetEnabledInput) (Platform, error) {
	return s.SetPlatformEnabled(input)
}
