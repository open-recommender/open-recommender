//! Per-store catalogue and priors. The server can opt into signed row reuse.
mod retention;

use super::{Catalog, Pctm};
use crate::Row;
use serde::Deserialize;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::wasm_bindgen;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    rows: Vec<Row<String>>,
    #[serde(default)]
    stored: Vec<(String, String)>,
    history: Vec<String>,
    excluded: Vec<String>,
    limit: usize,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
pub struct PreparedCatalog {
    model: Pctm,
    resident: bool,
}

#[cfg_attr(target_arch = "wasm32", wasm_bindgen)]
impl PreparedCatalog {
    pub fn prepare(json: &str) -> Result<Self, String> {
        let data: Catalog = serde_json::from_str(json).map_err(|_| "invalid catalogue")?;
        let mut model = Pctm::from_rows::<String>(&data, &[]).map_err(|e| e.to_string())?;
        model.rebuild_order();
        Ok(Self {
            model,
            resident: false,
        })
    }

    /// Only the owning store enables reuse, after checking the signed catalogue.
    /// It verifies the current source set and exact row contents on every call.
    pub fn reset_rows(&mut self, resident: bool) {
        self.model.rows.fill(None);
        self.resident = resident;
    }

    pub fn rank(&mut self, json: &str) -> Result<String, String> {
        let mut request: Request = serde_json::from_str(json).map_err(|_| "invalid query")?;
        // Parse each signed row independently before mutating the resident model.
        if !request.stored.is_empty() && !request.rows.is_empty() {
            return Err("mixed row formats".into());
        }
        for (source, payload) in request.stored {
            let edges = serde_json::from_str(&payload).map_err(|_| "invalid stored row")?;
            request.rows.push((source, edges));
        }
        let model = &mut self.model;
        let result = model
            .load_rows(&request.rows)
            .and_then(|()| {
                model.recommend_items(&request.history, &request.excluded, request.limit)
            })
            .map(|items| {
                serde_json::to_string(&items.iter().map(|item| item.id).collect::<Vec<_>>())
            });
        retention::finish(
            &mut model.rows,
            request
                .rows
                .iter()
                .filter_map(|(source, _)| model.index.get(source).copied()),
            self.resident,
            matches!(result, Ok(Ok(_))),
        );
        result
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::PreparedCatalog;

    #[test]
    fn reset_clears_every_three_row_occupancy() -> Result<(), String> {
        let mut handle =
            PreparedCatalog::prepare(r#"{"profile":"ml1m","catalog":[["a",1],["b",2],["c",3]]}"#)?;
        for previous in [false, true] {
            for next in [false, true] {
                for mask in 0..8 {
                    handle.reset_rows(previous);
                    for (i, row) in handle.model.rows.iter_mut().enumerate() {
                        if mask & (1 << i) != 0 {
                            *row = Some(vec![(0, 1.0)]);
                        }
                    }
                    handle.reset_rows(next);
                    assert_eq!(handle.resident, next);
                    assert_eq!(handle.model.rows.len(), 3);
                    assert!(handle.model.rows.iter().all(Option::is_none));
                }
            }
        }
        Ok(())
    }

    #[test]
    fn resident_rows_are_opt_in_and_resettable() -> Result<(), String> {
        let mut model =
            PreparedCatalog::prepare(r#"{"profile":"ml1m","catalog":[["a",1],["b",2]]}"#)?;
        let query = r#"{"history":["a"],"excluded":[],"limit":1,"rows":[]}"#;
        model.reset_rows(true);
        assert!(
            model
                .rank(r#"{"history":["a"],"excluded":[],"limit":1,"rows":[["a",[]],["x",[]]]}"#)
                .is_err()
        );
        assert!(model.rank(query).is_err());
        let first =
            model.rank(r#"{"history":["a"],"excluded":[],"limit":1,"rows":[["a",[["b",1]]]]}"#)?;
        assert_eq!(model.rank(query)?, first);
        model.reset_rows(false);
        assert!(model.rank(query).is_err());
        Ok(())
    }

    #[test]
    fn failed_or_successful_requests_leave_no_rows() -> Result<(), String> {
        let mut model =
            PreparedCatalog::prepare(r#"{"profile":"ml1m","catalog":[["a",1],["b",2]]}"#)?;
        let rank = |m: &mut PreparedCatalog, rows: &str| {
            m.rank(&format!(
                r#"{{"history":["a"],"excluded":[],"limit":1,"rows":{rows}}}"#
            ))
        };
        assert!(rank(&mut model, r#"[["a",[]],["x",[]]]"#).is_err());
        assert!(rank(&mut model, "[]").is_err());
        assert_eq!(rank(&mut model, r#"[["a",[["b",1]]]]"#)?, r#"["b"]"#);
        assert!(rank(&mut model, "[]").is_err());
        Ok(())
    }
}
