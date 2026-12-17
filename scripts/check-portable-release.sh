#!/usr/bin/env bash
set -euo pipefail

out=$(cd "${1:?release asset directory required}" && pwd)
version=$(node -p 'require("./core/package.json").version')
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
tar -xzf "$out/go-module.tar.gz" -C "$scratch"
unzip -p "$out/open-recommender-java.jar" pctm.wasm >"$scratch/java.wasm"
cmp "$scratch/java.wasm" "$scratch/open-recommender-go/pctm.wasm"

mkdir "$scratch/go-app"
(
  cd "$scratch/go-app"
  module=github.com/open-recommender/open-recommender/portable/go
  go mod init example.test/consumer
  go mod edit "-require=$module@v$version" "-replace=$module=../open-recommender-go"
  cat >main.go <<'GO'
package main

import (
    "context"
    "fmt"
    "slices"

    reco "github.com/open-recommender/open-recommender/portable/go"
)

func must(err error) {
    if err != nil { panic(err) }
}

func main() {
    ctx := context.Background()
    engine, err := reco.New(ctx)
    must(err)
    defer engine.Close(ctx)
    must(engine.Fit(ctx, "ml1m", [][]string{{"A", "B"}, {"A", "C"}}))
    model, err := engine.Save(ctx)
    must(err)
    must(engine.Load(ctx, model))
    items, err := engine.Recommend(ctx, []string{"A"}, nil, 2)
    must(err)
    ids := make([]string, 0, len(items))
    for _, item := range items { ids = append(ids, item.ID) }
    if !slices.Equal(ids, []string{"C", "B"}) { panic(ids) }
    fmt.Println("Go consumer: C, B")
}
GO
  go mod tidy
  go run .
)

tar -xzf "$out/recommender-engine-$version.crate" -C "$scratch"
mkdir -p "$scratch/rust-app/src"
(
  cd "$scratch/rust-app"
  cat >Cargo.toml <<TOML
[package]
name = "release-consumer"
version = "0.1.0"
edition = "2024"
[dependencies]
recommender-engine = { path = "../recommender-engine-$version", default-features = false }
TOML
  cat >src/main.rs <<'RUST'
use recommender_engine::{Pctm, Profile};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let engine = Pctm::fit_histories(Profile::Ml1m, &[["A", "B"], ["A", "C"]])?;
    let loaded = Pctm::deserialize(&engine.serialize()?)?;
    let items = loaded.recommend(&["A"], &[], 2)?;
    assert_eq!(items.iter().map(|item| item.id).collect::<Vec<_>>(), ["C", "B"]);
    println!("Rust consumer: C, B");
    Ok(())
}
RUST
  cargo run --offline
)

mvn -B "-Dmaven.repo.local=$scratch/m2" org.apache.maven.plugins:maven-install-plugin:3.1.4:install-file \
  "-Dfile=$out/open-recommender-java.jar" "-DpomFile=$out/open-recommender-java.pom"
mkdir "$scratch/java-app"
(
  cd "$scratch/java-app"
  cat >pom.xml <<XML
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>example.test</groupId><artifactId>consumer</artifactId><version>1</version>
  <dependencies>
    <dependency>
      <groupId>io.github.open-recommender</groupId>
      <artifactId>open-recommender</artifactId>
      <version>$version</version>
    </dependency>
  </dependencies>
</project>
XML
  cat >FirstRecommendation.java <<'JAVA'
import io.github.openrecommender.Engine;
import java.util.List;

class FirstRecommendation {
    public static void main(String[] args) throws Exception {
        var engine = new Engine();
        engine.fit("ml1m", List.of(List.of("A", "B"), List.of("A", "C")));
        engine.load(engine.save());
        var ids = engine.recommend(List.of("A"), List.of(), 2).stream()
                .map(Engine.Item::id).toList();
        if (!ids.equals(List.of("C", "B"))) throw new AssertionError(ids);
        System.out.println("Java consumer: C, B");
    }
}
JAVA
  mvn -B "-Dmaven.repo.local=$scratch/m2" org.apache.maven.plugins:maven-dependency-plugin:3.11.0:build-classpath \
    -Dmdep.outputFile=classpath
  java -cp "$(cat classpath)" FirstRecommendation.java
)
