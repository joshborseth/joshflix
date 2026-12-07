//! `POST /api/v1/sync`: the TV's side of the shared library.

use axum::Json;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use joshflix_protocol::{SYNC_PATH, SyncRequest, SyncResponse};
use sha2::{Digest, Sha256};

use crate::AppState;
use crate::error::{ApiError, ApiResult};

/// Most changes one request may carry.
const MAX_CHANGES: usize = 20_000;

pub fn router() -> axum::Router<AppState> {
    axum::Router::new().route(SYNC_PATH, post(sync).layer(axum::extract::DefaultBodyLimit::max(32 * 1024 * 1024)))
}

async fn sync(State(state): State<AppState>, headers: HeaderMap, Json(mut request): Json<SyncRequest>) -> ApiResult<Json<SyncResponse>> {
    authorize(&state, &headers)?;
    if request.changes.len() > MAX_CHANGES {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Too many changes in one sync."));
    }
    let key = state.rd_key();
    joshflix_core::sync::restore(&mut request.changes, key.as_deref());
    let store = state.store().clone();
    let since = request.since;
    let response = tokio::task::spawn_blocking(move || -> joshflix_core::Result<SyncResponse> {
        let applied = store.apply_remote(&request.changes, true)?;
        let (cursor, mut changes) = store.sync_changes_since(since)?;
        // Leave out what this request just sent: the TV has it already.
        changes.retain(|c| !request.changes.iter().any(|sent| sent.key == c.key && sent.at == c.at));
        joshflix_core::sync::redact(&mut changes, key.as_deref());
        if applied > 0 || !changes.is_empty() {
            tracing::info!(received = request.changes.len(), applied, sent = changes.len(), "synced with the TV");
        }
        Ok(SyncResponse { cursor, changes })
    })
    .await
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))??;
    Ok(Json(response))
}

fn authorize(state: &AppState, headers: &HeaderMap) -> ApiResult<()> {
    let Some(expected) = state.config().sync_token.as_deref() else {
        return Err(ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "Sync is off."));
    };
    let given = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    // Compare digests so the time taken doesn't depend on the token.
    if Sha256::digest(given.as_bytes()) == Sha256::digest(expected.as_bytes()) {
        Ok(())
    } else {
        tracing::warn!("sync with a wrong token");
        Err(ApiError::new(StatusCode::UNAUTHORIZED, "Wrong sync token."))
    }
}
