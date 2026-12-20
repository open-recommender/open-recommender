//go:build pctm_native && cgo

package recommender

import (
	"context"
	"testing"
)

func TestSharedNativeLifetime(t *testing.T) {
	ctx := context.Background()
	engine, err := New(ctx)
	if err != nil {
		t.Fatal(err)
	}
	alias := *engine
	if err := alias.Close(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := engine.Save(ctx); err == nil {
		t.Fatal("access after close")
	}
	if err := engine.Close(ctx); err != nil {
		t.Fatal(err)
	}
}
