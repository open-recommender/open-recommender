//! Per-store catalogue and priors. The server can opt into signed row reuse.
use super::{Catalog, Pctm};
use crate::Row;
use serde::Deserialize;
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::wasm_bindgen;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    rows: Vec<Row<String>>,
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
        let request: Request = serde_json::from_str(json).map_err(|_| "invalid query")?;
        let model = &mut self.model;
        let result = model
            .load_rows(&request.rows)
            .and_then(|()| {
                model.recommend_items(&request.history, &request.excluded, request.limit)
            })
            .map(|items| {
                serde_json::to_string(&items.iter().map(|item| item.id).collect::<Vec<_>>())
            });
        if !self.resident || !matches!(result, Ok(Ok(_))) {
            // Only successful, explicitly resident batches may survive the call.
            for (source, _) in &request.rows {
                if let Some(&id) = model.index.get(source) {
                    model.rows[id] = None;
                }
            }
        }
        result
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::PreparedCatalog;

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
