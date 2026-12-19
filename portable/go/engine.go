// Package recommender embeds the OpenRecommender PCTM engine in a Go process.
package recommender

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"sync"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

//go:embed pctm.wasm
var wasm []byte

const maxBytes = 64 << 20

const (
	fit = iota + 1
	load
	save
	recommend
)

// Engine owns one WASM instance. Calls on the same engine are serialized.
type Engine struct {
	mu                           sync.Mutex
	runtime                      wazero.Runtime
	module                       api.Module
	input, output, size, execute api.Function
}

type Item struct {
	ID    string  `json:"id"`
	Score float32 `json:"score"`
}

// New initializes the embedded module. Call Close when finished.
func New(ctx context.Context) (*Engine, error) {
	r := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithMemoryLimitPages(8192))
	m, err := r.Instantiate(ctx, wasm)
	if err != nil {
		_ = r.Close(ctx)
		return nil, err
	}
	version, err := m.ExportedFunction("abi_version").Call(ctx)
	if err != nil || version[0] != 1 {
		_ = r.Close(ctx)
		return nil, errors.New("unsupported PCTM WASM ABI")
	}
	return &Engine{runtime: r, module: m, input: m.ExportedFunction("input_buffer"), output: m.ExportedFunction("output_buffer"), size: m.ExportedFunction("output_size"), execute: m.ExportedFunction("execute")}, nil
}

func (e *Engine) Close(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.runtime.Close(ctx)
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

func (e *Engine) call(ctx context.Context, operation uint64, input []byte) ([]byte, error) {
	if len(input) > maxBytes {
		return nil, errors.New("PCTM input exceeds 64 MiB")
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	offset, err := e.input.Call(ctx, uint64(len(input)))
	if err != nil {
		return nil, err
	}
	if len(input) > 0 && !e.module.Memory().Write(uint32(offset[0]), input) {
		return nil, errors.New("invalid PCTM input buffer")
	}
	status, err := e.execute.Call(ctx, operation)
	if err != nil {
		return nil, err
	}
	size, err := e.size.Call(ctx)
	if err != nil {
		return nil, err
	}
	if size[0] > maxBytes {
		return nil, errors.New("PCTM output exceeds 64 MiB")
	}
	offset, err = e.output.Call(ctx)
	if err != nil {
		return nil, err
	}
	output, ok := e.module.Memory().Read(uint32(offset[0]), uint32(size[0]))
	if !ok {
		return nil, errors.New("invalid PCTM output buffer")
	}
	if status[0] != 0 {
		return nil, fmt.Errorf("PCTM: %s", output)
	}
	return bytes.Clone(output), nil
}
