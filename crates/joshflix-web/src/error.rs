//! JSON errors: `{ "error": "…" }` with a status code.

use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use joshflix_core::CoreError;
use joshflix_core::realdebrid::RdErrorKind;

/// An API failure. `Display` text is safe to show in the browser.
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub setup_required: bool,
}

pub type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self { status, message: message.into(), setup_required: false }
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    pub fn setup_required() -> Self {
        Self {
            status: StatusCode::CONFLICT,
            message: "Add your Real-Debrid key first.".into(),
            setup_required: true,
        }
    }
}

impl From<CoreError> for ApiError {
    fn from(error: CoreError) -> Self {
        let status = match &error {
            CoreError::RealDebrid(e) if e.kind == RdErrorKind::BadKey => {
                return Self { status: StatusCode::CONFLICT, message: error.to_string(), setup_required: true };
            }
            CoreError::Invalid(_) | CoreError::RealDebrid(_) => StatusCode::UNPROCESSABLE_ENTITY,
            CoreError::Storage(_) => StatusCode::INTERNAL_SERVER_ERROR,
            CoreError::Cancelled => StatusCode::CONFLICT,
            _ => StatusCode::BAD_GATEWAY,
        };
        if status.is_server_error() {
            tracing::warn!("{error:?}");
        }
        // The core's messages talk about the TV; here it's the server.
        Self::new(status, error.to_string().replace("Check the TV's internet connection.", "Check the server's internet connection."))
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = serde_json::json!({ "error": self.message });
        if self.setup_required {
            body["setup_required"] = true.into();
        }
        let mut response = (self.status, Json(body)).into_response();
        response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        response
    }
}

/// JSON that is never cached.
pub fn fresh<T: serde::Serialize>(body: T) -> Response {
    let mut response = Json(body).into_response();
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}
