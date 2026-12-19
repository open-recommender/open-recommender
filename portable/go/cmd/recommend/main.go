// An example app with its own HTTP routes and an in-process recommendation model.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"time"

	recommender "github.com/open-recommender/open-recommender/portable/go"
)

type query struct {
	History  []string `json:"history"`
	Excluded []string `json:"excluded"`
	Limit    int      `json:"limit"`
}

func run() error {
	ctx := context.Background()
	engine, err := recommender.New(ctx)
	if err != nil {
		return err
	}
	defer engine.Close(ctx)
	if path := os.Getenv("PCTM_MODEL"); path != "" {
		file, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if err := engine.Load(ctx, file); err != nil {
			return err
		}
	} else if err := engine.Fit(ctx, [][]string{{"A", "B"}, {"A", "C"}}); err != nil {
		return err
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("Example app"))
	})
	mux.HandleFunc("POST /recommend", func(w http.ResponseWriter, r *http.Request) {
		q := query{Limit: 10}
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
		if err := json.NewDecoder(r.Body).Decode(&q); err != nil {
			http.Error(w, "Invalid recommendation request", http.StatusBadRequest)
			return
		}
		items, err := engine.RecommendTop(r.Context(), q.History, q.Limit, q.Excluded...)
		if err != nil {
			http.Error(w, "Could not recommend", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(items)
	})
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	listener, err := net.Listen("tcp", "127.0.0.1:"+port)
	if err != nil {
		return err
	}
	log.Printf("LISTEN %d", listener.Addr().(*net.TCPAddr).Port)
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second}
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
