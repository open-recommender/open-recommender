// Package recommender embeds the OpenRecommender PCTM engine in a Go process.
package recommender

import (
	"context"
	"encoding/json"
)

func byteLimit(operation, snapshotOperation uint64) int {
	if operation == snapshotOperation {
		return 512 << 20
	}
	return 64 << 20
}

const (
	fit = iota + 1
	load
	save
	recommend
)

type Item struct {
	ID    string  `json:"id"`
	Score float32 `json:"score"`
}

// Fit trains the default MovieLens 1M profile, one oldest-first history per user.
func (e *Engine) Fit(ctx context.Context, histories [][]string) error {
	return e.FitWithProfile(ctx, histories, "ml1m")
}

// FitWithProfile trains with an explicit PCTM parameter set.
func (e *Engine) FitWithProfile(ctx context.Context, histories [][]string, profile string) error {
	input, err := json.Marshal(struct {
		Profile   string     `json:"profile"`
		Histories [][]string `json:"histories"`
	}{profile, histories})
	if err != nil {
		return err
	}
	_, err = e.call(ctx, fit, input)
	return err
}

func (e *Engine) Load(ctx context.Context, snapshot []byte) error {
	_, err := e.call(ctx, load, snapshot)
	return err
}

func (e *Engine) Save(ctx context.Context) ([]byte, error) {
	return e.call(ctx, save, nil)
}

// Recommend returns up to ten unseen items in ranking order.
func (e *Engine) Recommend(ctx context.Context, history []string) ([]Item, error) {
	return e.RecommendTop(ctx, history, 10)
}

// RecommendTop skips both the history and any additional excluded IDs.
func (e *Engine) RecommendTop(ctx context.Context, history []string, limit int, excluded ...string) ([]Item, error) {
	if history == nil {
		history = []string{}
	}
	if excluded == nil {
		excluded = []string{}
	}
	input, err := json.Marshal(struct {
		History  []string `json:"history"`
		Excluded []string `json:"excluded"`
		Limit    int      `json:"limit"`
	}{history, excluded, limit})
	if err != nil {
		return nil, err
	}
	output, err := e.call(ctx, recommend, input)
	if err != nil {
		return nil, err
	}
	var items []Item
	err = json.Unmarshal(output, &items)
	return items, err
}
