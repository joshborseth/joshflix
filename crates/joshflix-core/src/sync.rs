//! Sync with the Joshflix web server: watch progress, My List and recent
//! searches (see [`crate::store`] for how changes are tracked).
//!
//! Records carry Comet playback links, whose config segment embeds the
//! Real-Debrid key. [`redact`] swaps it for
//! [`COMET_CONFIG_PLACEHOLDER`] before a record leaves a device, and
//! [`restore`] puts the receiving device's own config back.

use joshflix_protocol::{COMET_CONFIG_PLACEHOLDER, SYNC_PATH, SyncChange, SyncRequest, SyncResponse};

use crate::comet::config_segment;
use crate::error::{CoreError, Result};
use crate::http::Http;
use crate::store::Store;

const SERVICE: &str = "the Joshflix web server";

/// Replace this device's Comet config in `changes` with the placeholder.
pub fn redact(changes: &mut [SyncChange], rd_api_key: Option<&str>) {
    let Some(config) = rd_api_key.map(str::trim).filter(|k| !k.is_empty()).map(config_segment) else { return };
    for change in changes {
        replace_in(&mut change.value, &config, COMET_CONFIG_PLACEHOLDER);
    }
}

/// Put this device's Comet config back where `changes` carry the placeholder.
pub fn restore(changes: &mut [SyncChange], rd_api_key: Option<&str>) {
    let Some(config) = rd_api_key.map(str::trim).filter(|k| !k.is_empty()).map(config_segment) else { return };
    for change in changes {
        replace_in(&mut change.value, COMET_CONFIG_PLACEHOLDER, &config);
    }
}

fn replace_in(value: &mut Option<serde_json::Value>, from: &str, to: &str) {
    let Some(v) = value.as_mut() else { return };
    match v {
        serde_json::Value::String(s) if s.contains(from) => *s = s.replace(from, to),
        serde_json::Value::Array(items) => {
            for item in items {
                let mut wrapped = Some(std::mem::take(item));
                replace_in(&mut wrapped, from, to);
                *item = wrapped.unwrap_or_default();
            }
        }
        serde_json::Value::Object(map) => {
            for item in map.values_mut() {
                let mut wrapped = Some(std::mem::take(item));
                replace_in(&mut wrapped, from, to);
                *item = wrapped.unwrap_or_default();
            }
        }
        _ => {}
    }
}

/// Client for the web server's sync endpoint.
#[derive(Clone)]
pub struct SyncClient {
    http: Http,
    base: String,
    token: String,
}

/// What one sync did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SyncOutcome {
    pub sent: usize,
    /// Changes from the server that were newer than ours and were applied.
    pub applied: usize,
}

impl SyncClient {
    pub fn new(http: Http, base: impl Into<String>, token: impl Into<String>) -> Self {
        Self { http, base: base.into().trim_end_matches('/').to_owned(), token: token.into() }
    }

    /// Send local changes, apply the server's newer ones, move the cursor.
    pub async fn sync(&self, store: &Store, rd_api_key: Option<&str>) -> Result<SyncOutcome> {
        let (seq, mut changes) = store.sync_outgoing()?;
        redact(&mut changes, rd_api_key);
        let request = SyncRequest { since: store.sync_cursor()?, changes };
        let sent = request.changes.len();
        let response = self
            .http
            .client()
            .post(format!("{}{SYNC_PATH}", self.base))
            .bearer_auth(&self.token)
            .json(&request)
            .send()
            .await
            .map_err(|source| CoreError::Network { service: SERVICE, source })?;
        let mut response: SyncResponse = crate::http::decode_json(SERVICE, response).await?;
        store.sync_mark_pushed(seq)?;
        restore(&mut response.changes, rd_api_key);
        let applied = store.apply_remote(&response.changes, false)?;
        store.set_sync_cursor(response.cursor)?;
        Ok(SyncOutcome { sent, applied })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redact_and_restore_round_trip() {
        let config = config_segment("KEY123");
        let url = format!("https://comet.example/playback/{config}/abc");
        let mut changes = vec![SyncChange {
            key: "progress/tt1".into(),
            at: 1,
            value: Some(serde_json::json!({ "last_source": { "stream": { "playback_url": url, "seeds": [1, 2] } } })),
        }];
        redact(&mut changes, Some("KEY123"));
        let text = serde_json::to_string(&changes).unwrap();
        assert!(!text.contains(&config) && text.contains(COMET_CONFIG_PLACEHOLDER));
        restore(&mut changes, Some("OTHER"));
        let text = serde_json::to_string(&changes).unwrap();
        assert!(text.contains(&config_segment("OTHER")));
        assert!(text.contains("[1,2]"));
    }
}
