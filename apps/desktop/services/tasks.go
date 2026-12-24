package services

import (
	"database/sql"

	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

// TaskServiceOptions configures TaskService. It aliases ResearchServiceOptions
// so the compatibility adapter shares the same dependencies.
type TaskServiceOptions = ResearchServiceOptions

// TaskService is the unified task-facing application service. During the
// Phase 7 transition it delegates to ResearchService while preserving the
// ResearchTask/ResearchTaskDetail DTO shape used by existing bindings.
type TaskService struct {
	research *ResearchService
}

// NewTaskService creates a TaskService backed by db and an optional engine.
func NewTaskService(db *sql.DB, engines ...*taskengine.Engine) *TaskService {
	return &TaskService{research: NewResearchService(db, engines...)}
}

// NewTaskServiceWithOptions creates a TaskService with injected dependencies.
func NewTaskServiceWithOptions(opts TaskServiceOptions) *TaskService {
	return &TaskService{research: NewResearchServiceWithOptions(opts)}
}

func (s *TaskService) service() *ResearchService {
	if s == nil || s.research == nil {
		return &ResearchService{}
	}
	return s.research
}

// Create creates a collection task.
func (s *TaskService) Create(input ResearchTaskInput) (ResearchTask, error) {
	return s.service().Create(input)
}

// CreateTask creates a collection task.
func (s *TaskService) CreateTask(input ResearchTaskInput) (ResearchTask, error) {
	return s.service().CreateTask(input)
}

// List lists tasks.
func (s *TaskService) List(inputs ...ResearchListInput) ([]ResearchTask, error) {
	return s.service().List(inputs...)
}

// ListTasks lists tasks.
func (s *TaskService) ListTasks(inputs ...ResearchListInput) ([]ResearchTask, error) {
	return s.service().ListTasks(inputs...)
}

// Get returns a task detail.
func (s *TaskService) Get(input ResearchIDInput) (ResearchTaskDetail, error) {
	return s.service().Get(input)
}

// GetTask returns a task detail.
func (s *TaskService) GetTask(input ResearchIDInput) (ResearchTaskDetail, error) {
	return s.service().GetTask(input)
}

// Start starts a task.
func (s *TaskService) Start(input ResearchIDInput) (ResearchTask, error) {
	return s.service().Start(input)
}

// StartTask starts a task.
func (s *TaskService) StartTask(input ResearchIDInput) (ResearchTask, error) {
	return s.service().StartTask(input)
}

// Pause pauses a task and dispatches a pause command when possible.
func (s *TaskService) Pause(input ResearchIDInput) (ResearchTask, error) {
	return s.service().Pause(input)
}

// Resume resumes a task and dispatches a resume command when possible.
func (s *TaskService) Resume(input ResearchIDInput) (ResearchTask, error) {
	return s.service().Resume(input)
}

// Cancel cancels a task and dispatches cancel commands when possible.
func (s *TaskService) Cancel(input ResearchIDInput) (ResearchTask, error) {
	return s.service().Cancel(input)
}

// Retry retries a failed/blocked/scheduled/waiting/partial task.
func (s *TaskService) Retry(input ResearchRetryInput) (ResearchTask, error) {
	return s.service().Retry(input)
}

// RerunStep resets one failed or completed step.
func (s *TaskService) RerunStep(input ResearchRerunStepInput) (ResearchTaskStep, error) {
	return s.service().RerunStep(input)
}

// Update renames a task.
func (s *TaskService) Update(input ResearchUpdateInput) (ResearchTask, error) {
	return s.service().Update(input)
}

// UpdateTaskName renames a task.
func (s *TaskService) UpdateTaskName(input ResearchUpdateInput) (ResearchTask, error) {
	return s.service().UpdateTaskName(input)
}

// Delete deletes one task and its execution records.
func (s *TaskService) Delete(input ResearchIDInput) (ResearchDeleteOutput, error) {
	return s.service().Delete(input)
}

// DeleteTasks deletes tasks and their execution records.
func (s *TaskService) DeleteTasks(input ResearchDeleteTasksInput) (ResearchDeleteTasksOutput, error) {
	return s.service().DeleteTasks(input)
}

// CollectReviews starts a reviews collection task for a listing owned by a product.
func (s *TaskService) CollectReviews(input ResearchCollectReviewsInput) (ResearchTask, error) {
	return s.service().CollectReviews(input)
}

// CollectListingReviews starts a reviews collection task for a listing.
func (s *TaskService) CollectListingReviews(input ResearchCollectListingReviewsInput) (ResearchTask, error) {
	return s.service().CollectListingReviews(input)
}
