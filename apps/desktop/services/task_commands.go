package services

import (
	"context"
	"errors"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

// TaskCommand is the command DTO exposed to UI/services.
type TaskCommand = taskengine.TaskCommand

// TaskCommandService exposes persisted execution command inspection,
// acknowledgement and reconciliation without letting callers touch the DB.
type TaskCommandService struct {
	engine *taskengine.Engine
	now    func() time.Time
}

// NewTaskCommandService creates a command service over the task engine.
func NewTaskCommandService(engine *taskengine.Engine) *TaskCommandService {
	return &TaskCommandService{engine: engine, now: time.Now}
}

// NewTaskCommandServiceWithClock creates a command service with an injected clock.
func NewTaskCommandServiceWithClock(engine *taskengine.Engine, now func() time.Time) *TaskCommandService {
	if now == nil {
		now = time.Now
	}
	return &TaskCommandService{engine: engine, now: now}
}

func (s *TaskCommandService) requireEngine() error {
	if s == nil || s.engine == nil {
		return apperr.New(apperr.CodeInternal, "task command service is not configured")
	}
	return nil
}

func (s *TaskCommandService) timestamp(at time.Time) time.Time {
	if !at.IsZero() {
		return at
	}
	if s != nil && s.now != nil {
		return s.now()
	}
	return time.Now()
}

// List returns persisted commands for a task oldest first.
func (s *TaskCommandService) List(taskID string) ([]TaskCommand, error) {
	if err := s.requireEngine(); err != nil {
		return nil, err
	}
	commands, err := s.engine.ListTaskCommands(context.Background(), taskID)
	if err != nil {
		return nil, internalError(err)
	}
	return commands, nil
}

// ListPending returns commands waiting to be sent.
func (s *TaskCommandService) ListPending() ([]TaskCommand, error) {
	if err := s.requireEngine(); err != nil {
		return nil, err
	}
	commands, err := s.engine.ListPendingTaskCommands(context.Background())
	if err != nil {
		return nil, internalError(err)
	}
	return commands, nil
}

// ListDue returns commands whose deadline has passed at now.
func (s *TaskCommandService) ListDue(now time.Time) ([]TaskCommand, error) {
	if err := s.requireEngine(); err != nil {
		return nil, err
	}
	commands, err := s.engine.ListDueTaskCommands(context.Background(), s.timestamp(now))
	if err != nil {
		return nil, internalError(err)
	}
	return commands, nil
}

// Acknowledge marks a command acknowledged using the injected clock.
func (s *TaskCommandService) Acknowledge(commandID string) (TaskCommand, error) {
	if err := s.requireEngine(); err != nil {
		return TaskCommand{}, err
	}
	cmd, err := s.engine.AcknowledgeTaskCommand(context.Background(), commandID, s.timestamp(time.Time{}))
	if err != nil {
		if errors.Is(err, taskengine.ErrTaskCommandNotFound) {
			return TaskCommand{}, apperr.New(apperr.CodeNotFound, "task command not found",
				apperr.WithContext(map[string]any{"commandId": commandID}))
		}
		return TaskCommand{}, internalError(err)
	}
	return *cmd, nil
}

// Reconcile resends pending commands, expires overdue commands and converges
// cancel_requested tasks.
func (s *TaskCommandService) Reconcile(at time.Time) error {
	if err := s.requireEngine(); err != nil {
		return err
	}
	if err := s.engine.ReconcileCommands(context.Background(), s.timestamp(at)); err != nil {
		return internalError(err)
	}
	return nil
}

// ExpireStaleExecutions marks heartbeat/lease-expired executions lost.
func (s *TaskCommandService) ExpireStaleExecutions(at time.Time) error {
	if err := s.requireEngine(); err != nil {
		return err
	}
	if err := s.engine.ExpireStaleExecutions(context.Background(), s.timestamp(at)); err != nil {
		return internalError(err)
	}
	return nil
}

// dispatchTaskCommand persists and sends a command for a task when an active
// execution and command transport are available. It returns nil when the
// caller should keep the legacy direct state transition.
func (s *ResearchService) dispatchTaskCommand(
	ctx context.Context,
	taskID, commandType string,
	payload any,
) ([]TaskCommand, error) {
	if s == nil || s.engine == nil {
		return nil, nil
	}
	return s.engine.DispatchTaskCommand(ctx, taskengine.TaskCommandRequest{
		TaskID:      taskID,
		CommandType: commandType,
		Payload:     payload,
	})
}
