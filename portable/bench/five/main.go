package main

import (
	"bufio"
	"context"
	"fmt"
	reco "github.com/open-recommender/open-recommender/portable/go"
	"math"
	"os"
	"strings"
	"time"
)

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func main() {
	ctx := context.Background()
	model, err := reco.New(ctx)
	check(err)
	defer model.Close(ctx)
	data, err := os.ReadFile("model.pctm")
	check(err)
	check(model.Load(ctx, data))
	f, err := os.Open("queries")
	check(err)
	defer f.Close()
	lines := bufio.NewScanner(f)
	for lines.Scan() {
		h := strings.Fields(lines.Text())
		start := time.Now()
		items, err := model.RecommendTop(ctx, h, 10, "1", "2")
		ns := time.Since(start).Nanoseconds()
		check(err)
		fmt.Print(ns)
		for _, item := range items {
			fmt.Print(" ", item.ID, " ", math.Float32bits(item.Score))
		}
		fmt.Println()
	}
	check(lines.Err())
}
