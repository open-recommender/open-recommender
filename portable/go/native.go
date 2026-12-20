//go:build pctm_native && cgo

package recommender

/*
#cgo LDFLAGS: -lopen_recommender_portable
#include "native.h"
*/
import "C"

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"sync"
	"unsafe"
)

// Engine owns one native model. Close it after the last request.
type Engine struct{ *nativeState }

// Copies share the lock and the lifetime of the native allocation.
type nativeState struct {
	mu     sync.Mutex
	handle unsafe.Pointer
}

// New allocates the native engine linked at build time.
func New(ctx context.Context) (*Engine, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return &Engine{&nativeState{handle: C.pctm_new_v1()}}, nil
}

func (e *Engine) Close(_ context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.handle != nil {
		C.pctm_drop_v1(e.handle)
		e.handle = nil
	}
	return nil
}

// LoadFile streams a trusted snapshot, leaving the model unchanged on error.
func (e *Engine) LoadFile(ctx context.Context, path string) error {
	_, err := e.call(ctx, 6, []byte(path))
	return err
}

// SaveFile streams the current model to a new file.
func (e *Engine) SaveFile(ctx context.Context, path string) error {
	_, err := e.call(ctx, 7, []byte(path))
	return err
}

func (e *Engine) call(ctx context.Context, operation uint64, input []byte) ([]byte, error) {
	if operation != load && len(input) > 64<<20 {
		return nil, errors.New("PCTM input exceeds operation limit")
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if e.handle == nil {
		return nil, errors.New("PCTM engine closed")
	}
	n := len(input)
	// Rust requires a live address even for a zero-length slice.
	if n == 0 {
		input = []byte{0}
	}
	var output *C.uint8_t
	status := C.pctm_call_v1(e.handle, C.uint32_t(operation), (*C.uint8_t)(&input[0]), C.size_t(n), &output)
	size := status
	if status < 0 {
		size = ^status
	}
	defer C.pctm_free_v1(output, C.size_t(size))
	if uint64(size) > uint64(^uint(0)>>1) || (operation != save && size > 64<<20) {
		return nil, errors.New("PCTM output exceeds operation limit")
	}
	data := bytes.Clone(unsafe.Slice((*byte)(unsafe.Pointer(output)), int(size)))
	if status < 0 {
		return nil, fmt.Errorf("PCTM: %s", data)
	}
	return data, nil
}
