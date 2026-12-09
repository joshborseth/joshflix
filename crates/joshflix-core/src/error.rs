use thiserror::Error;

pub type Result<T, E = CoreError> = std::result::Result<T, E>;

/// Every failure the core can report. `Display` strings are safe to show on screen.
#[derive(Debug, Error)]
pub enum CoreError {
    #[error("Couldn't reach {service}. Check the TV's internet connection.")]
    Network {
        service: &'static str,
        #[source]
        source: reqwest::Error,
    },
    #[error("{service} returned an error ({status}).")]
    Status { service: &'static str, status: u16 },
    #[error("{service} sent a response Joshflix couldn't read.")]
    Decode {
        service: &'static str,
        detail: String,
    },
    #[error("{0}")]
    RealDebrid(#[from] crate::realdebrid::RdError),
    #[error("{0}")]
    Relay(String),
    #[error("Storage error: {0}")]
    Storage(String),
    #[error("{0}")]
    Invalid(String),
    /// Comet answered with one of its status videos instead of the stream.
    #[error("{0}")]
    CometRefused(String),
    #[error("Cancelled")]
    Cancelled,
}

impl CoreError {
    /// This copy can't be served, but another copy of the same title may be.
    pub fn is_source_problem(&self) -> bool {
        use crate::realdebrid::RdErrorKind::*;
        matches!(self, Self::RealDebrid(e) if matches!(e.kind, Blocked | TorrentFailed | NoPlayableFile))
    }

    /// Real-Debrid refuses this file for good (a takedown or a blocked
    /// hoster): worth remembering so it isn't offered again.
    pub fn is_blocked(&self) -> bool {
        matches!(self, Self::RealDebrid(e) if e.kind == crate::realdebrid::RdErrorKind::Blocked)
    }

    pub(crate) fn decode(service: &'static str, detail: impl ToString) -> Self {
        Self::Decode {
            service,
            detail: detail.to_string(),
        }
    }
}

impl From<redb::Error> for CoreError {
    fn from(error: redb::Error) -> Self {
        Self::Storage(error.to_string())
    }
}

macro_rules! storage_from {
    ($($t:ty),*) => {$(
        impl From<$t> for CoreError {
            fn from(error: $t) -> Self {
                Self::Storage(error.to_string())
            }
        }
    )*};
}

storage_from!(
    redb::DatabaseError,
    redb::TransactionError,
    redb::TableError,
    redb::StorageError,
    redb::CommitError,
    std::io::Error
);
