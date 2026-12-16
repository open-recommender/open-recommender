package recommender

import (
	"context"
	"os"
	"reflect"
	"sync"
	"testing"
)

func TestEngine(t *testing.T) {
	ctx := context.Background()
	engine, err := New(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := engine.Close(ctx); err != nil {
			t.Error(err)
		}
	})
	if _, err := engine.Recommend(ctx, nil, nil, 2); err == nil {
		t.Fatal("accepted request without model")
	}
	if err := engine.Fit(ctx, "ml1m", [][]string{{"A", "B"}, {"A", "C"}}); err != nil {
		t.Fatal(err)
	}
	snapshot, err := engine.Save(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if path := os.Getenv("PCTM_TEST_SNAPSHOT"); path != "" {
		if err := os.WriteFile(path, snapshot, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := engine.Load(ctx, snapshot); err != nil {
		t.Fatal(err)
	}
	corrupt := append([]byte(nil), snapshot...)
	corrupt[len(corrupt)-1] ^= 1
	if err := engine.Load(ctx, corrupt); err == nil {
		t.Fatal("accepted corrupt snapshot")
	}
	if _, err := engine.Recommend(ctx, []string{"A"}, nil, 0); err == nil {
		t.Fatal("accepted zero limit")
	}
	var pending sync.WaitGroup
	for i := range 32 {
		pending.Go(func() {
			excluded, want := []string(nil), []string{"C", "B"}
			if i%2 == 0 {
				excluded, want = []string{"C"}, []string{"B"}
			}
			items, err := engine.Recommend(ctx, []string{"A"}, excluded, 2)
			if err != nil {
				t.Error(err)
				return
			}
			ids := make([]string, len(items))
			for j, item := range items {
				ids[j] = item.ID
			}
			if !reflect.DeepEqual(ids, want) {
				t.Errorf("got %v, want %v", ids, want)
			}
		})
	}
	pending.Wait()
}
