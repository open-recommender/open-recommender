//go:build !pctm_native

package recommender

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

//go:embed pctm.wasm
var wasm []byte

// Engine owns one WASM instance. Calls on the same engine are serialized.
type Engine struct {
	mu                           sync.Mutex
	runtime                      wazero.Runtime
	module                       api.Module
	input, output, size, execute api.Function
}

// New initializes the embedded module. Call Close when finished.
func New(ctx context.Context) (*Engine, error) {
	r := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithMemoryLimitPages(28672))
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

// LoadFile loads a trusted file within the Wasm snapshot limit.
func (e *Engine) LoadFile(ctx context.Context, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	limit := int64(byteLimit(load, load))
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return err
	}
	return e.Load(ctx, data)
}

// SaveFile writes a Wasm snapshot to a new file.
func (e *Engine) SaveFile(ctx context.Context, path string) error {
	data, err := e.Save(ctx)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	return errors.Join(err, f.Close())
}

func (e *Engine) call(ctx context.Context, operation uint64, input []byte) ([]byte, error) {
	if len(input) > byteLimit(operation, load) {
		return nil, errors.New("PCTM input exceeds operation limit")
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	buffer := e.input
	if operation == load {
		buffer = e.module.ExportedFunction("snapshot_buffer")
	}
	offset, err := buffer.Call(ctx, uint64(len(input)))
	if err != nil {
		return nil, err
	}
	if len(input) > 0 && (offset[0] == 0 || !e.module.Memory().Write(uint32(offset[0]), input)) {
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
	if size[0] > uint64(byteLimit(operation, save)) {
		return nil, errors.New("PCTM output exceeds operation limit")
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
