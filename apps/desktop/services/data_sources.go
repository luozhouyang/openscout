package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

// DataSource mirrors DataSourceSchema.
type DataSource struct {
	ID         string         `json:"id"`
	Name       string         `json:"name"`
	SourceType string         `json:"sourceType"`
	Enabled    bool           `json:"enabled"`
	Config     map[string]any `json:"config"`
}

// DataSourceSaveInput mirrors DataSourceUpsertSchema.
type DataSourceSaveInput struct {
	ID         string         `json:"id,omitempty"`
	Name       string         `json:"name"`
	SourceType string         `json:"sourceType"`
	Enabled    bool           `json:"enabled"`
	Config     map[string]any `json:"config"`

	enabledSet bool
	configSet  bool
	decoded    bool
}

// UnmarshalJSON records which optional fields were present.
func (in *DataSourceSaveInput) UnmarshalJSON(data []byte) error {
	type alias DataSourceSaveInput
	var decoded alias
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	*in = DataSourceSaveInput(decoded)
	in.decoded = true
	_, in.enabledSet = fields["enabled"]
	_, in.configSet = fields["config"]
	return nil
}

// DataSourceIDInput carries a single data source id.
type DataSourceIDInput struct {
	ID string `json:"id"`
}

// DeleteDataSourceOutput mirrors DataSourcesDeleteOutputSchema.
type DeleteDataSourceOutput struct {
	Deleted bool `json:"deleted"`
}

// DataSourcesService exposes data source connector settings bindings.
type DataSourcesService struct {
	db          *sql.DB
	dataSources *repositories.DataSources
}

// NewDataSourcesService creates a DataSourcesService backed by db.
func NewDataSourcesService(db *sql.DB) *DataSourcesService {
	var repo *repositories.DataSources
	if db != nil {
		repo = repositories.NewDataSources(db)
	}
	return &DataSourcesService{db: db, dataSources: repo}
}

func newDataSourceID() string {
	return researchNewID("data-source")
}

func (s *DataSourcesService) requireRepo() error {
	if s == nil || s.dataSources == nil || s.db == nil {
		return apperr.New(apperr.CodeInternal, "data sources service is not configured")
	}
	return nil
}

func decodeDataSourceConfig(raw string) map[string]any {
	config := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	if err := json.Unmarshal([]byte(raw), &config); err != nil || config == nil {
		return map[string]any{}
	}
	return config
}

func (s *DataSourcesService) toDataSource(rec *repositories.DataSourceRecord) DataSource {
	return DataSource{
		ID:         rec.ID,
		Name:       rec.Name,
		SourceType: rec.SourceType,
		Enabled:    rec.Enabled,
		Config:     decodeDataSourceConfig(rec.ConfigJSON),
	}
}

func encodeDataSourceConfig(config map[string]any) (string, error) {
	if config == nil {
		return "{}", nil
	}
	raw, err := json.Marshal(config)
	if err != nil {
		return "", err
	}
	if len(raw) == 0 || raw[0] != '{' {
		return "", fmt.Errorf("config must be a JSON object")
	}
	return string(raw), nil
}

// ListDataSources returns all data sources ordered by name then id.
func (s *DataSourcesService) ListDataSources() ([]DataSource, error) {
	if err := s.requireRepo(); err != nil {
		return nil, err
	}
	records, err := s.dataSources.List(context.Background())
	if err != nil {
		return nil, internalError(err)
	}
	out := make([]DataSource, 0, len(records))
	for i := range records {
		out = append(out, s.toDataSource(&records[i]))
	}
	return out, nil
}

// List is an alias for ListDataSources.
func (s *DataSourcesService) List() ([]DataSource, error) { return s.ListDataSources() }

// GetDataSource loads one data source by id.
func (s *DataSourcesService) GetDataSource(input DataSourceIDInput) (DataSource, error) {
	if err := s.requireRepo(); err != nil {
		return DataSource{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return DataSource{}, invalidInput("data source id is required")
	}
	rec, err := s.dataSources.Get(context.Background(), id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return DataSource{}, apperr.New(apperr.CodeNotFound, "data source not found",
				apperr.WithContext(map[string]any{"id": id}))
		}
		return DataSource{}, internalError(err)
	}
	return s.toDataSource(rec), nil
}

// SaveDataSource creates or updates a data source connector configuration.
func (s *DataSourcesService) SaveDataSource(input DataSourceSaveInput) (DataSource, error) {
	if err := s.requireRepo(); err != nil {
		return DataSource{}, err
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return DataSource{}, invalidInput("Data source name is required")
	}
	sourceType := strings.TrimSpace(input.SourceType)
	if sourceType == "" {
		return DataSource{}, invalidInput("Data source type is required")
	}
	enabledProvided := input.enabledSet
	configProvided := input.configSet
	if !input.decoded {
		if input.Enabled {
			enabledProvided = true
		}
		if input.Config != nil {
			configProvided = true
		}
	}
	ctx := context.Background()
	id := strings.TrimSpace(input.ID)
	var existing *repositories.DataSourceRecord
	if id != "" {
		rec, err := s.dataSources.Get(ctx, id)
		if err == nil {
			existing = rec
		} else if !errors.Is(err, sql.ErrNoRows) {
			return DataSource{}, internalError(err)
		}
	}
	record := repositories.DataSourceRecord{
		ID:         id,
		Name:       name,
		SourceType: sourceType,
		Enabled:    true,
		ConfigJSON: "{}",
		CreatedAt:  nowISO(),
	}
	if existing != nil {
		record = *existing
		record.Name = name
		record.SourceType = sourceType
	} else if id == "" {
		record.ID = newDataSourceID()
	}
	if enabledProvided {
		record.Enabled = input.Enabled
	}
	if configProvided {
		encoded, err := encodeDataSourceConfig(input.Config)
		if err != nil {
			return DataSource{}, invalidInput(err.Error())
		}
		record.ConfigJSON = encoded
	}
	saved, err := s.dataSources.Upsert(ctx, record)
	if err != nil {
		return DataSource{}, internalError(err)
	}
	return s.toDataSource(saved), nil
}

// Save is an alias for SaveDataSource.
func (s *DataSourcesService) Save(input DataSourceSaveInput) (DataSource, error) {
	return s.SaveDataSource(input)
}

// DeleteDataSource removes a data source; missing ids report deleted=false.
func (s *DataSourcesService) DeleteDataSource(input DataSourceIDInput) (DeleteDataSourceOutput, error) {
	if err := s.requireRepo(); err != nil {
		return DeleteDataSourceOutput{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return DeleteDataSourceOutput{}, invalidInput("data source id is required")
	}
	deleted, err := s.dataSources.Delete(context.Background(), id)
	if err != nil {
		return DeleteDataSourceOutput{}, internalError(err)
	}
	return DeleteDataSourceOutput{Deleted: deleted}, nil
}

// Delete is an alias for DeleteDataSource.
func (s *DataSourcesService) Delete(input DataSourceIDInput) (DeleteDataSourceOutput, error) {
	return s.DeleteDataSource(input)
}
