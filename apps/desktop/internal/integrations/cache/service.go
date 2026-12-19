package cache

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type ServiceOptions struct {
	Now      func() time.Time
	MaxBytes int64
}

type Service struct {
	store    Store
	now      func() time.Time
	maxBytes int64
}

func NewService(store Store, opts ServiceOptions) *Service {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &Service{store: store, now: now, maxBytes: opts.MaxBytes}
}

func (s *Service) Get(ctx context.Context, key string) (*Entry, bool, error) {
	if s == nil || s.store == nil || strings.TrimSpace(key) == "" {
		return nil, false, nil
	}
	now := s.now().UTC()
	entry, err := s.store.Get(ctx, key, now)
	if errors.Is(err, ErrCacheMiss) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if !json.Valid(entry.ResponseJSON) {
		_, _ = s.store.Delete(ctx, key)
		return nil, false, nil
	}
	_ = s.store.RecordHit(ctx, key, now)
	entry.LastHitAt = &now
	entry.HitCount++
	return entry, true, nil
}

func (s *Service) Put(ctx context.Context, entry Entry) error {
	if s == nil || s.store == nil {
		return nil
	}
	if strings.TrimSpace(entry.CacheKey) == "" || !json.Valid(entry.ResponseJSON) {
		return errors.New("cache entry is invalid")
	}
	entry.SizeBytes = int64(len(entry.ResponseJSON))
	if entry.StoredAt.IsZero() {
		entry.StoredAt = s.now().UTC()
	}
	if err := s.store.Upsert(ctx, entry); err != nil {
		return err
	}
	_, err := s.EvictToCapacity(ctx)
	return err
}

func (s *Service) Delete(ctx context.Context, key string) (bool, error) {
	return s.store.Delete(ctx, key)
}
func (s *Service) DeleteByConnection(ctx context.Context, id string) (int64, error) {
	return s.store.DeleteByConnection(ctx, id)
}
func (s *Service) DeleteByProvider(ctx context.Context, id string) (int64, error) {
	return s.store.DeleteByProvider(ctx, id)
}
func (s *Service) DeleteAll(ctx context.Context) (int64, error) { return s.store.DeleteAll(ctx) }
func (s *Service) PurgeExpired(ctx context.Context) (int64, error) {
	return s.store.PurgeExpired(ctx, s.now().UTC())
}
func (s *Service) EvictToCapacity(ctx context.Context) (int64, error) {
	if s.maxBytes <= 0 {
		return 0, nil
	}
	return s.store.EvictToCapacity(ctx, s.maxBytes)
}
func (s *Service) Stats(ctx context.Context, filter StatsFilter) (Stats, error) {
	return s.store.Stats(ctx, filter)
}
