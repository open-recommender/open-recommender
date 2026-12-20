use pyo3::{exceptions::PyValueError, prelude::*, types::PyBytes};
use recommender_engine::{Pctm, Profile};

#[pyclass(frozen, module = "open_recommender")]
struct Recommender(Pctm);

#[pymethods]
impl Recommender {
    #[staticmethod]
    #[pyo3(signature = (histories, *, profile="ml1m"))]
    fn fit(py: Python<'_>, histories: Vec<Vec<String>>, profile: &str) -> PyResult<Self> {
        let settings = profile.parse::<Profile>().map_err(PyValueError::new_err)?;
        py.detach(move || Pctm::fit_histories(settings, &histories))
            .map(Self)
            .map_err(|error| PyValueError::new_err(error.to_string()))
    }

    #[pyo3(signature = (history, *, limit=10, excluded=Vec::new()))]
    fn recommend_with_scores(
        &self,
        py: Python<'_>,
        history: Vec<String>,
        limit: usize,
        excluded: Vec<String>,
    ) -> PyResult<Vec<(String, f32)>> {
        py.detach(move || {
            let history: Vec<_> = history.iter().map(String::as_str).collect();
            let blocked: Vec<_> = excluded.iter().map(String::as_str).collect();
            self.0
                .recommend_with(&history, &blocked, limit)
                .map(|items| {
                    items
                        .into_iter()
                        .map(|item| (item.id.to_owned(), item.score))
                        .collect()
                })
        })
        .map_err(|error| PyValueError::new_err(error.to_string()))
    }

    #[pyo3(signature = (history, *, limit=10, excluded=Vec::new()))]
    fn recommend(
        &self,
        py: Python<'_>,
        history: Vec<String>,
        limit: usize,
        excluded: Vec<String>,
    ) -> PyResult<Vec<String>> {
        Ok(self
            .recommend_with_scores(py, history, limit, excluded)?
            .into_iter()
            .map(|(id, _)| id)
            .collect())
    }

    fn save(&self, py: Python<'_>, path: std::path::PathBuf) -> PyResult<()> {
        py.detach(move || self.0.save(path)).map_err(Into::into)
    }

    #[staticmethod]
    fn load(py: Python<'_>, path: std::path::PathBuf) -> PyResult<Self> {
        py.detach(move || Pctm::load(path))
            .map(Self)
            .map_err(|err| {
                if err.kind() == std::io::ErrorKind::InvalidData {
                    PyValueError::new_err(err.to_string())
                } else {
                    err.into()
                }
            })
    }

    fn serialize<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyBytes>> {
        let bytes = py
            .detach(move || self.0.serialize())
            .map_err(PyValueError::new_err)?;
        Ok(PyBytes::new(py, &bytes))
    }

    #[staticmethod]
    fn deserialize(py: Python<'_>, data: &[u8]) -> PyResult<Self> {
        py.detach(move || Pctm::deserialize(data))
            .map(Self)
            .map_err(PyValueError::new_err)
    }
}

#[pymodule(name = "_native")]
fn native(module: &Bound<'_, PyModule>) -> PyResult<()> {
    module.add_class::<Recommender>()
}
