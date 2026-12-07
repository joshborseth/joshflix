//! Sync with the web server: progress, My List and recent searches.
//!
//! A sync runs a few seconds after any change, when the app comes back to
//! the front, and every minute otherwise. Changes from the web app (or
//! another device) refresh the rows and the title page on screen.

use std::time::{Duration, Instant};

use super::{Controller, Screen};

/// Wait after a change before syncing, so a burst of writes goes as one.
const AFTER_CHANGE: Duration = Duration::from_secs(3);
/// Sync this often while the app is open.
const EVERY: Duration = Duration::from_secs(60);
/// After a failure, wait this long before trying again.
const AFTER_FAILURE: Duration = Duration::from_secs(120);

#[derive(Default)]
pub struct SyncCtl {
    running: bool,
    /// A sync is wanted at this time.
    due: Option<Instant>,
    last: Option<Instant>,
    /// Consecutive failures (logged once per streak).
    failures: u32,
}

impl Controller {
    /// Sync after a short pause (a change was just made).
    pub(super) fn sync_soon(&mut self) {
        if self.svc.sync.is_none() {
            return;
        }
        let at = Instant::now() + AFTER_CHANGE;
        self.sync.due = Some(self.sync.due.map_or(at, |due| due.min(at)));
    }

    pub(super) fn sync_tick(&mut self) {
        if self.svc.sync.is_none() || self.sync.running || self.backgrounded || !self.settings.onboarding_done {
            return;
        }
        let now = Instant::now();
        let pause = if self.sync.failures > 0 { AFTER_FAILURE } else { EVERY };
        let due = self.sync.due.is_some_and(|d| d <= now) && (self.sync.failures == 0 || self.sync.last.is_none_or(|l| now - l >= AFTER_FAILURE));
        let periodic = self.sync.last.is_none_or(|l| now - l >= pause);
        if due || periodic {
            self.sync_now();
        }
    }

    fn sync_now(&mut self) {
        let Some(client) = self.svc.sync.clone() else { return };
        self.sync.running = true;
        self.sync.due = None;
        self.sync.last = Some(Instant::now());
        let store = self.svc.store.clone();
        let key = self.rd_key();
        self.spawn(async move { client.sync(&store, key.as_deref()).await }, |c, result| {
            c.sync.running = false;
            match result {
                Ok(outcome) => {
                    if c.sync.failures > 0 {
                        tracing::info!("sync works again");
                    }
                    c.sync.failures = 0;
                    if outcome.sent > 0 || outcome.applied > 0 {
                        tracing::info!("sync: sent {}, received {}", outcome.sent, outcome.applied);
                    }
                    if outcome.applied > 0 {
                        c.synced_changes();
                    }
                }
                Err(e) => {
                    if c.sync.failures == 0 {
                        tracing::warn!("sync failed: {e}");
                    }
                    c.sync.failures += 1;
                }
            }
        });
    }

    /// Show what another device changed.
    fn synced_changes(&mut self) {
        if let Ok(stored) = self.svc.store.settings() {
            self.settings.recent_searches = stored.recent_searches;
        }
        match self.screen {
            Screen::Detail => self.refresh_detail_after_playback(),
            Screen::Browse | Screen::Mylist if !self.rail_focus => self.refresh_local_rows(),
            _ => {}
        }
    }
}
